import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { _electron as electron } from 'playwright';

const ROOT = process.cwd();
const PACKAGED_EXE = path.join(ROOT, 'release', 'win-unpacked', 'Nexus AI IDE.exe');
const INSTALLER_EXE = path.join(ROOT, 'release', 'Nexus-AI-IDE-Setup-0.2.0-beta.1.exe');
const APP_DATA_DIR = path.join(os.tmpdir(), `nexus-phase14-e2e-${Date.now()}`);
const WORKSPACE_DIR = path.join(ROOT, '.tmp-phase14-e2e', `ws-${crypto.randomUUID().slice(0, 6)}`);
const SCREENSHOT_DIR = path.join(
  'C:/Users/DELL/.gemini/antigravity/brain/ba46e24b-c9fe-424b-9302-581ccda0e1f4/scratch/screenshots/phase14',
);

assert.ok(fs.existsSync(PACKAGED_EXE), `Packaged executable not found: ${PACKAGED_EXE}`);
assert.ok(fs.existsSync(INSTALLER_EXE), `Installer executable not found: ${INSTALLER_EXE}`);

fs.mkdirSync(APP_DATA_DIR, { recursive: true });
fs.mkdirSync(WORKSPACE_DIR, { recursive: true });
fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });

execFileSync('git', ['init'], { cwd: WORKSPACE_DIR, stdio: 'ignore' });
execFileSync('git', ['config', 'user.email', 'e2e@nexus.local'], { cwd: WORKSPACE_DIR, stdio: 'ignore' });
execFileSync('git', ['config', 'user.name', 'Nexus E2E'], { cwd: WORKSPACE_DIR, stdio: 'ignore' });
fs.writeFileSync(path.join(WORKSPACE_DIR, 'hello.js'), 'export const hi = "packaged";\n');
execFileSync('git', ['add', '.'], { cwd: WORKSPACE_DIR, stdio: 'ignore' });
execFileSync('git', ['commit', '-m', 'init'], { cwd: WORKSPACE_DIR, stdio: 'ignore' });

function buildEnv() {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  env.NEXUS_APP_DATA_DIR = APP_DATA_DIR;
  env.NEXUS_E2E_HIDDEN = '1';
  return env;
}

async function launchPackaged() {
  const app = await electron.launch({
    executablePath: PACKAGED_EXE,
    env: buildEnv(),
  });
  const win = await app.firstWindow();
  await win.waitForLoadState('domcontentloaded');
  return { app, win };
}

try {
  let { app, win } = await launchPackaged();

  const appInfo = await win.evaluate(async () => window.nexus.getAppInfo());
  assert.equal(appInfo.version, '0.2.0-beta.1');

  await win.evaluate(async (wsPath) => {
    await window.nexus.workspaceOpenPath(wsPath);
  }, WORKSPACE_DIR);

  const checks = await win.evaluate(async () => {
    const [prov, term, git, sec] = await Promise.all([
      window.nexus.apiRequest('GET', '/api/providers'),
      window.nexus.apiRequest('GET', '/api/terminal/capabilities'),
      window.nexus.apiRequest('GET', '/api/git/detailed-status'),
      window.nexus.apiRequest('GET', '/api/security/audit'),
    ]);
    return { prov, term, git, sec };
  });

  assert.equal(checks.term.available, true, 'Packaged app must unpack node-pty cleanly');
  assert.equal(checks.git.isGitRepo, true, 'Packaged app Git integration must work');
  assert.equal(checks.prov.providers.find((p) => p.id === 'gemini')?.connectionStatus, 'unavailable');
  assert.equal(checks.prov.providers.find((p) => p.id === 'claude')?.connectionStatus, 'unavailable');
  assert.equal(checks.sec.electronSecurity.contextIsolation, true);
  await win.screenshot({ path: path.join(SCREENSHOT_DIR, '01-packaged-app-running.png') });

  // Relaunch packaged app to verify SQLite state persistence
  await app.close();
  ({ app, win } = await launchPackaged());
  const wsAfterRestart = await win.evaluate(async () => window.nexus.workspaceGetState());
  assert.ok(
    wsAfterRestart.recentWorkspaces.some((w) => w.path.toLowerCase() === WORKSPACE_DIR.toLowerCase()),
    'Packaged app must persist recent workspaces across restart',
  );
  await win.screenshot({ path: path.join(SCREENSHOT_DIR, '02-packaged-app-relaunch.png') });

  await app.close();
  console.log(
    JSON.stringify(
      {
        status: 'PHASE14_PACKAGED_E2E_OK',
        version: appInfo.version,
        packagedExe: PACKAGED_EXE,
        installerExe: INSTALLER_EXE,
        terminalAvailableInPackagedApp: checks.term.available,
        gitRepoDetected: checks.git.isGitRepo,
        realProjectAutonomousExecution: checks.sec.realProjectAutonomousExecution,
      },
      null,
      2,
    ),
  );
} finally {
  fs.rmSync(APP_DATA_DIR, { recursive: true, force: true });
  fs.rmSync(path.dirname(WORKSPACE_DIR), { recursive: true, force: true });
}
