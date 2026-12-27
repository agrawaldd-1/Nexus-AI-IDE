#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { _electron as electron } from 'playwright';
import electronPath from 'electron';

const SCREENSHOT_DIR = path.resolve(
  'C:/Users/DELL/.gemini/antigravity/brain/ba46e24b-c9fe-424b-9302-581ccda0e1f4/scratch/screenshots/phase7',
);
fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });

const wsBase = path.join(process.env.LOCALAPPDATA || os.homedir(), 'NexusAIIDE', 'poc-workspaces');
fs.mkdirSync(wsBase, { recursive: true });
const demoWs = fs.mkdtempSync(path.join(wsBase, 'phase7-e2e-'));
fs.writeFileSync(path.join(demoWs, 'README.md'), '# Phase 7 Plan Demo\n', 'utf8');
spawnSync('git', ['init'], { cwd: demoWs, shell: false });
spawnSync('git', ['config', 'user.name', 'Test'], { cwd: demoWs, shell: false });
spawnSync('git', ['config', 'user.email', 'test@local.invalid'], { cwd: demoWs, shell: false });
spawnSync('git', ['add', '.'], { cwd: demoWs, shell: false });
spawnSync('git', ['commit', '-m', 'init'], { cwd: demoWs, shell: false });

const env = { ...process.env, NEXUS_E2E_HIDDEN: '1' };
delete env.ELECTRON_RUN_AS_NODE;
delete env.NEXUS_DEV_URL;

async function launch() {
  const app = await electron.launch({
    executablePath: electronPath,
    args: [path.resolve('apps/desktop/electron/main.js')],
    env,
  });
  const page = await app.firstWindow();
  await app.evaluate(({ dialog }) => {
    dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false });
  });
  await page.waitForSelector('text=Nexus AI IDE', { timeout: 15_000 });
  await page.waitForTimeout(500);
  return { app, page };
}

let app1;
try {
  const l1 = await launch();
  app1 = l1.app;
  const page = l1.page;

  await page.evaluate(async (wsPath) => {
    await window.nexus.workspaceOpenPath(wsPath);
  }, demoWs);
  await page.getByRole('button', { name: 'Project Plan', exact: true }).click();
  await page.waitForSelector('[data-testid="plan-goal-input"]', { timeout: 8_000 });

  await page
    .locator('[data-testid="plan-goal-input"]')
    .fill('Build a small JavaScript calculator module with add, subtract, and unit tests in two phases.');
  await page.locator('[data-testid="generate-plan-btn"]').click();

  await page.waitForSelector('[data-testid="approve-plan-btn"]', { timeout: 60_000 });
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, '01-generated-project-plan.png') });

  await page.locator('[data-testid="approve-plan-btn"]').click();
  await page.waitForSelector('text=Plan revision v1 approved', { timeout: 10_000 });
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, '02-approved-plan-dag.png') });

  await page.locator('[data-testid="export-nexus-memory-btn"]').click();
  await page.waitForSelector('text=Exported 9 files into .nexus/', { timeout: 10_000 });
  assert.ok(fs.existsSync(path.join(demoWs, '.nexus', 'REQUIREMENTS.md')));
  assert.ok(fs.existsSync(path.join(demoWs, '.nexus', 'PROJECT_PLAN.md')));

  await page.getByRole('button', { name: /Project Memory/ }).click();
  await page.waitForSelector('[data-testid="memory-entry-card"]', { timeout: 8_000 });
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, '03-persistent-project-memory.png') });

  await app1.close();
  app1 = null;

  // Relaunch and confirm SQLite restores plan & memory
  const l2 = await launch();
  const app2 = l2.app;
  const page2 = l2.page;
  try {
    await page2.evaluate(async (wsPath) => {
      await window.nexus.workspaceOpenPath(wsPath);
    }, demoWs);
    await page2.getByRole('button', { name: 'Project Plan', exact: true }).click();
    await page2.waitForSelector('text=Verified Tasks', { timeout: 8_000 });
    await page2.screenshot({ path: path.join(SCREENSHOT_DIR, '04-restored-after-relaunch.png') });

    console.log(
      JSON.stringify({
        status: 'PHASE7_E2E_OK',
        nexusExported: true,
        restoredAfterRelaunch: true,
        screenshotsDir: SCREENSHOT_DIR,
      }),
    );
  } finally {
    await app2.close();
  }
} finally {
  if (app1) await app1.close();
  fs.rmSync(demoWs, { recursive: true, force: true });
}
