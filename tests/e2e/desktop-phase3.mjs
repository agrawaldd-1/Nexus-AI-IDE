#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { _electron as electron } from 'playwright';
import electronPath from 'electron';

const SCREENSHOT_DIR = process.env.NEXUS_SCREENSHOT_DIR
  ? path.resolve(process.env.NEXUS_SCREENSHOT_DIR)
  : path.resolve('C:/Users/DELL/.gemini/antigravity/brain/ba46e24b-c9fe-424b-9302-581ccda0e1f4/scratch/screenshots/phase3');

fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
delete env.NEXUS_DEV_URL;

const app = await electron.launch({
  executablePath: electronPath,
  args: [path.resolve('apps/desktop/electron/main.js')],
  env,
});

try {
  const page = await app.firstWindow();
  const pageErrors = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));

  await page.waitForSelector('text=Nexus AI IDE', { timeout: 15_000 });
  await page.waitForSelector('text=Provider & Backend Summary', { timeout: 10_000 }).catch(() => {});
  await page.waitForTimeout(800);

  // Verify renderer isolation
  const isolation = await page.evaluate(() => ({
    hasNexusBridge: typeof window.nexus === 'object' && window.nexus !== null,
    hasRequire: typeof window.require !== 'undefined',
    hasProcess: typeof window.process !== 'undefined',
    hasIpcRendererOnBridge: typeof window.nexus?.ipcRenderer !== 'undefined',
  }));
  assert.equal(isolation.hasNexusBridge, true);
  assert.equal(isolation.hasRequire, false);
  assert.equal(isolation.hasProcess, false);
  assert.equal(isolation.hasIpcRendererOnBridge, false);

  await page.screenshot({ path: path.join(SCREENSHOT_DIR, '01-home-and-navigation.png') });

  // Navigate to Agent Control -> MOCK Demonstration tab and trigger mock SSE run
  await page.getByRole('button', { name: 'Agent Control' }).click();
  await page.getByRole('button', { name: 'MOCK Demonstration' }).click();
  await page.waitForSelector('text=MOCK DEMONSTRATION MODE', { timeout: 5_000 });
  await page.getByRole('button', { name: 'Emit Mock Run Events' }).click();
  await page.waitForSelector('text=Agent Collaboration (MOCK)', { timeout: 5_000 });
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, '02-agent-control-mock-timeline.png') });

  // Navigate to Settings -> General & System
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  await page.getByRole('button', { name: /General & System/ }).click();
  await page.waitForSelector('text=Application Settings', { timeout: 5_000 });
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, '03-settings-and-providers.png') });

  assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.join('; ')}`);
  console.log('PHASE3_E2E_OK screenshots=' + SCREENSHOT_DIR);
} finally {
  await app.close();
}
