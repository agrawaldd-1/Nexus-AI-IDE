#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { _electron as electron } from 'playwright';
import electronPath from 'electron';
import { defaultFixtureRegistry } from '../../packages/core/verification/fixture-registry.js';

const SCREENSHOT_DIR = path.resolve(
  'C:/Users/DELL/.gemini/antigravity/brain/ba46e24b-c9fe-424b-9302-581ccda0e1f4/scratch/screenshots/phase6',
);
fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });

// Create a disposable workspace strictly outside %TEMP% (under %LOCALAPPDATA%\NexusAIIDE\poc-workspaces)
const wsBase = path.join(process.env.LOCALAPPDATA || os.homedir(), 'NexusAIIDE', 'poc-workspaces');
fs.mkdirSync(wsBase, { recursive: true });
const demoWs = fs.mkdtempSync(path.join(wsBase, 'phase6-live-e2e-'));
fs.mkdirSync(path.join(demoWs, 'src'), { recursive: true });
fs.mkdirSync(path.join(demoWs, 'test'), { recursive: true });
fs.writeFileSync(
  path.join(demoWs, 'src', 'math.js'),
  'export function add(a, b) {\n  return a + b;\n}\n',
  'utf8',
);
fs.writeFileSync(
  path.join(demoWs, 'test', 'math.test.js'),
  "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { add } from '../src/math.js';\n\ntest('add works', () => {\n  assert.equal(add(2, 3), 5);\n});\n",
  'utf8',
);
spawnSync('git', ['init'], { cwd: demoWs, shell: false });
spawnSync('git', ['config', 'user.name', 'Test'], { cwd: demoWs, shell: false });
spawnSync('git', ['config', 'user.email', 'test@local.invalid'], { cwd: demoWs, shell: false });
spawnSync('git', ['add', '.'], { cwd: demoWs, shell: false });
spawnSync('git', ['commit', '-m', 'baseline'], { cwd: demoWs, shell: false });
defaultFixtureRegistry.registerFixture(demoWs, { owner: 'e2e_phase6', purpose: 'live_smoke' });

const env = { ...process.env, NEXUS_E2E_HIDDEN: '1' };
delete env.ELECTRON_RUN_AS_NODE;
delete env.NEXUS_DEV_URL;

const app = await electron.launch({
  executablePath: electronPath,
  args: [path.resolve('apps/desktop/electron/main.js')],
  env,
});
app.process()?.stderr?.on('data', (d) => console.error('ELECTRON_STDERR:', d.toString()));
app.process()?.on('exit', (code, sig) => console.error('ELECTRON_EXIT:', code, sig));

try {
  const page = await app.firstWindow();
  // Wire trusted main-process owner confirmation dialog for automated E2E testing
  await app.evaluate(({ dialog }) => {
    dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false });
  });
  page.on('pageerror', (err) => console.error('PAGEERROR:', err));
  page.on('console', (msg) => {
    if (msg.type() === 'error') console.error('CONSOLE_ERROR:', msg.text());
  });
  await page.waitForSelector('text=Nexus AI IDE', { timeout: 15_000 });
  await page.waitForTimeout(800);

  // 1. Open disposable workspace
  await page.evaluate(async (wsPath) => {
    await window.nexus.workspaceOpenPath(wsPath);
  }, demoWs);
  await page.getByRole('button', { name: 'Workspace', exact: true }).click();
  await page.waitForSelector('text=src', { timeout: 8_000 });

  // 2. Verify live provider statuses
  const provResp = await page.evaluate(async () => window.nexus.apiRequest('GET', '/api/providers'));
  const chatgpt = provResp.providers.find((p) => p.id === 'chatgpt');
  const agy = provResp.providers.find((p) => p.id === 'antigravity');
  assert.equal(chatgpt?.connectionStatus, 'connected');
  assert.equal(agy?.connectionStatus, 'connected');

  // 3. Go to Discussion and open TaskSpec Proposal modal
  await page.getByRole('button', { name: 'Discussion', exact: true }).click();
  await page.waitForSelector('[data-testid="create-task-proposal-btn"]', { timeout: 8_000 });
  await page.locator('[data-testid="create-task-proposal-btn"]').click();
  await page.waitForSelector('[data-testid="task-proposal-modal"]', { timeout: 5_000 });

  await page.locator('[data-testid="proposal-title-input"]').fill('Add subtract(a, b) to src/math.js');
  await page
    .locator('[data-testid="proposal-objective-input"]')
    .fill('Export subtract(a, b) in src/math.js and add a unit test in test/math.test.js. Keep existing add(a, b).');
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, '01-task-proposal.png') });
  await page.locator('[data-testid="submit-proposal-btn"]').click();

  // 4. Observe pending approval in Agent Control
  await page.waitForSelector('[data-testid="approve-start-task-btn"]', { timeout: 8_000 });
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, '02-pending-approval.png') });

  // 5. Approve & Start real Antigravity task
  await page.locator('[data-testid="approve-start-task-btn"]').click();
  await page.waitForSelector('[data-testid="cancel-active-run-btn"]', { timeout: 10_000 });
  await page.waitForTimeout(1500);
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, '03-live-antigravity-work.png') });

  // Wait for Antigravity completion -> AWAITING_VERIFICATION_APPROVAL
  await page.waitForSelector('[data-testid="approve-verify-run-btn"]', { timeout: 120_000 });
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, '04-real-file-changes.png') });

  // 6. Introduce a controlled harmless failing test fixture before isolated verification
  fs.appendFileSync(
    path.join(demoWs, 'test', 'math.test.js'),
    "\ntest('controlled edge-case check: subtract throws on non-number', () => {\n  assert.throws(() => subtract('a', 1), TypeError);\n});\n",
    'utf8',
  );

  await page.locator('[data-testid="approve-verify-run-btn"]').click();
  await page.waitForSelector('[data-testid="run-supervisor-review-btn"]', { timeout: 30_000 });
  const failBody = await page.locator('body').innerText();
  assert.ok(failBody.includes('exit 1 (FAILED)'), 'Must observe real exit 1 failure in UI');
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, '05-verification-results.png') });

  // 7. Run ChatGPT Supervisor review on failed verification -> CHANGES_REQUIRED
  await page.locator('[data-testid="run-supervisor-review-btn"]').click();
  await page.waitForSelector('[data-testid="supervisor-review-card"]', { timeout: 45_000 });
  await page.waitForSelector('[data-testid="approve-start-task-btn"]', { timeout: 10_000 });
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, '06-supervisor-review.png') });

  // 8. Approve bounded correction -> Antigravity fixes -> verify -> Supervisor PASS
  await page.locator('[data-testid="approve-start-task-btn"]').click();
  await page.waitForTimeout(1500);
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, '07-correction-activity.png') });

  await page.waitForSelector('[data-testid="approve-verify-run-btn"]', { timeout: 120_000 });
  await page.locator('[data-testid="approve-verify-run-btn"]').click();
  await page.waitForSelector('[data-testid="run-supervisor-review-btn"]', { timeout: 30_000 });
  await page.locator('[data-testid="run-supervisor-review-btn"]').click();

  await page.waitForSelector('[data-testid="active-run-status"]:has-text("TASK_VERIFIED")', {
    timeout: 45_000,
  });
  const passBody = await page.locator('body').innerText();
  assert.ok(passBody.includes('exit 0 (PASSED)'), 'Must observe real exit 0 verification in UI');
  const mathSrc = fs.readFileSync(path.join(demoWs, 'src', 'math.js'), 'utf8');
  assert.ok(mathSrc.includes('subtract'), 'src/math.js must genuinely contain subtract');
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, '08-completed-run.png') });

  // 9. Separate safe cancellation test
  await page.getByRole('button', { name: 'Discussion', exact: true }).click();
  await page.locator('[data-testid="create-task-proposal-btn"]').click();
  await page.locator('[data-testid="proposal-title-input"]').fill('Add multiply(a, b) for cancel test');
  await page
    .locator('[data-testid="proposal-objective-input"]')
    .fill('Add multiply(a, b) to src/math.js and test it.');
  await page.locator('[data-testid="submit-proposal-btn"]').click();

  await page.waitForSelector('[data-testid="approve-start-task-btn"]', { timeout: 8_000 });
  await page.locator('[data-testid="approve-start-task-btn"]').click();
  await page.waitForSelector('[data-testid="cancel-active-run-btn"]', { timeout: 10_000 });
  await page.locator('[data-testid="cancel-active-run-btn"]').click();
  await page.waitForSelector('[data-testid="active-run-status"]:has-text("CANCELED")', {
    timeout: 30_000,
  });
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, '09-cancellation-state.png') });

  const actualElectronVersion = await app.evaluate(() => process.versions.electron);
  console.log(
    JSON.stringify({
      status: 'PHASE6_1_LIVE_E2E_OK',
      electronVersion: actualElectronVersion,
      workspaceOutsideTemp: !demoWs.toLowerCase().includes('\\temp\\'),
      ownerDialogHooked: true,
      realFileVerified: mathSrc.includes('subtract'),
      correctionLoopVerified: true,
      taskVerified: true,
      cancellationVerified: true,
      screenshotsDir: SCREENSHOT_DIR,
    }),
  );
} finally {
  await app.close();
  defaultFixtureRegistry.unregisterFixture(demoWs);
  fs.rmSync(demoWs, { recursive: true, force: true });
}
