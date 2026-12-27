import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { _electron as electron } from 'playwright';
import { FixtureRegistry } from '../../packages/core/verification/fixture-registry.js';

const ROOT = process.cwd();
const APP_DATA_DIR = path.join(os.tmpdir(), `nexus-phase11-live-e2e-${Date.now()}`);
const WORKSPACE_DIR = path.join(ROOT, '.tmp-phase11-live', `ws-${crypto.randomUUID().slice(0, 6)}`);

fs.mkdirSync(APP_DATA_DIR, { recursive: true });
fs.mkdirSync(WORKSPACE_DIR, { recursive: true });

execFileSync('git', ['init'], { cwd: WORKSPACE_DIR, stdio: 'ignore' });
execFileSync('git', ['config', 'user.email', 'e2e@nexus.local'], { cwd: WORKSPACE_DIR, stdio: 'ignore' });
execFileSync('git', ['config', 'user.name', 'Nexus E2E'], { cwd: WORKSPACE_DIR, stdio: 'ignore' });
fs.writeFileSync(
  path.join(WORKSPACE_DIR, 'package.json'),
  JSON.stringify({ name: 'nexus-phase11-live-calc', type: 'module' }, null, 2),
);
execFileSync('git', ['add', '.'], { cwd: WORKSPACE_DIR, stdio: 'ignore' });
execFileSync('git', ['commit', '-m', 'init'], { cwd: WORKSPACE_DIR, stdio: 'ignore' });

const registry = new FixtureRegistry();
registry.registerFixture(WORKSPACE_DIR, { purpose: 'phase11-live-acceptance' });

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
env.NEXUS_APP_DATA_DIR = APP_DATA_DIR;
env.NEXUS_E2E_HIDDEN = '1';
// Genuine ChatGPT SIWC + Antigravity CLI (NO NEXUS_MOCK_E2E)

const app = await electron.launch({
  args: [path.join(ROOT, 'apps/desktop/electron/main.js')],
  env,
});
app.process()?.stdout?.on('data', (d) => process.stdout.write(`[ELECTRON_OUT] ${d}`));
app.process()?.stderr?.on('data', (d) => process.stderr.write(`[ELECTRON] ${d}`));
app.process()?.on('exit', (code, sig) => console.error(`[ELECTRON_EXIT] code=${code} sig=${sig}`));

await app.evaluate(({ BrowserWindow, app: electronApp, dialog }) => {
  process.on('uncaughtException', (err) => console.error('MAIN_UNCAUGHT:', err?.stack || err));
  process.on('unhandledRejection', (err) => console.error('MAIN_UNHANDLED:', err?.stack || err));
  electronApp.on('browser-window-created', (_e, bw) => {
    bw.webContents.on('render-process-gone', (_ev, details) => console.error('RENDERER_GONE:', JSON.stringify(details)));
    bw.on('close', () => console.error('BW_CLOSE_STACK:', new Error('BW_CLOSE').stack));
  });
  dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false });
});

async function verifyAndReviewWithCorrection(win, pid, run, label) {
  let currentRun = run;
  let corrections = 0;

  for (let i = 0; i < 4; i += 1) {
    const res = await win.evaluate(
      async ({ pid, runId, approvalId }) => {
        await window.nexus.resolveApproval(approvalId, 'approve');
        return window.nexus.workflowVerifyAndReview(pid, runId, approvalId);
      },
      { pid, runId: currentRun.runId, approvalId: currentRun.verificationApprovalId },
    );

    if (res.run.status === 'TASK_VERIFIED') {
      const vr = res.run?.verificationResults?.[0];
      assert.equal(vr?.exitCode, 0, `${label} must pass verification with exitCode 0`);
      assert.equal(res.review?.verdict, 'PASS', `${label} must receive PASS verdict`);
      return { final: res, corrections };
    }

    if (res.run.status === 'CORRECTION_REQUIRED' && res.correctionApproval?.approvalId) {
      corrections += 1;
      currentRun = await win.evaluate(
        async ({ pid, taskId, approvalId }) => {
          await window.nexus.resolveApproval(approvalId, 'approve');
          return window.nexus.workflowDispatch(pid, taskId, approvalId, 'chatgpt');
        },
        { pid, taskId: currentRun.taskId, approvalId: res.correctionApproval.approvalId },
      );
      continue;
    }

    throw new Error(`${label} ended in unexpected status: ${res.run.status}`);
  }
  throw new Error(`${label} exceeded correction attempts`);
}

const runIds = [];
let totalCorrections = 0;

try {
  const win = await app.firstWindow();
  win.on('close', () => console.error('[WIN_CLOSE_EVENT]'));
  win.on('pageerror', (e) => console.error('[WIN_PAGEERROR]', e?.message || e));
  await win.waitForLoadState('domcontentloaded');

  // Verify live providers are connected
  const providers = await win.evaluate(async () => {
    const res = await window.nexus.apiRequest('GET', '/api/providers');
    return res.providers;
  });
  const chatgpt = providers.find((p) => p.id === 'chatgpt');
  const agy = providers.find((p) => p.id === 'antigravity');
  assert.equal(chatgpt?.connectionStatus, 'connected', 'Live ChatGPT SIWC must be connected');
  assert.equal(agy?.connectionStatus, 'connected', 'Live Antigravity CLI must be connected');

  const ws = await win.evaluate(async (wsPath) => window.nexus.workspaceOpenPath(wsPath), WORKSPACE_DIR);
  const pid = ws.activeWorkspace?.id ?? ws.id;
  assert.ok(pid, 'Workspace ID must be defined');

  const planSpec = {
    projectName: 'Phase 11 Live 5-Task Math Suite',
    objective: 'Build a 3-phase 5-task JavaScript math library with tests and barrel export.',
    functionalRequirements: [
      'Implement add, subtract, multiply, divide in src/math.js',
      'Re-export all functions from src/index.js',
      'Cover all functions with node:test unit tests',
    ],
    architectureProposal: 'Simple ES module layout with src/math.js, src/index.js, and tests/*.test.js.',
    phases: [
      {
        phaseId: 'p1',
        title: 'Phase 1: Core Addition & Subtraction',
        objective: 'Implement add and subtract with tests',
        ordinal: 1,
      },
      {
        phaseId: 'p2',
        title: 'Phase 2: Multiply & Divide',
        objective: 'Implement multiply and divide',
        ordinal: 2,
      },
      {
        phaseId: 'p3',
        title: 'Phase 3: Index Barrel Export',
        objective: 'Create index barrel and integration tests',
        ordinal: 3,
      },
    ],
    tasks: [
      {
        taskId: 't1-add',
        phaseId: 'p1',
        title: 'Implement add(a, b)',
        objective:
          'Create src/math.js exporting add(a, b) that validates finite numbers (throwing TypeError otherwise) and tests/math.test.js using node:test.',
        allowedPaths: ['src/math.js', 'tests/math.test.js', 'tests/math-edge.test.js'],
        acceptanceCriteria: ['add(2, 3) === 5', 'add("x", 1) throws TypeError', 'node --test passes'],
        verificationCommands: [{ commandId: 'node-test', required: true }],
        dependencies: [],
        risk: 'low',
      },
      {
        taskId: 't2-sub',
        phaseId: 'p1',
        title: 'Implement subtract(a, b)',
        objective:
          'Update src/math.js to also export subtract(a, b) and add tests in tests/math.test.js.',
        allowedPaths: ['src/math.js', 'tests/math.test.js'],
        acceptanceCriteria: ['subtract(5, 2) === 3', 'All tests pass'],
        verificationCommands: [{ commandId: 'node-test', required: true }],
        dependencies: ['t1-add'],
        risk: 'low',
      },
      {
        taskId: 't3-mul',
        phaseId: 'p2',
        title: 'Implement multiply(a, b)',
        objective: 'Export multiply(a, b) in src/math.js and add unit tests in tests/math.test.js.',
        allowedPaths: ['src/math.js', 'tests/math.test.js'],
        acceptanceCriteria: ['multiply(4, 3) === 12', 'All tests pass'],
        verificationCommands: [{ commandId: 'node-test', required: true }],
        dependencies: ['t2-sub'],
        risk: 'low',
      },
      {
        taskId: 't4-div',
        phaseId: 'p2',
        title: 'Implement divide(a, b)',
        objective:
          'Export divide(a, b) in src/math.js throwing Error on division by zero, and add tests in tests/math.test.js.',
        allowedPaths: ['src/math.js', 'tests/math.test.js'],
        acceptanceCriteria: ['divide(10, 2) === 5', 'divide(1, 0) throws Error', 'All tests pass'],
        verificationCommands: [{ commandId: 'node-test', required: true }],
        dependencies: ['t3-mul'],
        risk: 'low',
      },
      {
        taskId: 't5-index',
        phaseId: 'p3',
        title: 'Create src/index.js barrel export',
        objective:
          'Create src/index.js re-exporting add, subtract, multiply, divide from ./math.js and add tests/index.test.js.',
        allowedPaths: ['src/index.js', 'tests/index.test.js', 'src/math.js', 'tests/math.test.js'],
        acceptanceCriteria: ['All 4 functions exported from src/index.js', 'All tests pass'],
        verificationCommands: [{ commandId: 'node-test', required: true }],
        dependencies: ['t4-div'],
        risk: 'low',
      },
    ],
  };

  // Create & approve plan
  await win.evaluate(
    async ({ pid, planSpec, workspacePath }) => {
      const created = await window.nexus.apiRequest('POST', `/api/projects/${pid}/plans/propose`, {
        proposal: planSpec,
        workspacePath,
      });
      await window.nexus.approvePlanRevision(created.planId, created.revision ?? 1);
    },
    { pid, planSpec, workspacePath: WORKSPACE_DIR },
  );

  // Approve Execution Policy with authorized automatic phase progression (auto_low_risk)
  const policy = await win.evaluate(
    async ({ pid }) =>
      window.nexus.approveExecutionPolicy({
        projectId: pid,
        planRevision: 1,
        allowedPaths: ['src', 'tests'],
        allowedCommands: ['node-test'],
        maxTotalTasks: 10,
        maxCorrections: 3,
        maxAgentTurns: 30,
        phaseTransitionPolicy: 'auto_low_risk',
      }),
    { pid },
  );
  assert.equal(policy.ownerApproved, true);

  // Enable AUTONOMOUS mode
  await win.evaluate(
    async ({ pid }) => window.nexus.apiRequest('POST', `/api/projects/${encodeURIComponent(pid)}/workflow/mode`, { mode: 'AUTONOMOUS' }),
    { pid },
  );

  // Helper to claim + dispatch + verify/review one task
  async function runOneTask(expectedShortId, injectFailureBeforeVerify = false) {
    console.error(`[LIVE] Preparing ${expectedShortId}...`);
    const prep = await win.evaluate(async ({ pid }) => window.nexus.workflowStart(pid, 'chatgpt'), { pid });
    assert.ok(prep.task, `Expected next task for ${expectedShortId}`);
    const taskId = prep.task.taskId ?? prep.task.task_id;
    assert.ok(taskId.endsWith(`__${expectedShortId}`) || taskId === expectedShortId, `Expected ${expectedShortId}, got ${taskId}`);

    console.error(`[LIVE] Dispatching ${taskId}...`);
    const run = await win.evaluate(
      async ({ pid, taskId, approvalId }) => {
        await window.nexus.resolveApproval(approvalId, 'approve');
        return window.nexus.workflowDispatch(pid, taskId, approvalId, 'chatgpt');
      },
      { pid, taskId, approvalId: prep.approval.approvalId },
    );
    console.error(`[LIVE] Dispatched ${taskId} -> runId=${run.runId}, status=${run.status}${run.error ? ` error=${run.error}` : ''}`);
    if (!run.verificationApprovalId) {
      throw new Error(`Run ${run.runId} (${taskId}) has no verificationApprovalId; status=${run.status}, error=${run.error}`);
    }
    runIds.push(run.runId);

    if (injectFailureBeforeVerify) {
      const testPath = path.join(WORKSPACE_DIR, 'tests', 'math.test.js');
      const existing = fs.existsSync(testPath) ? fs.readFileSync(testPath, 'utf8') : "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { add } from '../src/math.js';\n";
      fs.mkdirSync(path.dirname(testPath), { recursive: true });
      fs.writeFileSync(
        testPath,
        `${existing}\ntest('add exposes version property for Phase 11 correction check', () => {\n  assert.equal(add.version, '1.0.0');\n});\n`,
      );
    }

    const { final, corrections } = await verifyAndReviewWithCorrection(win, pid, run, expectedShortId);
    totalCorrections += corrections;
    return final;
  }

  // Task 1 (with controlled failing edge-case test triggering genuine correction)
  await runOneTask('t1-add', true);
  assert.ok(totalCorrections >= 1, 'Expected at least 1 genuine correction cycle on t1-add');

  // Task 2 completes Phase 1 -> should automatically approve Phase 1 and unlock Phase 2!
  await runOneTask('t2-sub', false);

  const afterP1 = await win.evaluate(async ({ pid }) => window.nexus.apiRequest('GET', `/api/projects/${pid}/workflow`), { pid });
  const p1State = (afterP1.phases ?? afterP1.plan?.phases ?? []).find((p) => p.ordinal === 1);
  assert.equal(p1State.status, 'APPROVED', 'Phase 1 must auto-approve under authorized auto_low_risk policy');

  // Pause workflow and verify dispatch/prepare is blocked while PAUSED
  await win.evaluate(
    async ({ pid }) => window.nexus.apiRequest('POST', `/api/projects/${encodeURIComponent(pid)}/workflow/mode`, { mode: 'PAUSED' }),
    { pid },
  );
  const blockedWhilePaused = await win.evaluate(async ({ pid }) => {
    try {
      await window.nexus.workflowStart(pid, 'chatgpt');
      return false;
    } catch {
      return true;
    }
  }, { pid });
  assert.equal(blockedWhilePaused, true, 'Workflow must reject task preparation while PAUSED');

  // Resume workflow (AUTONOMOUS)
  await win.evaluate(
    async ({ pid }) => window.nexus.apiRequest('POST', `/api/projects/${encodeURIComponent(pid)}/workflow/mode`, { mode: 'AUTONOMOUS' }),
    { pid },
  );

  // Task 3 & Task 4 (Phase 2) -> auto-progresses to Phase 3!
  await runOneTask('t3-mul', false);
  await runOneTask('t4-div', false);

  const afterP2 = await win.evaluate(async ({ pid }) => window.nexus.apiRequest('GET', `/api/projects/${pid}/workflow`), { pid });
  const p2State = (afterP2.phases ?? afterP2.plan?.phases ?? []).find((p) => p.ordinal === 2);
  assert.equal(p2State.status, 'APPROVED', 'Phase 2 must auto-approve under authorized auto_low_risk policy');

  // Task 5 (Phase 3) -> Final project completion!
  await runOneTask('t5-index', false);

  const finalState = await win.evaluate(async ({ pid }) => window.nexus.apiRequest('GET', `/api/projects/${pid}/workflow`), { pid });
  assert.equal(finalState.verifiedCount, 5);
  assert.equal(finalState.totalTasks, 5);
  assert.equal(finalState.allTasksVerified, true);
  assert.equal(finalState.budget.tasksExecuted, 5);

  // Independent node --test verification on disk
  execFileSync('node', ['--test'], { cwd: WORKSPACE_DIR, stdio: 'pipe' });

  console.log(
    JSON.stringify(
      {
        status: 'PHASE11_LIVE_ACCEPTANCE_OK',
        workspace: WORKSPACE_DIR,
        phasesCompleted: 3,
        tasksVerified: finalState.verifiedCount,
        totalCorrections,
        pauseAndResumeVerified: true,
        autoPhaseProgressionVerified: true,
        runIds,
      },
      null,
      2,
    ),
  );
} finally {
  await app.close().catch(() => {});
}
