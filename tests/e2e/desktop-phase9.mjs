import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { _electron as electron } from 'playwright';

const ROOT = process.cwd();
const APP_DATA_DIR = path.join(os.tmpdir(), `nexus-phase9-e2e-${Date.now()}`);
const WORKSPACE_DIR = path.join(ROOT, '.tmp-phase9-e2e', `ws-${crypto.randomUUID().slice(0, 6)}`);
const SCREENSHOT_DIR = path.join(
  'C:/Users/DELL/.gemini/antigravity/brain/ba46e24b-c9fe-424b-9302-581ccda0e1f4/scratch/screenshots/phase9',
);

fs.mkdirSync(APP_DATA_DIR, { recursive: true });
fs.mkdirSync(WORKSPACE_DIR, { recursive: true });
fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });

execFileSync('git', ['init'], { cwd: WORKSPACE_DIR, stdio: 'ignore' });
execFileSync('git', ['config', 'user.email', 'e2e@nexus.local'], { cwd: WORKSPACE_DIR, stdio: 'ignore' });
execFileSync('git', ['config', 'user.name', 'Nexus E2E'], { cwd: WORKSPACE_DIR, stdio: 'ignore' });
fs.writeFileSync(path.join(WORKSPACE_DIR, 'package.json'), JSON.stringify({ name: 'phase9-e2e', type: 'module' }, null, 2));
execFileSync('git', ['add', '.'], { cwd: WORKSPACE_DIR, stdio: 'ignore' });
execFileSync('git', ['commit', '-m', 'init'], { cwd: WORKSPACE_DIR, stdio: 'ignore' });

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
env.NEXUS_APP_DATA_DIR = APP_DATA_DIR;
env.NEXUS_E2E_HIDDEN = '1';
env.NEXUS_MOCK_E2E = '1';

console.error('[E2E] launching electron');
const app = await electron.launch({
  args: [path.join(ROOT, 'apps/desktop/electron/main.js')],
  env,
});

try {
  console.error('[E2E] waiting firstWindow');
  const win = await app.firstWindow();
  await win.waitForLoadState('domcontentloaded');
  console.error('[E2E] opening workspace');

  await win.evaluate(async (wsPath) => {
    await window.nexus.workspaceOpenPath(wsPath);
  }, WORKSPACE_DIR);
  await win.reload({ waitUntil: 'domcontentloaded' });
  console.error('[E2E] clicking Agent Control');

  await win.getByRole('button', { name: /Agent Control/ }).nth(0).click({ timeout: 5000 });
  console.error('[E2E] waiting bar');
  await win.waitForSelector('[data-testid="phase9-review-adapters-bar"]', { timeout: 10_000 });

  const barText = await win.locator('[data-testid="phase9-review-adapters-bar"]').innerText();
  assert.match(barText, /node:\s*ready/i);
  assert.match(barText, /python:\s*unavailable/i);
  assert.match(barText, /java:\s*unavailable/i);

  const geminiBadge = await win.locator('[data-testid="gemini-status-badge"]').innerText();
  assert.equal(geminiBadge.trim(), 'unavailable');

  // Verify switching to unavailable Gemini is rejected
  const switchRejected = await win.evaluate(async () => {
    const wsState = await window.nexus.workspaceGetState();
    try {
      await window.nexus.apiRequest(
        'POST',
        `/api/projects/${encodeURIComponent(wsState.activeWorkspace.id)}/supervisor/switch`,
        { supervisorId: 'gemini' },
      );
      return false;
    } catch {
      return true;
    }
  });
  assert.equal(switchRejected, true, 'Switching to unavailable Gemini must be rejected');

  await win.screenshot({ path: path.join(SCREENSHOT_DIR, '01-phase9-adapters-and-gemini-status.png') });

  console.log(
    JSON.stringify(
      {
        status: 'PHASE9_E2E_OK',
        geminiStatus: geminiBadge.trim(),
        switchToUnavailableGeminiRejected: switchRejected,
      },
      null,
      2,
    ),
  );
} finally {
  await app.close();
  fs.rmSync(APP_DATA_DIR, { recursive: true, force: true });
  fs.rmSync(path.dirname(WORKSPACE_DIR), { recursive: true, force: true });
}
