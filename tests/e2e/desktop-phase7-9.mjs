import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { _electron as electron } from 'playwright';
import { FixtureRegistry } from '../../packages/core/verification/fixture-registry.js';

const ROOT = process.cwd();
const APP_DATA_DIR = path.join(os.tmpdir(), `nexus-phase7-9-live-e2e-${Date.now()}`);
const WORKSPACE_DIR = path.join(ROOT, '.tmp-phase7-9-live', `ws-${crypto.randomUUID().slice(0, 6)}`);
const SCREENSHOT_DIR = path.join(
  'C:/Users/DELL/.gemini/antigravity/brain/ba46e24b-c9fe-424b-9302-581ccda0e1f4/scratch/screenshots/phase7-9',
);

fs.mkdirSync(APP_DATA_DIR, { recursive: true });
fs.mkdirSync(WORKSPACE_DIR, { recursive: true });
fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });

execFileSync('git', ['init'], { cwd: WORKSPACE_DIR, stdio: 'ignore' });
execFileSync('git', ['config', 'user.email', 'e2e@nexus.local'], { cwd: WORKSPACE_DIR, stdio: 'ignore' });
execFileSync('git', ['config', 'user.name', 'Nexus E2E'], { cwd: WORKSPACE_DIR, stdio: 'ignore' });
fs.writeFileSync(
  path.join(WORKSPACE_DIR, 'package.json'),
  JSON.stringify({ name: 'nexus-phase7-9-live-calc', type: 'module' }, null, 2),
);
execFileSync('git', ['add', '.'], { cwd: WORKSPACE_DIR, stdio: 'ignore' });
execFileSync('git', ['commit', '-m', 'init'], { cwd: WORKSPACE_DIR, stdio: 'ignore' });

const registry = new FixtureRegistry();
registry.registerFixture(WORKSPACE_DIR, { purpose: 'phase7-9-live-e2e' });

function buildChildEnv() {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  env.NEXUS_APP_DATA_DIR = APP_DATA_DIR;
  env.NEXUS_E2E_HIDDEN = '1';
  // Live ChatGPT SIWC & live Antigravity CLI (NO NEXUS_MOCK_E2E)
  return env;
}

async function launchApp() {
  const app = await electron.launch({
    args: [path.join(ROOT, 'apps/desktop/electron/main.js')],
    env: buildChildEnv(),
  });
  app.process()?.stderr?.on('data', (d) => process.stderr.write(`[ELECTRON] ${d}`));
  await app.evaluate(({ dialog }) => {
    dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false });
  });
  const win = await app.firstWindow();
  await win.waitForLoadState('domcontentloaded');
  return { app, win };
}

async function verifyAndReviewWithOptionalCorrection(win, pid, run, label) {
  const verificationEvidence = [];
  let currentRun = run;
  let corrections = 0;

  for (let i = 0; i < 4; i += 1) {
    const res = await win.evaluate(async ({ pid, runId, approvalId }) => {
      await window.nexus.resolveApproval(approvalId, 'approve');
      return window.nexus.workflowVerifyAndReview(pid, runId, approvalId);
    }, { pid, runId: currentRun.runId, approvalId: currentRun.verificationApprovalId });

    const vr = res.run?.verificationResults?.[0];
    verificationEvidence.push({
      label: `${label}-attempt-${i + 1}`,
      runId: res.run.runId,
      exitCode: vr?.exitCode ?? null,
      passed: Boolean(vr?.passed),
      verdict: res.review?.verdict ?? null,
      status: res.run.status,
    });

    if (res.run.status === 'TASK_VERIFIED') {
      assert.equal(vr?.exitCode, 0, `${label} must pass verification with exitCode 0`);
      assert.equal(res.review?.verdict, 'PASS', `${label} must receive PASS verdict`);
      return { final: res, corrections, verificationEvidence };
    }

    if (res.run.status === 'CORRECTION_REQUIRED' && res.correctionApproval?.approvalId) {
      corrections += 1;
      currentRun = await win.evaluate(async ({ pid, taskId, approvalId }) => {
        await window.nexus.resolveApproval(approvalId, 'approve');
        return window.nexus.workflowDispatch(pid, taskId, approvalId, 'chatgpt');
      }, { pid, taskId: currentRun.taskId, approvalId: res.correctionApproval.approvalId });
      continue;
    }

    throw new Error(`Unexpected run status for ${label}: ${res.run.status} (${res.run.error || ''})`);
  }
  throw new Error(`${label} exceeded correction loop`);
}

try {
  let { app, win } = await launchApp();

  // 1. Open workspace and verify live providers
  await win.evaluate(async (wsPath) => {
    await window.nexus.workspaceOpenPath(wsPath);
  }, WORKSPACE_DIR);

  const providers = await win.evaluate(async () => {
    const res = await window.nexus.apiRequest('GET', '/api/providers');
    return res.providers;
  });
  const chatgpt = providers.find((p) => p.id === 'chatgpt');
  const agy = providers.find((p) => p.id === 'antigravity');
  assert.equal(chatgpt?.connectionStatus, 'connected', 'Live ChatGPT SIWC must be connected');
  assert.equal(agy?.connectionStatus, 'connected', 'Live Antigravity CLI must be connected');

  // 2. Generate genuine ChatGPT Supervisor plan (Phase 1: Task A + dependent Task B; Phase 2: Task C)
  await win.getByRole('button', { name: 'Project Plan', exact: true }).click();
  await win.waitForSelector('[data-testid="plan-goal-input"]', { timeout: 10_000 });
  await win
    .locator('[data-testid="plan-goal-input"]')
    .fill(
      'Build a tiny ESM calculator project with exactly 2 phases and 3 tasks: Phase 1 has Task A (create calc.js exporting add(a,b) and subtract(a,b) plus calc.test.js, allowedPaths ["calc.js", "calc.test.js"]) and Task B (add finite number validation throwing TypeError in calc.js and tests in calc.test.js, depending on Task A, allowedPaths ["calc.js", "calc.test.js"]). Phase 2 has Task C (create cli.js exporting formatSummary() using calc.js and cli.test.js, with empty dependencies array and allowedPaths ["cli.js", "cli.test.js", "calc.js", "calc.test.js"]). Never modify package.json.',
    );
  await win.locator('[data-testid="generate-plan-btn"]').click();
  await win.waitForSelector('[data-testid="approve-plan-btn"]', { timeout: 90_000 });
  await win.locator('[data-testid="approve-plan-btn"]').click();
  await win.waitForSelector('text=Plan revision v1 approved', { timeout: 15_000 });
  await win.screenshot({ path: path.join(SCREENSHOT_DIR, '01-live-3task-plan-approved.png') });

  // 3. Start eligible workflow (claims Task A) and approve Task A dispatch BEFORE restart
  await win.getByRole('button', { name: /Agent Control/ }).nth(0).click();
  await win.waitForSelector('[data-testid="start-eligible-workflow-btn"]', { timeout: 10_000 });
  await win.getByTestId('start-eligible-workflow-btn').click();
  await win.waitForTimeout(800);

  const preRestart = await win.evaluate(async () => {
    const ws = await window.nexus.workspaceGetState();
    const pid = ws.activeWorkspace.id;
    const wf = await window.nexus.apiRequest('GET', `/api/projects/${encodeURIComponent(pid)}/workflow`);
    const approvalsRes = await window.nexus.apiRequest('GET', '/api/approvals', undefined, { workspaceId: pid });
    const appA = approvalsRes.approvals.find(
      (a) => a.status === 'Pending' && a.action === 'developer_task_dispatch',
    );
    if (!appA) throw new Error('Missing Task A dispatch approval');
    await window.nexus.resolveApproval(appA.approvalId, 'approve');
    return { pid, taskAId: appA.taskId, approvalAId: appA.approvalId, phaseCount: wf.phases.length, totalTasks: wf.totalTasks };
  });
  assert.equal(preRestart.phaseCount, 2, 'Plan must have 2 phases');
  assert.equal(preRestart.totalTasks, 3, 'Plan must have 3 tasks (A, B, C)');

  // 4. Restart during approved pending Task A & confirm SQLite restores executable task + approved approval + claim without duplicate execution!
  await app.close();
  ({ app, win } = await launchApp());
  await win.evaluate(async (wsPath) => {
    await window.nexus.workspaceOpenPath(wsPath);
  }, WORKSPACE_DIR);

  const postRestart = await win.evaluate(async ({ pid, taskAId, approvalAId }) => {
    const taskRes = await window.nexus.apiRequest('GET', `/api/tasks/${encodeURIComponent(taskAId)}`);
    const approvalsRes = await window.nexus.apiRequest('GET', '/api/approvals', undefined, { workspaceId: pid });
    const restoredApp = approvalsRes.approvals.find((a) => a.approvalId === approvalAId);
    const wf = await window.nexus.apiRequest('GET', `/api/projects/${encodeURIComponent(pid)}/workflow`);
    return { taskRes, restoredApp, wf };
  }, preRestart);

  assert.equal(postRestart.taskRes.task.taskId, preRestart.taskAId, 'Executable task must restore from SQLite');
  assert.equal(postRestart.restoredApp?.status, 'Approved', 'Approved dispatch approval must restore from SQLite');
  assert.equal(postRestart.wf.recoveryPending, true, 'Interrupted claim must trigger recoveryPending on restart');
  assert.equal(postRestart.wf.queue.counts.blocked, 1, 'Claimed queue item must reconcile to BLOCKED on restart');

  // Acknowledge recovery (verifies no owned PID alive) and re-claim without duplicate execution
  await win.evaluate(async ({ pid }) => {
    await window.nexus.apiRequest('POST', `/api/projects/${encodeURIComponent(pid)}/workflow/acknowledge-recovery`, {});
    await window.nexus.workflowStart(pid, 'chatgpt');
  }, { pid: preRestart.pid });

  // 5. Execute real Antigravity for Task A
  const runA = await win.evaluate(async ({ pid, taskId, approvalId }) => {
    return window.nexus.workflowDispatch(pid, taskId, approvalId, 'chatgpt');
  }, { pid: preRestart.pid, taskId: preRestart.taskAId, approvalId: preRestart.approvalAId });
  assert.equal(runA.status, 'AWAITING_VERIFICATION_APPROVAL');
  assert.ok(fs.existsSync(path.join(WORKSPACE_DIR, 'calc.js')), 'Antigravity must create calc.js');
  assert.ok(fs.existsSync(path.join(WORKSPACE_DIR, 'calc.test.js')), 'Antigravity must create calc.test.js');

  // 6. Inject controlled failing verification criterion -> real failed exit code -> real ChatGPT CHANGES_REQUIRED -> real Antigravity correction -> PASS!
  fs.appendFileSync(
    path.join(WORKSPACE_DIR, 'calc.test.js'),
    "\nimport testMod from 'node:test';\nimport assertMod from 'node:assert/strict';\ntestMod('phase9.1 controlled check: subtract rejects non-number', () => {\n  assertMod.throws(() => subtract('bad', 1), TypeError);\n});\n",
    'utf8',
  );

  const failStep = await win.evaluate(async ({ pid, runId, approvalId }) => {
    await window.nexus.resolveApproval(approvalId, 'approve');
    return window.nexus.workflowVerifyAndReview(pid, runId, approvalId);
  }, { pid: preRestart.pid, runId: runA.runId, approvalId: runA.verificationApprovalId });

  const failVr = failStep.run?.verificationResults?.[0];
  assert.notEqual(failVr?.exitCode, 0, 'Controlled failing test must produce non-zero exitCode');
  assert.equal(failVr?.passed, false, 'Controlled failing test must fail verification');
  assert.equal(failStep.run.status, 'CORRECTION_REQUIRED', 'Supervisor must return CORRECTION_REQUIRED on failed verification');
  assert.ok(failStep.correctionApproval?.approvalId, 'Correction dispatch approval must be created');

  // Execute bounded correction for Task A -> verify exitCode 0 -> TASK_VERIFIED -> Task B auto-prepared!
  const runACorrected = await win.evaluate(async ({ pid, taskId, approvalId }) => {
    await window.nexus.resolveApproval(approvalId, 'approve');
    return window.nexus.workflowDispatch(pid, taskId, approvalId, 'chatgpt');
  }, { pid: preRestart.pid, taskId: preRestart.taskAId, approvalId: failStep.correctionApproval.approvalId });

  const resA = await verifyAndReviewWithOptionalCorrection(win, preRestart.pid, runACorrected, 'TaskA');
  assert.equal(resA.final.run.status, 'TASK_VERIFIED');
  assert.ok(resA.final.nextTaskProposal?.taskId, 'Task B must be automatically prepared after Task A');
  assert.ok(resA.final.nextTaskProposal?.approvalId, 'Task B dispatch approval must be auto-created');

  // 7. Verify premature Phase 2 / Task C dispatch is REJECTED before Phase 1 completes
  const prematureRejected = await win.evaluate(async ({ pid }) => {
    const wf = await window.nexus.apiRequest('GET', `/api/projects/${encodeURIComponent(pid)}/workflow`);
    const taskC = wf.tasks[2];
    try {
      await window.nexus.workflowDispatch(pid, taskC.task_id, 'fake-approval', 'chatgpt');
      return false;
    } catch {
      return true;
    }
  }, { pid: preRestart.pid });
  assert.equal(prematureRejected, true, 'Premature Phase 2 Task C dispatch must be rejected');

  // 8. Execute & verify automatically prepared Task B -> hits Phase 1 Gate (AWAITING_PHASE_APPROVAL)
  const taskBProp = resA.final.nextTaskProposal;
  const runB = await win.evaluate(async ({ pid, taskId, approvalId }) => {
    await window.nexus.resolveApproval(approvalId, 'approve');
    return window.nexus.workflowDispatch(pid, taskId, approvalId, 'chatgpt');
  }, { pid: preRestart.pid, taskId: taskBProp.taskId, approvalId: taskBProp.approvalId });
  const resB = await verifyAndReviewWithOptionalCorrection(win, preRestart.pid, runB, 'TaskB');
  assert.equal(resB.final.run.status, 'TASK_VERIFIED');
  assert.equal(resB.final.phaseGateReached, true, 'Phase 1 Gate must be reached after Task B');

  // 9. Verify workflowStart is rejected while Phase 1 gate awaits approval, then approve Phase Gate
  const gateBlocked = await win.evaluate(async ({ pid }) => {
    try {
      await window.nexus.workflowStart(pid, 'chatgpt');
      return false;
    } catch {
      return true;
    }
  }, { pid: preRestart.pid });
  assert.equal(gateBlocked, true, 'Cannot start Phase 2 before owner approves Phase 1 gate');

  const phase1Id = resB.final.state.phases[0].phase_id;
  await win.evaluate(async ({ pid, phaseId }) => {
    await window.nexus.approvePhaseGate(pid, phaseId);
  }, { pid: preRestart.pid, phaseId: phase1Id });

  // 10. Start Phase 2 -> claims Task C -> execute & verify Task C -> assert final project completion!
  const startC = await win.evaluate(async ({ pid }) => {
    return window.nexus.workflowStart(pid, 'chatgpt');
  }, { pid: preRestart.pid });
  assert.equal(startC.started, true, 'Task C must start after Phase 1 gate approval');

  const runC = await win.evaluate(async ({ pid, taskId, approvalId }) => {
    await window.nexus.resolveApproval(approvalId, 'approve');
    return window.nexus.workflowDispatch(pid, taskId, approvalId, 'chatgpt');
  }, { pid: preRestart.pid, taskId: startC.task.taskId, approvalId: startC.approval.approvalId });
  assert.equal(runC.status, 'AWAITING_VERIFICATION_APPROVAL', `Task C dispatch ended in ${runC.status}: ${runC.error || ''}`);
  const resC = await verifyAndReviewWithOptionalCorrection(win, preRestart.pid, runC, 'TaskC');

  assert.equal(resC.final.run.status, 'TASK_VERIFIED');
  assert.equal(resC.final.state.verifiedCount, 3, 'All 3 tasks must be TASK_VERIFIED');
  assert.equal(resC.final.state.allTasksVerified, true, 'allTasksVerified must be true');
  assert.equal(resC.final.state.queue.counts.completed, 3, 'Queue must show 3 completed items');
  await win.screenshot({ path: path.join(SCREENSHOT_DIR, '02-live-3tasks-completed.png') });

  // 11. Final restart & SQLite persistence assertion
  await app.close();
  ({ app, win } = await launchApp());
  await win.evaluate(async (wsPath) => {
    await window.nexus.workspaceOpenPath(wsPath);
  }, WORKSPACE_DIR);

  const finalPersisted = await win.evaluate(async () => {
    const ws = await window.nexus.workspaceGetState();
    const pid = ws.activeWorkspace.id;
    const wf = await window.nexus.apiRequest('GET', `/api/projects/${encodeURIComponent(pid)}/workflow`);
    const hist = await window.nexus.apiRequest('GET', `/api/projects/${encodeURIComponent(pid)}/history`);
    return { wf, hist };
  });

  assert.equal(finalPersisted.wf.verifiedCount, 3, '3 TASK_VERIFIED tasks must persist after relaunch');
  assert.equal(finalPersisted.wf.allTasksVerified, true);
  assert.ok(finalPersisted.hist.runs.length >= 4, 'All runs including correction must persist in SQLite');
  await win.screenshot({ path: path.join(SCREENSHOT_DIR, '03-persisted-all-3-tasks.png') });

  await app.close();
  console.log(
    JSON.stringify(
      {
        status: 'PHASE7_9_LIVE_E2E_OK',
        chatgptStatus: chatgpt.connectionStatus,
        antigravityStatus: agy.connectionStatus,
        completedTaskCount: finalPersisted.wf.verifiedCount,
        runIds: finalPersisted.hist.runs.map((r) => r.run_id),
        correctionCount: 1 + resA.corrections + resB.corrections + resC.corrections,
        phaseApprovals: [phase1Id],
        verificationEvidence: [
          { label: 'TaskA-injected-failure', runId: failStep.run.runId, exitCode: failVr?.exitCode, passed: failVr?.passed, verdict: failStep.review?.verdict },
          ...resA.verificationEvidence,
          ...resB.verificationEvidence,
          ...resC.verificationEvidence,
        ],
      },
      null,
      2,
    ),
  );
} finally {
  registry.revokeFixture?.(WORKSPACE_DIR);
  fs.rmSync(APP_DATA_DIR, { recursive: true, force: true });
  fs.rmSync(path.dirname(WORKSPACE_DIR), { recursive: true, force: true });
}
