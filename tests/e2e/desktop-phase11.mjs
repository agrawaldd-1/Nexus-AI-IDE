import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { _electron as electron } from 'playwright';

const ROOT = process.cwd();
const APP_DATA_DIR = path.join(os.tmpdir(), `nexus-phase11-e2e-${Date.now()}`);
const WORKSPACE_DIR = path.join(ROOT, '.tmp-phase11-e2e', `ws-${crypto.randomUUID().slice(0, 6)}`);
const SCREENSHOT_DIR = path.join(
  'C:/Users/DELL/.gemini/antigravity/brain/ba46e24b-c9fe-424b-9302-581ccda0e1f4/scratch/screenshots/phase11',
);

fs.mkdirSync(APP_DATA_DIR, { recursive: true });
fs.mkdirSync(WORKSPACE_DIR, { recursive: true });
fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });

execFileSync('git', ['init'], { cwd: WORKSPACE_DIR, stdio: 'ignore' });
execFileSync('git', ['config', 'user.email', 'e2e@nexus.local'], { cwd: WORKSPACE_DIR, stdio: 'ignore' });
execFileSync('git', ['config', 'user.name', 'Nexus E2E'], { cwd: WORKSPACE_DIR, stdio: 'ignore' });
fs.writeFileSync(path.join(WORKSPACE_DIR, 'package.json'), JSON.stringify({ name: 'phase11-e2e', type: 'module' }, null, 2));
execFileSync('git', ['add', '.'], { cwd: WORKSPACE_DIR, stdio: 'ignore' });
execFileSync('git', ['commit', '-m', 'init'], { cwd: WORKSPACE_DIR, stdio: 'ignore' });

function buildEnv() {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  env.NEXUS_APP_DATA_DIR = APP_DATA_DIR;
  env.NEXUS_E2E_HIDDEN = '1';
  return env;
}

async function launchApp() {
  const app = await electron.launch({
    args: [path.join(ROOT, 'apps/desktop/electron/main.js')],
    env: buildEnv(),
  });
  app.process()?.stderr?.on('data', (d) => process.stderr.write(`[ELECTRON] ${d}`));
  await app.evaluate(({ dialog }) => {
    dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false });
  });
  const win = await app.firstWindow();
  win.on('pageerror', (e) => console.error('[PAGEERROR]', e.message));
  win.on('close', () => console.error('[WIN_CLOSED]'));
  await win.waitForLoadState('domcontentloaded');
  return { app, win };
}

try {
  let { app, win } = await launchApp();
  await win.evaluate(async (wsPath) => {
    await window.nexus.workspaceOpenPath(wsPath);
  }, WORKSPACE_DIR);

  // Generate & approve a multi-phase plan
  await win.getByRole('button', { name: 'Project Plan', exact: true }).click();
  await win.waitForSelector('[data-testid="plan-goal-input"]', { timeout: 8_000 });
  await win
    .locator('[data-testid="plan-goal-input"]')
    .fill('Build a small JavaScript calculator module with add, subtract, and unit tests in two phases.');
  await win.locator('[data-testid="generate-plan-btn"]').click();
  await win.waitForSelector('[data-testid="approve-plan-btn"]', { timeout: 90_000 });
  await win.locator('[data-testid="approve-plan-btn"]').click();
  await win.waitForSelector('text=Plan revision v1 approved', { timeout: 10_000 });

  await win.getByRole('button', { name: /Agent Control/ }).nth(0).click();
  await win.waitForSelector('[data-testid="approve-policy-btn"]', { timeout: 10_000 });

  // Verify AUTONOMOUS rejected without policy approval
  const autoBlockedWithoutPolicy = await win.evaluate(async () => {
    const ws = await window.nexus.workspaceGetState();
    try {
      await window.nexus.apiRequest(
        'POST',
        `/api/projects/${encodeURIComponent(ws.activeWorkspace.id)}/workflow/mode`,
        { mode: 'AUTONOMOUS' },
      );
      return false;
    } catch {
      return true;
    }
  });
  assert.equal(autoBlockedWithoutPolicy, true);

  // Approve Execution Policy -> switch to AUTONOMOUS -> test Pause & Restart persistence
  await win.getByTestId('approve-policy-btn').click();
  await win.waitForSelector('text=Policy v1 Approved', { timeout: 5_000 });
  await win.getByTestId('workflow-mode-select').selectOption('AUTONOMOUS');
  await win.waitForTimeout(400);
  await win.screenshot({ path: path.join(SCREENSHOT_DIR, '01-autonomous-policy-approved.png') });

  await win.getByTestId('stop-safe-boundary-btn').click();
  await win.waitForTimeout(300);

  await app.close();
  ({ app, win } = await launchApp());
  await win.evaluate(async (wsPath) => {
    await window.nexus.workspaceOpenPath(wsPath);
  }, WORKSPACE_DIR);

  const restored = await win.evaluate(async () => {
    const ws = await window.nexus.workspaceGetState();
    return window.nexus.apiRequest('GET', `/api/projects/${encodeURIComponent(ws.activeWorkspace.id)}/workflow`);
  });
  assert.equal(restored.policy?.ownerApproved, true, 'Approved Execution Policy must persist across restart');
  assert.equal(restored.mode, 'PAUSED', 'PAUSED mode must persist across restart');

  await app.close();
  console.log(
    JSON.stringify(
      {
        status: 'PHASE11_E2E_OK',
        autoBlockedWithoutPolicy,
        policyRevision: restored.policy.revision,
        persistedMode: restored.mode,
      },
      null,
      2,
    ),
  );
} finally {
  fs.rmSync(APP_DATA_DIR, { recursive: true, force: true });
  fs.rmSync(path.dirname(WORKSPACE_DIR), { recursive: true, force: true });
}
