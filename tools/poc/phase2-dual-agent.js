#!/usr/bin/env node
/**
 * Opt-in live end-to-end dual-agent POC runner for Nexus AI IDE Phase 2.
 * Orchestrates ChatGPT (first validated Supervisor) and Antigravity (fixed Developer)
 * automatically inside a disposable workspace strictly OUTSIDE the repository and %TEMP%.
 *
 * Usage:
 *   node tools/poc/phase2-dual-agent.js run [--keep]
 *   node tools/poc/phase2-dual-agent.js cancel-test [--keep]
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { AutonomousOrchestrator } from '../../packages/core/orchestrator/orchestrator.js';
import { ChatGPTAdapter } from '../../packages/providers/chatgpt/index.js';
import { AntigravityAdapter } from '../../packages/providers/antigravity/index.js';
import { TASK_CONTRACT_VERSION } from '../../packages/shared/schemas/tasks.js';
import { ProviderError } from '../../packages/shared/errors.js';
import { redactObject, redactSensitiveText } from '../../packages/shared/security/redaction.js';
import {
  createApprovedDisposableWorkspace,
  createPocStateDir,
} from '../../packages/shared/security/workspace-guard.js';

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..');
const args = process.argv.slice(2);
const command = args[0] ?? 'run';
const keepDirs = args.includes('--keep');

function seedDemoWorkspace(ws) {
  fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
  fs.mkdirSync(path.join(ws, 'tests'), { recursive: true });
  fs.writeFileSync(
    path.join(ws, 'package.json'),
    JSON.stringify({ name: 'nexus-phase2-demo', version: '0.1.0', private: true, type: 'module' }, null, 2) + '\n',
    'utf8',
  );
  fs.writeFileSync(path.join(ws, 'README.md'), '# Nexus Phase 2 Dual-Agent Demo\n', 'utf8');
  spawnSync('git', ['init'], { cwd: ws, shell: false, stdio: 'ignore' });
  spawnSync('git', ['config', 'user.name', 'Nexus POC'], { cwd: ws, shell: false, stdio: 'ignore' });
  spawnSync('git', ['config', 'user.email', 'poc@local.invalid'], { cwd: ws, shell: false, stdio: 'ignore' });
  spawnSync('git', ['add', '.'], { cwd: ws, shell: false, stdio: 'ignore' });
  spawnSync('git', ['commit', '-m', 'baseline'], { cwd: ws, shell: false, stdio: 'ignore' });
}

function summarizeUsageBuckets(usage) {
  const groups = usage?.limits?.[0]?.command?.data?.groups;
  if (!Array.isArray(groups)) return usage;
  return groups.map((g) => ({
    name: g.name,
    buckets: (g.buckets ?? []).map((b) => ({
      id: b.id,
      window: b.window,
      remainingPercent: Math.round((b.remaining_fraction ?? 0) * 1000) / 10,
      resetTime: b.reset_time ?? null,
    })),
  }));
}

function cleanupDir(dir) {
  if (!keepDirs && dir && fs.existsSync(dir)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function runFullPoc() {
  const workspace = createApprovedDisposableWorkspace('phase2-demo');
  const stateDir = createPocStateDir('phase2-journal');
  seedDemoWorkspace(workspace);

  const chatgpt = new ChatGPTAdapter({ workspaceRoot: REPO_ROOT });
  const agy = new AntigravityAdapter();

  const connStatus = await chatgpt.getConnectionStatus();
  if (connStatus !== 'connected') {
    throw new Error(`ChatGPT connection status is "${connStatus}". Active Phase 1 login session required.`);
  }

  const models = await chatgpt.listModels();
  const supervisorModel = models[0]?.slug;
  if (!supervisorModel) {
    throw new Error('No visible ChatGPT models discovered.');
  }

  console.log(`Phase 2 POC workspace (non-%TEMP%): ${workspace}`);
  console.log(`Journal dir: ${stateDir}`);
  console.log(`Supervisor model (ChatGPT): ${supervisorModel}`);

  const agyUsageBefore = summarizeUsageBuckets(await agy.getUsage());
  const eventCounts = {};
  let injectedEdgeFixture = false;

  // Track total ChatGPT tokens emitted via normalized usage_update events.
  const chatgptTokens = { inputTokens: 0, outputTokens: 0, totalTokens: 0 };

  const orch = new AutonomousOrchestrator({
    supervisorAdapter: chatgpt,
    developerAdapter: agy,
    workspaceRoot: workspace,
    stateDir,
    projectId: 'nexus-phase2-demo',
    supervisorModel,
    developerAgentMode: 'accept-edits',
    maxCorrections: 3,
    maxTurnsPerTask: 10,
    onEvent: (evt) => {
      eventCounts[evt.type] = (eventCounts[evt.type] ?? 0) + 1;
      if (evt.source === 'chatgpt' && evt.type === 'usage_update' && evt.payload?.tokens) {
        chatgptTokens.inputTokens += Number(evt.payload.tokens.inputTokens ?? 0);
        chatgptTokens.outputTokens += Number(evt.payload.tokens.outputTokens ?? 0);
        chatgptTokens.totalTokens += Number(evt.payload.tokens.totalTokens ?? 0);
      }
      if (evt.type === 'state_changed') {
        console.log(`[STATE] ${evt.payload.status} (task=${evt.payload.currentTaskId ?? 'none'})`);
      }
    },
    beforeVerifyHook: async ({ taskSpec, attempt, workspaceRoot: ws }) => {
      // Controlled missing-edge-case acceptance fixture on Task 1 Attempt 1 ONLY.
      if (taskSpec.taskId === 'phase-02-task-01' && attempt === 1 && !injectedEdgeFixture) {
        injectedEdgeFixture = true;
        const edgeTest = [
          "import test from 'node:test';",
          "import assert from 'node:assert/strict';",
          "import { slugify } from '../src/slugify.js';",
          '',
          "test('folds Unicode diacritics', () => {",
          "  assert.equal(slugify('Café Crème'), 'cafe-creme');",
          '});',
          '',
          "test('replaces ampersand with -and- and trims punctuation', () => {",
          "  assert.equal(slugify('--Rock & Roll!--'), 'rock-and-roll');",
          '});',
          '',
          "test('throws TypeError for non-string inputs', () => {",
          '  assert.throws(() => slugify(null), TypeError);',
          '  assert.throws(() => slugify(123), TypeError);',
          '});',
          '',
        ].join('\n');
        fs.writeFileSync(path.join(ws, 'tests', 'slugify-edge-cases.test.js'), edgeTest, 'utf8');
        console.log('[FIXTURE] Injected controlled missing-edge-case test suite (tests/slugify-edge-cases.test.js).');
      }
    },
  });

  try {
    const task1 = {
      schemaVersion: TASK_CONTRACT_VERSION,
      taskId: 'phase-02-task-01',
      projectId: 'nexus-phase2-demo',
      planRevision: 1,
      phaseId: 'phase-02',
      title: 'Implement basic slugify utility and unit tests',
      objective:
        'Create src/slugify.js exporting a named ES module function slugify(input) that converts a string to lowercase, replaces spaces with hyphens, and strips simple punctuation. Add basic tests in tests/slugify.test.js using node:test and node:assert/strict. Do not add extra ampersand replacement words unless requested.',
      allowedPaths: ['src/', 'tests/'],
      forbiddenPaths: ['.env', '.git/', 'outside workspace'],
      dependencies: [],
      acceptanceCriteria: [
        'src/slugify.js exports slugify(input) as an ESM named export',
        'tests/slugify.test.js covers basic slugify behavior using node:test',
        'All tests executed by `node --test` pass (exit code 0)',
      ],
      verification: [{ type: 'test', commandId: 'node-test', required: true }],
      requiresApproval: false,
      maxCorrections: 3,
      maxTurns: 10,
      timeoutMs: 120_000,
    };

    const planResult = await orch.executePlan([
      task1,
      async ({ completedResults, requestNextTaskSpec }) => {
        console.log('[PLAN] Asking ChatGPT Supervisor to generate Task 2 TaskSpec JSON...');
        return requestNextTaskSpec({
          taskId: 'phase-02-task-02',
          phaseId: 'phase-02',
          planRevision: 1,
          completedSummaries: completedResults.map((r) => ({
            taskId: r.taskId,
            status: r.status,
            summary: r.summary,
          })),
          nextGoal:
            'Add a named export uniqueSlug(input, existingSlugs) to src/slugify.js that uses slugify(input) and appends -2, -3, ... when the slug already exists in existingSlugs (accepting an Array or Set). Add regression tests in tests/unique-slug.test.js covering unique, duplicate, and multi-collision cases.',
          allowedPaths: ['src/', 'tests/'],
          verification: [{ type: 'test', commandId: 'node-test', required: true }],
          dependencies: ['phase-02-task-01'],
        });
      },
    ]);

    const agyUsageAfter = summarizeUsageBuckets(await agy.getUsage());
    const journalEntries = orch.journal.readEntries();
    const messages = journalEntries
      .filter((e) => e.kind === 'agent_message')
      .map((e) => ({
        taskId: e.payload.taskId,
        from: e.payload.from,
        to: e.payload.to,
        kind: e.payload.kind,
        contentPreview: redactSensitiveText(String(e.payload.content).slice(0, 260)),
        structuredPayload: e.payload.structuredPayload,
      }));

    const repoStatus = spawnSync('git', ['status', '--short'], {
      cwd: REPO_ROOT,
      shell: false,
      encoding: 'utf8',
    }).stdout.trim();

    const summary = {
      status: planResult.status,
      finalState: planResult.state.status,
      completedTaskIds: planResult.state.completedTaskIds,
      supervisorModel,
      workspace,
      workspaceIsOutsideTemp: !workspace.toLowerCase().includes('\\appdata\\local\\temp\\'),
      journalEntryCount: journalEntries.length,
      eventCounts,
      tasks: planResult.results.map((r) => ({
        taskId: r.taskId,
        status: r.status,
        reason: r.reason ?? null,
        attemptCount: r.attempts.length,
        attempts: r.attempts.map((a) => ({
          attempt: a.attempt,
          effectiveVerdict: a.effectiveVerdict,
          originalSupervisorVerdict: a.review.verdict,
          requiredChecksPassed: a.requiredChecksPassed,
          verificationExitCodes: a.verificationResults.map((v) => ({
            command: v.commandDisplay,
            exitCode: v.exitCode,
            passed: v.passed,
          })),
          actualChangedFiles: a.evidenceSnapshot.actualChangedFiles,
          outOfScopeChangedFiles: a.evidenceSnapshot.outOfScopeChangedFiles,
          reviewSummary: a.review.summary,
        })),
      })),
      agentMessages: messages,
      chatgptTokens,
      agyUsageBefore,
      agyUsageAfter,
      mainRepoClean: repoStatus === '' || !repoStatus.includes('slugify'),
      repoStatusSample: repoStatus.slice(0, 300),
    };

    console.log('\n=== PHASE2_DUAL_AGENT_RESULT ===');
    console.log(JSON.stringify(redactObject(summary), null, 2));

    if (planResult.status !== 'completed') {
      process.exitCode = 1;
    }
  } finally {
    cleanupDir(workspace);
    cleanupDir(stateDir);
  }
}

async function runCancelTest() {
  const workspace = createApprovedDisposableWorkspace('phase2-cancel');
  const stateDir = createPocStateDir('phase2-cancel-journal');
  seedDemoWorkspace(workspace);

  const chatgpt = new ChatGPTAdapter({ workspaceRoot: REPO_ROOT });
  const agy = new AntigravityAdapter();
  let triggered = false;
  let cancelOutcome = null;
  let cancelPromise = null;

  const orch = new AutonomousOrchestrator({
    supervisorAdapter: chatgpt,
    developerAdapter: agy,
    workspaceRoot: workspace,
    stateDir,
    projectId: 'nexus-phase2-cancel',
    developerAgentMode: 'plan',
    onEvent: (evt) => {
      if (!triggered && (evt.type === 'turn_started' || evt.type === 'message_delta')) {
        triggered = true;
        cancelPromise = new Promise((resolve) => {
          setTimeout(async () => {
            cancelOutcome = await orch.cancel();
            resolve(cancelOutcome);
          }, 1500);
        });
      }
    },
  });

  try {
    const task = {
      schemaVersion: TASK_CONTRACT_VERSION,
      taskId: 'phase-02-cancel-task',
      projectId: 'nexus-phase2-cancel',
      planRevision: 1,
      phaseId: 'phase-02',
      title: 'Bounded cancellation verification task',
      objective:
        'Write a comprehensive 25-section design essay comparing Raft, Paxos, Zab, PBFT, and Tendermint consensus protocols with detailed state transitions.',
      allowedPaths: ['src/'],
      forbiddenPaths: ['.env', '.git/', 'outside workspace'],
      dependencies: [],
      acceptanceCriteria: ['essay completed'],
      verification: [],
      maxCorrections: 0,
      maxTurns: 2,
      timeoutMs: 120_000,
    };

    const res = await orch.executeTask(task);
    if (cancelPromise) await cancelPromise;

    console.log('\n=== PHASE2_CANCEL_RESULT ===');
    console.log(
      JSON.stringify(
        redactObject({
          taskStatus: res.status,
          orchestratorState: orch.state.status,
          cancelTriggered: triggered,
          cancelOutcome,
          terminationVerified: res.terminationVerified ?? cancelOutcome?.terminationVerified ?? null,
        }),
        null,
        2,
      ),
    );
    if (res.status !== 'canceled' || orch.state.status !== 'CANCELED') {
      process.exitCode = 1;
    }
  } finally {
    cleanupDir(workspace);
    cleanupDir(stateDir);
  }
}

async function main() {
  if (command === 'run') {
    await runFullPoc();
  } else if (command === 'cancel-test') {
    await runCancelTest();
  } else {
    console.error('Usage: node tools/poc/phase2-dual-agent.js <run|cancel-test> [--keep]');
    process.exitCode = 1;
  }
}

main().catch((err) => {
  if (err instanceof ProviderError) {
    console.log('\n=== PHASE2_ERROR ===');
    console.log(JSON.stringify(err.toSafeJSON(), null, 2));
  } else {
    console.error('PHASE2_ERROR:', redactSensitiveText(err?.message ?? String(err)));
  }
  process.exitCode = 1;
});
