import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { _electron as electron } from 'playwright';
import { FixtureRegistry } from '../../packages/core/verification/fixture-registry.js';

const ROOT = process.cwd();
const APP_DATA_DIR = path.join(os.tmpdir(), `nexus-phase8-e2e-${Date.now()}`);
const WORKSPACE_DIR = path.join(ROOT, '.tmp-phase8-e2e', `ws-${crypto.randomUUID().slice(0, 6)}`);
const SCREENSHOT_DIR = path.join(
  'C:/Users/DELL/.gemini/antigravity/brain/ba46e24b-c9fe-424b-9302-581ccda0e1f4/scratch/screenshots/phase8',
);

fs.mkdirSync(APP_DATA_DIR, { recursive: true });
fs.mkdirSync(WORKSPACE_DIR, { recursive: true });
fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });

// Initialize git workspace
execFileSync('git', ['init'], { cwd: WORKSPACE_DIR, stdio: 'ignore' });
execFileSync('git', ['config', 'user.email', 'e2e@nexus.local'], { cwd: WORKSPACE_DIR, stdio: 'ignore' });
execFileSync('git', ['config', 'user.name', 'Nexus E2E'], { cwd: WORKSPACE_DIR, stdio: 'ignore' });
fs.writeFileSync(path.join(WORKSPACE_DIR, 'package.json'), JSON.stringify({ name: 'phase8-e2e', type: 'module' }, null, 2));
execFileSync('git', ['add', '.'], { cwd: WORKSPACE_DIR, stdio: 'ignore' });
execFileSync('git', ['commit', '-m', 'init'], { cwd: WORKSPACE_DIR, stdio: 'ignore' });

// Pre-register disposable fixture in default FixtureRegistry
const registry = new FixtureRegistry();
registry.registerFixture(WORKSPACE_DIR, { purpose: 'phase8-desktop-e2e' });

function buildChildEnv() {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  env.NEXUS_APP_DATA_DIR = APP_DATA_DIR;
  env.NEXUS_E2E_HIDDEN = '1';
  env.NEXUS_MOCK_E2E = '1';
  return env;
}

async function launchApp() {
  const app = await electron.launch({
    args: [path.join(ROOT, 'apps/desktop/electron/main.js')],
    env: buildChildEnv(),
  });
  await app.evaluate(({ dialog }) => {
    dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false });
  });
  const win = await app.firstWindow();
  await win.waitForLoadState('domcontentloaded');
  return { app, win };
}

try {
  // 1. Launch app, open workspace, seed approved 2-task dependent plan via UI/API
  let { app, win } = await launchApp();

  await win.evaluate(async (wsPath) => {
    await window.nexus.workspaceOpenPath(wsPath);
  }, WORKSPACE_DIR);

  await win.getByRole('button', { name: 'Project Plan', exact: true }).click();
  await win.waitForTimeout(400);

  // Create draft plan via UI (same flow as Phase 7) & approve via UI
  await win.waitForSelector('[data-testid="plan-goal-input"]', { timeout: 8_000 });
  await win
    .locator('[data-testid="plan-goal-input"]')
    .fill('Build calculator utilities with add, subtract, and multiply in two dependent tasks.');
  await win.locator('[data-testid="generate-plan-btn"]').click();
  await win.waitForSelector('[data-testid="approve-plan-btn"]', { timeout: 60_000 });
  await win.locator('[data-testid="approve-plan-btn"]').click();
  await win.waitForSelector('text=Plan revision v1 approved', { timeout: 10_000 });

  const planId = await win.evaluate(async () => {
    const wsState = await window.nexus.workspaceGetState();
    const res = await window.nexus.apiRequest('GET', `/api/projects/${encodeURIComponent(wsState.activeWorkspace.id)}/plan`);
    return res.plan?.plan_id;
  });
  assert.ok(planId, 'Plan should be created and approved');

  await win.screenshot({ path: path.join(SCREENSHOT_DIR, '01-plan-approved.png') });

  // 2. Navigate to Agent Control & verify Autonomous Workflow bar
  await win.getByRole('button', { name: /Agent Control/ }).click();
  await win.waitForSelector('[data-testid="autonomous-workflow-bar"]', { timeout: 10_000 });
  await win.screenshot({ path: path.join(SCREENSHOT_DIR, '02-agent-control-workflow-bar.png') });

  // 3. Start Eligible Workflow -> claims first task & creates dispatch approval
  await win.getByTestId('start-eligible-workflow-btn').click();
  await win.waitForTimeout(500);
  const wfAfterStart = await win.evaluate(async () => {
    const wsState = await window.nexus.workspaceGetState();
    return window.nexus.apiRequest('GET', `/api/projects/${encodeURIComponent(wsState.activeWorkspace.id)}/workflow`);
  });
  assert.equal(wfAfterStart.mode, 'SEMI_AUTONOMOUS');
  assert.ok(wfAfterStart.queue.activeItem, 'First eligible task should be claimed');

  await win.screenshot({ path: path.join(SCREENSHOT_DIR, '03-workflow-started.png') });

  // 4. Close and relaunch to verify SQLite persistence of workflow state & queue
  await app.close();
  ({ app, win } = await launchApp());
  await win.evaluate(async (wsPath) => {
    await window.nexus.workspaceOpenPath(wsPath);
  }, WORKSPACE_DIR);
  await win.getByRole('button', { name: /Agent Control/ }).nth(0).click();
  await win.waitForSelector('[data-testid="autonomous-workflow-bar"]', { timeout: 10_000 });
  const wfAfterRelaunch = await win.evaluate(async () => {
    const wsState = await window.nexus.workspaceGetState();
    return window.nexus.apiRequest('GET', `/api/projects/${encodeURIComponent(wsState.activeWorkspace.id)}/workflow`);
  });
  // On relaunch, CLAIMED item is reconciled to BLOCKED + recoveryPending=true (no silent auto-write!)
  assert.equal(wfAfterRelaunch.recoveryPending, true, 'Interrupted claim must require recovery acknowledgement on restart');
  await win.screenshot({ path: path.join(SCREENSHOT_DIR, '04-restart-recovery-guard.png') });

  await app.close();
  console.log(
    JSON.stringify(
      {
        status: 'PHASE8_LIVE_E2E_OK',
        planId,
        claimedTaskId: wfAfterStart.queue.activeItem.task_id,
        recoveryPendingAfterRestart: wfAfterRelaunch.recoveryPending,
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
