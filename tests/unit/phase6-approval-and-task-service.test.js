import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { ApprovalService } from '../../packages/core/permissions/approval-service.js';
import { DesktopTaskService } from '../../packages/core/orchestrator/desktop-task-service.js';
import { discoverTrustedNodeRuntime } from '../../packages/core/verification/node-runtime.js';
import { resolveApprovedCommand } from '../../packages/core/verification/command-registry.js';
import { defaultFixtureRegistry } from '../../packages/core/verification/fixture-registry.js';
import { ProviderManager } from '../../packages/providers/manager.js';

function createFakeProviders({ softDeny = false, supVerdict = 'PASS', delayMs = 20 } = {}) {
  const manager = new ProviderManager({
    chatgpt: {
      id: 'chatgpt',
      capabilities: () => ({ discussion: true, streaming: true }),
      async getConnectionStatus() {
        return 'connected';
      },
      async sendTurn() {
        return {
          runId: 'sup-run-1',
          status: 'completed',
          text: JSON.stringify({
            schemaVersion: 1,
            taskId: 't-1',
            verdict: supVerdict,
            summary: supVerdict === 'PASS' ? 'All criteria met.' : 'Edge case failed.',
            findings:
              supVerdict === 'PASS'
                ? []
                : [
                    {
                      severity: 'error',
                      criterion: 'Tests pass',
                      path: 'src/util.js',
                      evidence: 'Edge case failed',
                      suggestedFix: 'Handle edge case',
                    },
                  ],
            missingEvidence: [],
            correctionPrompt: supVerdict === 'PASS' ? null : 'Fix edge case in src/util.js',
            nextAction: supVerdict === 'PASS' ? 'advance' : 'correct',
          }),
        };
      },
    },
    antigravity: {
      id: 'antigravity',
      exePath: 'C:\\mock\\agy.exe',
      version: '1.6.4',
      capabilities: () => ({ codeImplementation: true }),
      async getConnectionStatus() {
        return 'connected';
      },
      async sendTurn(req, onEvent, abortSignal) {
        await new Promise((r) => setTimeout(r, delayMs));
        if (abortSignal?.aborted) {
          return { runId: req.runId, status: 'canceled', text: '' };
        }
        onEvent?.({ type: 'message_delta', payload: { delta: 'Implementing...' } });
        return {
          runId: req.runId,
          status: 'completed',
          softDenied: softDeny,
          text: 'Completed bounded implementation.',
          claimedChangedFiles: ['src/util.js'],
          commandsExecuted: [],
        };
      },
      async cancelRun() {
        return { terminationVerified: true };
      },
    },
  });
  return manager;
}

async function createGitWorkspace() {
  const ws = await fs.mkdtemp(path.join(os.tmpdir(), 'nexus-p6-unit-ws-'));
  await fs.mkdir(path.join(ws, 'src'), { recursive: true });
  await fs.writeFile(path.join(ws, 'src', 'util.js'), 'export const add = (a, b) => a + b;\n', 'utf8');
  await fs.writeFile(
    path.join(ws, 'src', 'util.test.js'),
    "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { add } from './util.js';\ntest('adds', () => assert.equal(add(1, 2), 3));\n",
    'utf8',
  );
  spawnSync('git', ['init'], { cwd: ws, shell: false });
  spawnSync('git', ['config', 'user.name', 'Test'], { cwd: ws, shell: false });
  spawnSync('git', ['config', 'user.email', 'test@local.invalid'], { cwd: ws, shell: false });
  spawnSync('git', ['add', '.'], { cwd: ws, shell: false });
  spawnSync('git', ['commit', '-m', 'init'], { cwd: ws, shell: false });
  defaultFixtureRegistry.registerFixture(ws, { owner: 'vitest', purpose: 'phase6_test' });
  return ws;
}

describe('Phase 6: Runtime Isolation, ApprovalService & DesktopTaskService', () => {
  it('discovers standalone Node.js runtime and builds --permission isolated commands', async () => {
    const rt = discoverTrustedNodeRuntime();
    expect(rt.exe.toLowerCase()).not.toContain('electron');
    expect(rt.supportsPermissionModel).toBe(true);

    const ws = await createGitWorkspace();
    try {
      const cmd = resolveApprovedCommand('node-test', { workspaceRoot: ws, nodeRuntime: rt });
      expect(cmd.args).toContain('--permission');
      expect(cmd.args).toContain('--test-isolation=none');
      expect(cmd.args.some((a) => a.startsWith('--allow-fs-read='))).toBe(true);
    } finally {
      await fs.rm(ws, { recursive: true, force: true });
    }
  });

  it('ApprovalService enforces privileged caller, expiration, single-use replay prevention, and workspace/task binding', () => {
    let now = 1_000_000;
    const svc = new ApprovalService({ nowFn: () => now });

    const app = svc.requestApproval({
      taskId: 'task-1',
      planRevision: 1,
      workspaceId: 'ws-1',
      workspacePath: 'C:\\ws-1',
      action: 'developer_task_dispatch',
      commandOrOperation: 'Antigravity task',
      reason: 'Implement utility',
      ttlMs: 5_000,
    });

    // Unprivileged HTTP/renderer resolution must fail
    expect(() =>
      svc.resolveApproval(app.approvalId, {
        decision: 'approve',
        privilegedCaller: false,
        ownerConfirmed: true,
        confirmationMethod: 'native_dialog',
      }),
    ).toThrow(/privileged desktop IPC/i);

    // Privileged IPC without owner confirmation must fail
    expect(() =>
      svc.resolveApproval(app.approvalId, {
        decision: 'approve',
        privilegedCaller: true,
        ownerConfirmed: false,
      }),
    ).toThrow(/owner confirmation/i);

    // Privileged approve with owner confirmation succeeds
    const approved = svc.resolveApproval(app.approvalId, {
      decision: 'approve',
      privilegedCaller: true,
      ownerConfirmed: true,
      confirmationMethod: 'native_dialog',
    });
    expect(approved.status).toBe('Approved');
    expect(approved.ownerConfirmed).toBe(true);

    // Mismatched workspace fails
    expect(() =>
      svc.consumeApproval(app.approvalId, {
        expectedTaskId: 'task-1',
        expectedPlanRevision: 1,
        expectedWorkspaceId: 'ws-OTHER',
        expectedAction: 'developer_task_dispatch',
      }),
    ).toThrow(/different workspace/i);

    // Valid consume succeeds once
    const consumed = svc.consumeApproval(app.approvalId, {
      expectedTaskId: 'task-1',
      expectedPlanRevision: 1,
      expectedWorkspaceId: 'ws-1',
      expectedAction: 'developer_task_dispatch',
    });
    expect(consumed.status).toBe('Consumed');

    // Replay blocked
    expect(() =>
      svc.consumeApproval(app.approvalId, {
        expectedTaskId: 'task-1',
        expectedPlanRevision: 1,
        expectedWorkspaceId: 'ws-1',
        expectedAction: 'developer_task_dispatch',
      }),
    ).toThrow(/replay blocked/i);

    // Expiration enforced
    const app2 = svc.requestApproval({
      taskId: 'task-2',
      planRevision: 1,
      workspaceId: 'ws-1',
      workspacePath: 'C:\\ws-1',
      action: 'verification_command_execution',
      commandOrOperation: 'node-test',
      reason: 'Verify',
      ttlMs: 2_000,
    });
    now += 10_000;
    expect(() =>
      svc.resolveApproval(app2.approvalId, {
        decision: 'approve',
        privilegedCaller: true,
        ownerConfirmed: true,
        confirmationMethod: 'native_dialog',
      }),
    ).toThrow(/expired/i);
  });

  it('DesktopTaskService rejects scope traversal, overrides erroneous Supervisor PASS when tests fail, and recovers interrupted runs', async () => {
    const ws = await createGitWorkspace();
    const runsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'nexus-p6-runs-'));
    try {
      const events = [];
      const eventHub = { publish: (type, payload) => events.push({ type, payload }) };
      const approvalService = new ApprovalService({ eventHub });
      const taskService = new DesktopTaskService({
        providerManager: createFakeProviders({ supVerdict: 'PASS', delayMs: 20 }),
        approvalService,
        eventHub,
        runsDir,
      });

      // Out-of-scope allowedPaths rejected
      expect(() =>
        taskService.proposeTask({
          workspaceId: 'ws-1',
          workspacePath: ws,
          title: 'Bad scope',
          objective: 'Escape workspace',
          allowedPaths: ['../outside'],
        }),
      ).toThrow(/escapes|out-of-scope/i);

      // Propose valid task
      const { task, approval } = taskService.proposeTask({
        workspaceId: 'ws-1',
        workspacePath: ws,
        title: 'Test failing gate override',
        objective: 'Check deterministic gate',
        allowedPaths: ['src/'],
      });

      // Starting without approval must fail
      await expect(
        taskService.startAuthorizedTask({
          taskId: task.taskId,
          approvalId: approval.approvalId,
          workspaceId: 'ws-1',
        }),
      ).rejects.toThrow(/Approved/);

      // Approve and start
      approvalService.resolveApproval(approval.approvalId, {
        decision: 'approve',
        privilegedCaller: true,
        ownerConfirmed: true,
        confirmationMethod: 'native_dialog',
      });
      const run = await taskService.startAuthorizedTask({
        taskId: task.taskId,
        approvalId: approval.approvalId,
        workspaceId: 'ws-1',
      });

      // Duplicate concurrent start on same workspace with a second approved task blocked (409 single-writer)
      const second = taskService.proposeTask({
        workspaceId: 'ws-1',
        workspacePath: ws,
        title: 'Concurrent task',
        objective: 'Should be blocked by single-writer lock',
        allowedPaths: ['src/'],
      });
      approvalService.resolveApproval(second.approval.approvalId, {
        decision: 'approve',
        privilegedCaller: true,
        ownerConfirmed: true,
        confirmationMethod: 'native_dialog',
      });
      await expect(
        taskService.startAuthorizedTask({
          taskId: second.task.taskId,
          approvalId: second.approval.approvalId,
          workspaceId: 'ws-1',
        }),
      ).rejects.toThrow(/durable workspace lock|single-writer|already in progress/i);

      // Wait for Antigravity turn + evidence capture -> AWAITING_VERIFICATION_APPROVAL
      await new Promise((r) => setTimeout(r, 250));
      const waitingRun = taskService.getRun(run.runId);
      expect(waitingRun.error).toBeNull();
      expect(waitingRun.status).toBe('AWAITING_VERIFICATION_APPROVAL');
      expect(waitingRun.verificationApprovalId).toBeTruthy();

      // Inject a failing test into src/util.test.js, approve verification, and verify deterministic override
      await fs.writeFile(
        path.join(ws, 'src', 'util.test.js'),
        "import test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('fails', () => assert.equal(1, 2));\n",
        'utf8',
      );
      approvalService.resolveApproval(waitingRun.verificationApprovalId, {
        decision: 'approve',
        privilegedCaller: true,
        ownerConfirmed: true,
        confirmationMethod: 'native_dialog',
      });
      const verifiedRun = await taskService.executeVerification({
        runId: run.runId,
        approvalId: waitingRun.verificationApprovalId,
      });
      expect(verifiedRun.verificationResults[0].passed).toBe(false);

      // Even though fake Supervisor returned PASS, deterministic gate must override to CHANGES_REQUIRED!
      const { run: reviewedRun, correctionApproval } = await taskService.runSupervisorReview({
        runId: run.runId,
      });
      expect(reviewedRun.reviewResult.verdict).toBe('CHANGES_REQUIRED');
      expect(reviewedRun.status).toBe('CORRECTION_REQUIRED');
      expect(correctionApproval.status).toBe('Pending');

      // Simulate restart while a run was mid-flight -> reconciled to BLOCKED
      const raw = JSON.parse(await fs.readFile(path.join(runsDir, 'desktop-runs.json'), 'utf8'));
      raw.runs[0].status = 'IMPLEMENTING';
      await fs.writeFile(path.join(runsDir, 'desktop-runs.json'), JSON.stringify(raw), 'utf8');

      const reloadedService = new DesktopTaskService({
        providerManager: createFakeProviders(),
        approvalService: new ApprovalService(),
        eventHub,
        runsDir,
      });
      const reconciled = reloadedService.getRun(run.runId);
      expect(reconciled.status).toBe('BLOCKED');
      expect(reconciled.recoveryRequired).toBe(true);
    } finally {
      await fs.rm(ws, { recursive: true, force: true });
      await fs.rm(runsDir, { recursive: true, force: true });
    }
  });
});
