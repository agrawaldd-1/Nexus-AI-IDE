import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { AutonomousOrchestrator } from '../../packages/core/orchestrator/orchestrator.js';
import { RunJournal } from '../../packages/core/orchestrator/run-journal.js';
import {
  assertValidTransition,
  RUN_STATES,
  WorkspaceWriterLock,
} from '../../packages/core/orchestrator/state-machine.js';
import { ProviderError, QuotaExceededError } from '../../packages/shared/errors.js';
import { TASK_CONTRACT_VERSION } from '../../packages/shared/schemas/tasks.js';
import { defaultFixtureRegistry } from '../../packages/core/verification/fixture-registry.js';

function createTempEnv() {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-orch-ws-'));
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-orch-state-'));
  fs.writeFileSync(path.join(ws, 'package.json'), JSON.stringify({ type: 'module' }), 'utf8');
  fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
  fs.mkdirSync(path.join(ws, 'tests'), { recursive: true });
  fs.writeFileSync(path.join(ws, 'README.md'), '# Demo\n', 'utf8');
  spawnSync('git', ['init'], { cwd: ws, shell: false });
  spawnSync('git', ['config', 'user.name', 'Test'], { cwd: ws, shell: false });
  spawnSync('git', ['config', 'user.email', 'test@local.invalid'], { cwd: ws, shell: false });
  spawnSync('git', ['add', '.'], { cwd: ws, shell: false });
  spawnSync('git', ['commit', '-m', 'init'], { cwd: ws, shell: false });
  defaultFixtureRegistry.registerFixture(ws, { owner: 'vitest', purpose: 'orchestrator_test' });
  return {
    ws,
    stateDir,
    cleanup: () => {
      defaultFixtureRegistry.unregisterFixture(ws);
      fs.rmSync(ws, { recursive: true, force: true });
      fs.rmSync(stateDir, { recursive: true, force: true });
    },
  };
}

function makeTask(id, deps = [], maxCorrections = 3) {
  return {
    schemaVersion: TASK_CONTRACT_VERSION,
    taskId: id,
    projectId: 'proj-test',
    planRevision: 1,
    phaseId: 'phase-02',
    title: `Task ${id}`,
    objective: `Complete ${id}`,
    allowedPaths: ['src/', 'tests/'],
    forbiddenPaths: ['.env', '.git/'],
    dependencies: deps,
    acceptanceCriteria: ['tests pass'],
    verification: [{ type: 'test', commandId: 'node-test', required: true }],
    maxCorrections,
    maxTurns: 10,
    timeoutMs: 30_000,
  };
}

function makeScriptedAdapter(provider, handler) {
  const calls = [];
  return {
    calls,
    capabilities: () => ({ provider, isMock: true }),
    sendTurn: async (req, onEvent, abortSignal) => {
      calls.push(req);
      return handler(req, calls.length, onEvent, abortSignal);
    },
    cancelRun: async () => ({ canceled: true, terminationVerified: true }),
  };
}

describe('State machine & workspace writer lock', () => {
  it('allows valid transitions and rejects invalid transitions', () => {
    expect(assertValidTransition(RUN_STATES.READY, RUN_STATES.TASK_QUEUED)).toBe(true);
    expect(assertValidTransition(RUN_STATES.REVIEWING, RUN_STATES.CORRECTION_REQUIRED)).toBe(true);
    expect(() => assertValidTransition(RUN_STATES.READY, RUN_STATES.PROJECT_COMPLETE)).toBeTruthy();
    expect(() => assertValidTransition(RUN_STATES.DRAFT, RUN_STATES.TASK_VERIFIED)).toThrow(ProviderError);
    expect(() => assertValidTransition(RUN_STATES.IMPLEMENTING, RUN_STATES.PROJECT_COMPLETE)).toThrow(ProviderError);
  });

  it('enforces single active writer per workspace', () => {
    const env = createTempEnv();
    try {
      const lock = new WorkspaceWriterLock();
      expect(lock.acquire(env.ws, 'run-1')).toBe(true);
      expect(() => lock.acquire(env.ws, 'run-2')).toThrow(ProviderError);
      lock.release(env.ws, 'run-1');
      expect(lock.acquire(env.ws, 'run-2')).toBe(true);
      lock.release(env.ws, 'run-2');
    } finally {
      env.cleanup();
    }
  });
});

describe('AutonomousOrchestrator', () => {
  it('executes 2 sequential tasks with automatic correction loop on task 1', async () => {
    const env = createTempEnv();
    try {
      const dev = makeScriptedAdapter('antigravity', async (req, n) => {
        if (req.taskId === 't1' && n === 1) {
          fs.writeFileSync(path.join(env.ws, 'src', 'a.js'), 'export const val = 1;\n', 'utf8');
          fs.writeFileSync(
            path.join(env.ws, 'tests', 'a.test.js'),
            "import test from 'node:test'; import assert from 'node:assert/strict'; import { val } from '../src/a.js'; test('v', () => assert.equal(val, 2));\n",
            'utf8',
          );
        } else if (req.taskId === 't1' && n === 2) {
          fs.writeFileSync(path.join(env.ws, 'src', 'a.js'), 'export const val = 2;\n', 'utf8');
        } else if (req.taskId === 't2') {
          fs.writeFileSync(path.join(env.ws, 'src', 'b.js'), 'export const b = 3;\n', 'utf8');
        }
        return { status: 'completed', text: `done ${req.taskId} #${n}`, conversationId: 'conv-1', softDenied: false };
      });

      const sup = makeScriptedAdapter('chatgpt', async (req, n) => {
        if (n === 1) {
          return {
            status: 'completed',
            text: JSON.stringify({
              verdict: 'CHANGES_REQUIRED',
              summary: 'Test failed: val should be 2',
              findings: [
                {
                  severity: 'error',
                  criterion: 'tests pass',
                  path: 'src/a.js',
                  evidence: 'val=1 expected 2',
                  suggestedFix: 'Change val to 2',
                },
              ],
              correctionPrompt: 'Update src/a.js so val equals 2.',
              nextAction: 'correct',
            }),
          };
        }
        return {
          status: 'completed',
          text: JSON.stringify({
            verdict: 'PASS',
            summary: `Verified ${req.taskId}`,
            findings: [],
            correctionPrompt: null,
            nextAction: 'advance',
          }),
        };
      });

      const orch = new AutonomousOrchestrator({
        supervisorAdapter: sup,
        developerAdapter: dev,
        workspaceRoot: env.ws,
        stateDir: env.stateDir,
        writerLock: new WorkspaceWriterLock(),
      });

      const planResult = await orch.executePlan([makeTask('t1'), makeTask('t2', ['t1'])]);
      expect(planResult.status).toBe('completed');
      expect(planResult.results[0].attempts.length).toBe(2);
      expect(planResult.results[1].status).toBe('verified');
      expect(dev.calls.length).toBe(3); // t1 attempt 1, t1 correction, t2
      expect(sup.calls.length).toBe(3);
      expect(orch.state.status).toBe(RUN_STATES.PROJECT_COMPLETE);
      expect(orch.state.completedTaskIds).toEqual(['t1', 't2']);

      // Duplicate dispatch of completed task is blocked.
      await expect(orch.executeTask(makeTask('t1'))).rejects.toThrow(/duplicate/i);
    } finally {
      env.cleanup();
    }
  });

  it('overrides erroneous Supervisor PASS when required deterministic tests fail', async () => {
    const env = createTempEnv();
    try {
      const dev = makeScriptedAdapter('antigravity', async () => {
        fs.writeFileSync(
          path.join(env.ws, 'tests', 'bad.test.js'),
          "import test from 'node:test'; import assert from 'node:assert/strict'; test('bad', () => assert.equal(1, 999));\n",
          'utf8',
        );
        return { status: 'completed', text: 'wrote test', softDenied: false };
      });
      const sup = makeScriptedAdapter('chatgpt', async () => ({
        status: 'completed',
        text: JSON.stringify({ verdict: 'PASS', summary: 'looks good', nextAction: 'advance' }),
      }));

      const orch = new AutonomousOrchestrator({
        supervisorAdapter: sup,
        developerAdapter: dev,
        workspaceRoot: env.ws,
        stateDir: env.stateDir,
        maxCorrections: 1,
        writerLock: new WorkspaceWriterLock(),
      });

      const res = await orch.executeTask(makeTask('t-gate', [], 1));
      expect(res.status).toBe('blocked');
      expect(res.reason).toBe('retry_limit_exhausted');
      expect(res.attempts[0].effectiveVerdict).toBe('CHANGES_REQUIRED');
    } finally {
      env.cleanup();
    }
  });

  it('enforces max 3 correction retries and stops with retry_limit_exhausted', async () => {
    const env = createTempEnv();
    try {
      const dev = makeScriptedAdapter('antigravity', async () => ({
        status: 'completed',
        text: 'attempt done',
        softDenied: false,
      }));
      const sup = makeScriptedAdapter('chatgpt', async () => ({
        status: 'completed',
        text: JSON.stringify({
          verdict: 'CHANGES_REQUIRED',
          summary: 'still failing',
          correctionPrompt: 'try again',
          nextAction: 'correct',
        }),
      }));

      const orch = new AutonomousOrchestrator({
        supervisorAdapter: sup,
        developerAdapter: dev,
        workspaceRoot: env.ws,
        stateDir: env.stateDir,
        maxCorrections: 3,
        writerLock: new WorkspaceWriterLock(),
      });

      const res = await orch.executeTask(makeTask('t-exhaust', [], 3));
      expect(res.status).toBe('blocked');
      expect(res.reason).toBe('retry_limit_exhausted');
      expect(dev.calls.length).toBe(4); // 1 initial + 3 corrections
    } finally {
      env.cleanup();
    }
  });

  it('blocks immediately on malformed Supervisor JSON, quota error, soft-deny, and out-of-scope edit', async () => {
    // 1. Malformed Supervisor JSON
    const e1 = createTempEnv();
    try {
      const orch = new AutonomousOrchestrator({
        supervisorAdapter: makeScriptedAdapter('chatgpt', async () => ({
          status: 'completed',
          text: 'not valid json at all',
        })),
        developerAdapter: makeScriptedAdapter('antigravity', async () => ({
          status: 'completed',
          text: 'ok',
          softDenied: false,
        })),
        workspaceRoot: e1.ws,
        stateDir: e1.stateDir,
        writerLock: new WorkspaceWriterLock(),
      });
      const res = await orch.executeTask(makeTask('t-malformed'));
      expect(res.status).toBe('blocked');
      expect(res.reason).toBe('malformed_supervisor_response');
    } finally {
      e1.cleanup();
    }

    // 2. Quota exhausted (0 retries)
    const e2 = createTempEnv();
    try {
      const dev = makeScriptedAdapter('antigravity', async () => {
        throw new QuotaExceededError('quota limit hit', { provider: 'antigravity' });
      });
      const orch = new AutonomousOrchestrator({
        supervisorAdapter: makeScriptedAdapter('chatgpt', async () => ({ status: 'completed', text: '{}' })),
        developerAdapter: dev,
        workspaceRoot: e2.ws,
        stateDir: e2.stateDir,
        writerLock: new WorkspaceWriterLock(),
      });
      const res = await orch.executeTask(makeTask('t-quota'));
      expect(res.status).toBe('blocked');
      expect(dev.calls.length).toBe(1);
    } finally {
      e2.cleanup();
    }

    // 3. Soft-denial
    const e3 = createTempEnv();
    try {
      const orch = new AutonomousOrchestrator({
        supervisorAdapter: makeScriptedAdapter('chatgpt', async () => ({ status: 'completed', text: '{}' })),
        developerAdapter: makeScriptedAdapter('antigravity', async () => ({
          status: 'soft_denied',
          text: '',
          softDenied: true,
          softDenyReasons: ['denied'],
        })),
        workspaceRoot: e3.ws,
        stateDir: e3.stateDir,
        writerLock: new WorkspaceWriterLock(),
      });
      const res = await orch.executeTask(makeTask('t-softdeny'));
      expect(res.status).toBe('blocked');
      expect(res.reason).toBe('soft_denied');
    } finally {
      e3.cleanup();
    }

    // 4. Out-of-scope edit
    const e4 = createTempEnv();
    try {
      const orch = new AutonomousOrchestrator({
        supervisorAdapter: makeScriptedAdapter('chatgpt', async () => ({ status: 'completed', text: '{}' })),
        developerAdapter: makeScriptedAdapter('antigravity', async () => {
          fs.writeFileSync(path.join(e4.ws, 'unauthorized.txt'), 'nope\n', 'utf8');
          return { status: 'completed', text: 'wrote file', softDenied: false };
        }),
        workspaceRoot: e4.ws,
        stateDir: e4.stateDir,
        writerLock: new WorkspaceWriterLock(),
      });
      const res = await orch.executeTask(makeTask('t-scope'));
      expect(res.status).toBe('blocked');
      expect(res.reason).toBe('permission_violation');
      expect(res.outOfScopeChangedFiles).toContain('unauthorized.txt');
    } finally {
      e4.cleanup();
    }
  });

  it('supports cancellation and reconciles interrupted runs on restart without duplicate writes', async () => {
    const env = createTempEnv();
    try {
      // Simulate crashed in-flight state before restart.
      const journal = new RunJournal(env.stateDir);
      journal.saveState({
        schemaVersion: TASK_CONTRACT_VERSION,
        projectId: 'proj-test',
        workspaceRoot: env.ws,
        activeSupervisor: 'chatgpt',
        developerProvider: 'antigravity',
        status: RUN_STATES.IMPLEMENTING,
        currentTaskId: 't-crash',
        activeRunId: 'run-crashed',
        completedTaskIds: [],
        taskStates: {},
        recoveryRequired: false,
        updatedAt: new Date().toISOString(),
      });

      const recovered = new AutonomousOrchestrator({
        supervisorAdapter: makeScriptedAdapter('chatgpt', async () => ({ status: 'completed', text: '{}' })),
        developerAdapter: makeScriptedAdapter('antigravity', async () => ({ status: 'completed', text: 'ok' })),
        workspaceRoot: env.ws,
        stateDir: env.stateDir,
        writerLock: new WorkspaceWriterLock(),
      });
      expect(recovered.state.status).toBe(RUN_STATES.BLOCKED);
      expect(recovered.state.recoveryRequired).toBe(true);
      await expect(recovered.executeTask(makeTask('t-crash'))).rejects.toThrow(/recovery/i);

      // Cancellation path on clean state.
      const env2 = createTempEnv();
      try {
        const orch = new AutonomousOrchestrator({
          supervisorAdapter: makeScriptedAdapter('chatgpt', async () => ({ status: 'completed', text: '{}' })),
          developerAdapter: makeScriptedAdapter('antigravity', async () => ({ status: 'canceled', terminationVerified: true, text: '' })),
          workspaceRoot: env2.ws,
          stateDir: env2.stateDir,
          writerLock: new WorkspaceWriterLock(),
        });
        const cancelRes = await orch.cancel();
        expect(cancelRes.canceled).toBe(true);
        expect(cancelRes.terminationVerified).toBe(true);
        expect(orch.state.status).toBe(RUN_STATES.CANCELED);
      } finally {
        env2.cleanup();
      }
    } finally {
      env.cleanup();
    }
  });
});
