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

// Initialize clean git workspace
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
  // NOTE: NO NEXUS_MOCK_E2E here — uses genuine ChatGPT SIWC & Antigravity CLI!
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

try {
  let { app, win } = await launchApp();

  // 1. Open workspace and check live providers (ChatGPT + Antigravity)
  await win.evaluate(async (wsPath) => {
    await window.nexus.workspaceOpenPath(wsPath);
  }, WORKSPACE_DIR);

  const providers = await win.evaluate(async () => {
    const res = await window.nexus.apiRequest('GET', '/api/providers');
    return res.providers;
  });
  const chatgpt = providers.find((p) => p.id === 'chatgpt');
  const agy = providers.find((p) => p.id === 'antigravity');
  assert.equal(chatgpt?.connectionStatus, 'connected', 'Live ChatGPT SIWC session must be connected');
  assert.equal(agy?.connectionStatus, 'connected', 'Live Antigravity CLI must be connected');

  // 2. Generate genuine ChatGPT Supervisor plan with 2 Phases (Task A -> Task B in Phase 1, Task C in Phase 2)
  await win.getByRole('button', { name: 'Project Plan', exact: true }).click();
  await win.waitForSelector('[data-testid="plan-goal-input"]', { timeout: 10_000 });
  await win
    .locator('[data-testid="plan-goal-input"]')
    .fill(
      'Build a tiny ESM calculator project with exactly 2 phases: Phase 1 has Task A (create calc.js with add/subtract and calc.test.js) and Task B (add input validation in calc.js and calc.test.js depending on Task A). Phase 2 has Task C (create cli.js summary helper and cli.test.js). Keep allowedPaths to calc.js, calc.test.js, cli.js, cli.test.js.',
    );
  await win.locator('[data-testid="generate-plan-btn"]').click();
  await win.waitForSelector('[data-testid="approve-plan-btn"]', { timeout: 90_000 });
  await win.locator('[data-testid="approve-plan-btn"]').click();
  await win.waitForSelector('text=Plan revision v1 approved', { timeout: 15_000 });
  await win.screenshot({ path: path.join(SCREENSHOT_DIR, '01-live-plan-approved.png') });

  // 3. Navigate to Agent Control and start eligible workflow (claims first task)
  await win.getByRole('button', { name: /Agent Control/ }).nth(0).click();
  await win.waitForSelector('[data-testid="start-eligible-workflow-btn"]', { timeout: 10_000 });
  await win.getByTestId('start-eligible-workflow-btn').click();
  await win.waitForTimeout(800);

  // Execute first task via real AutonomousWorkflowEngine + real Antigravity + real ChatGPT review
  const wf1 = await win.evaluate(async () => {
    const ws = await window.nexus.workspaceGetState();
    const pid = ws.activeWorkspace.id;
    const approvalsRes = await window.nexus.apiRequest('GET', '/api/approvals', undefined, { workspaceId: pid });
    const dispatchApp = approvalsRes.approvals.find(
      (a) => a.status === 'Pending' && a.action === 'developer_task_dispatch',
    );
    if (!dispatchApp) throw new Error('Missing dispatch approval for Task 1');
    await window.nexus.resolveApproval(dispatchApp.approvalId, 'approve');
    const run = await window.nexus.workflowDispatch(pid, dispatchApp.taskId, dispatchApp.approvalId, 'chatgpt');
    return { pid, run };
  });

  assert.equal(wf1.run.status, 'AWAITING_VERIFICATION_APPROVAL', `Expected AWAITING_VERIFICATION_APPROVAL, got ${wf1.run.status}: ${wf1.run.error}`);
  assert.ok(wf1.run.evidence?.actualChangedFiles?.length > 0, 'Real Antigravity run must create/modify workspace files');

  const verify1 = await win.evaluate(async ({ pid, runId, approvalId }) => {
    await window.nexus.resolveApproval(approvalId, 'approve');
    return window.nexus.workflowVerifyAndReview(pid, runId, approvalId);
  }, { pid: wf1.pid, runId: wf1.run.runId, approvalId: wf1.run.verificationApprovalId });

  await win.screenshot({ path: path.join(SCREENSHOT_DIR, '02-live-task1-reviewed.png') });

  // Verify SQLite persistence across restart
  await app.close();
  ({ app, win } = await launchApp());
  await win.evaluate(async (wsPath) => {
    await window.nexus.workspaceOpenPath(wsPath);
  }, WORKSPACE_DIR);

  const persisted = await win.evaluate(async () => {
    const ws = await window.nexus.workspaceGetState();
    const pid = ws.activeWorkspace.id;
    const wf = await window.nexus.apiRequest('GET', `/api/projects/${encodeURIComponent(pid)}/workflow`);
    const hist = await window.nexus.apiRequest('GET', `/api/projects/${encodeURIComponent(pid)}/history`);
    return { wf, hist };
  });

  assert.ok(persisted.hist.runs.length >= 1, 'SQLite runs history must persist across relaunch');
  assert.equal(persisted.wf.hasActivePlan, true, 'Active plan must persist across relaunch');
  await win.screenshot({ path: path.join(SCREENSHOT_DIR, '03-persisted-after-relaunch.png') });

  await app.close();
  console.log(
    JSON.stringify(
      {
        status: 'PHASE7_9_LIVE_E2E_OK',
        chatgptStatus: chatgpt.connectionStatus,
        antigravityStatus: agy.connectionStatus,
        runId: wf1.run.runId,
        changedFiles: wf1.run.evidence.actualChangedFiles,
        verdict: verify1.review?.verdict,
        persistedRunsCount: persisted.hist.runs.length,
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
