import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { _electron as electron } from 'playwright';

const ROOT = process.cwd();
const APP_DATA_DIR = path.join(os.tmpdir(), `nexus-phase10-e2e-${Date.now()}`);
const WORKSPACE_DIR = path.join(ROOT, '.tmp-phase10-e2e', `ws-${crypto.randomUUID().slice(0, 6)}`);
const SCREENSHOT_DIR = path.join(
  'C:/Users/DELL/.gemini/antigravity/brain/ba46e24b-c9fe-424b-9302-581ccda0e1f4/scratch/screenshots/phase10',
);

fs.mkdirSync(APP_DATA_DIR, { recursive: true });
fs.mkdirSync(WORKSPACE_DIR, { recursive: true });
fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });

execFileSync('git', ['init'], { cwd: WORKSPACE_DIR, stdio: 'ignore' });
execFileSync('git', ['config', 'user.email', 'e2e@nexus.local'], { cwd: WORKSPACE_DIR, stdio: 'ignore' });
execFileSync('git', ['config', 'user.name', 'Nexus E2E'], { cwd: WORKSPACE_DIR, stdio: 'ignore' });
fs.writeFileSync(path.join(WORKSPACE_DIR, 'index.js'), 'export const version = 1;\n');
execFileSync('git', ['add', '.'], { cwd: WORKSPACE_DIR, stdio: 'ignore' });
execFileSync('git', ['commit', '-m', 'init'], { cwd: WORKSPACE_DIR, stdio: 'ignore' });

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
env.NEXUS_APP_DATA_DIR = APP_DATA_DIR;
env.NEXUS_E2E_HIDDEN = '1';
env.NEXUS_MOCK_E2E = '1';

const app = await electron.launch({
  args: [path.join(ROOT, 'apps/desktop/electron/main.js')],
  env,
});
await app.evaluate(({ dialog }) => {
  dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false });
});

try {
  const win = await app.firstWindow();
  await win.waitForLoadState('domcontentloaded');

  await win.evaluate(async (wsPath) => {
    await window.nexus.workspaceOpenPath(wsPath);
  }, WORKSPACE_DIR);

  await win.getByRole('button', { name: 'Workspace', exact: true }).click();
  await win.waitForSelector('[data-testid="bottom-dev-panel"]', { timeout: 10_000 });

  // 1. Create real PowerShell terminal and execute harmless command
  await win.getByTestId('new-terminal-btn').click();
  await win.waitForTimeout(800);
  const termSess = await win.evaluate(async () => {
    const ws = await window.nexus.workspaceGetState();
    const res = await window.nexus.apiRequest('GET', '/api/terminal/sessions', undefined, { projectId: ws.activeWorkspace.id });
    const t = res.sessions[0];
    await window.nexus.terminalWrite(t.termId, 'echo NEXUS_P10_TERM_OK\r\n');
    return t;
  });
  await win.waitForTimeout(1200);
  const scrollbackRes = await win.evaluate(async (termId) => {
    return window.nexus.apiRequest('GET', `/api/terminal/sessions/${encodeURIComponent(termId)}/scrollback`);
  }, termSess.termId);
  assert.ok(scrollbackRes.scrollback.includes('NEXUS_P10_TERM_OK'), 'Real terminal must output NEXUS_P10_TERM_OK');
  await win.screenshot({ path: path.join(SCREENSHOT_DIR, '01-integrated-terminal.png') });

  // 2. Switch to Processes tab and stop the running terminal process
  await win.getByTestId('bottom-tab-processes').click();
  await win.waitForSelector(`[data-testid="stop-process-${termSess.processRecordId}"]`, { timeout: 5_000 });
  await win.getByTestId(`stop-process-${termSess.processRecordId}`).click();
  await win.waitForTimeout(500);
  await win.screenshot({ path: path.join(SCREENSHOT_DIR, '02-process-manager.png') });

  // 3. Open Source Control panel, create local checkpoint, modify index.js + add unrelated notes.txt, preview & restore!
  await win.getByRole('button', { name: 'Changes', exact: true }).click();
  await win.waitForSelector('[data-testid="source-control-panel"]', { timeout: 5_000 });
  await win.getByTestId('create-checkpoint-btn').click();
  await win.waitForSelector('[data-testid^="preview-restore-"]', { timeout: 10_000 });

  fs.writeFileSync(path.join(WORKSPACE_DIR, 'index.js'), 'export const version = 999;\n');
  fs.writeFileSync(path.join(WORKSPACE_DIR, 'notes.txt'), 'unrelated owner file\n');

  const chkId = await win.evaluate(async () => {
    const ws = await window.nexus.workspaceGetState();
    const res = await window.nexus.apiRequest('GET', '/api/checkpoints', undefined, { projectId: ws.activeWorkspace.id });
    return res.checkpoints[0].checkpointId;
  });

  await win.getByTestId(`preview-restore-${chkId}`).click();
  await win.waitForSelector('[data-testid="restore-preview-card"]', { timeout: 5_000 });
  await win.screenshot({ path: path.join(SCREENSHOT_DIR, '03-checkpoint-restore-preview.png') });

  await win.getByTestId('confirm-restore-btn').click();
  await win.waitForTimeout(500);

  assert.equal(fs.readFileSync(path.join(WORKSPACE_DIR, 'index.js'), 'utf8'), 'export const version = 1;\n');
  assert.equal(fs.readFileSync(path.join(WORKSPACE_DIR, 'notes.txt'), 'utf8'), 'unrelated owner file\n');

  console.log(
    JSON.stringify(
      {
        status: 'PHASE10_LIVE_E2E_OK',
        terminalId: termSess.termId,
        checkpointId: chkId,
        restoredIndexJs: true,
        preservedUnrelatedNotes: true,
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
