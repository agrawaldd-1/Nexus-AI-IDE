#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { _electron as electron } from 'playwright';
import electronPath from 'electron';

const SCREENSHOT_DIR = path.resolve(
  'C:/Users/DELL/.gemini/antigravity/brain/ba46e24b-c9fe-424b-9302-581ccda0e1f4/scratch/screenshots/phase4',
);
fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });

// Create a disposable mixed-language project (JS + Python + Git)
const demoWs = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-p4-e2e-ws-'));
fs.mkdirSync(path.join(demoWs, 'src'), { recursive: true });
fs.writeFileSync(path.join(demoWs, 'src', 'index.js'), 'export function greet(name) {\n  return `Hello, ${name}`;\n}\n', 'utf8');
fs.writeFileSync(path.join(demoWs, 'src', 'calc.py'), 'def add(a, b):\n    return a + b\n', 'utf8');
fs.writeFileSync(path.join(demoWs, 'README.md'), '# Mixed Language Demo\n', 'utf8');
spawnSync('git', ['init'], { cwd: demoWs, shell: false });
spawnSync('git', ['config', 'user.name', 'Test'], { cwd: demoWs, shell: false });
spawnSync('git', ['config', 'user.email', 'test@local.invalid'], { cwd: demoWs, shell: false });
spawnSync('git', ['add', '.'], { cwd: demoWs, shell: false });
spawnSync('git', ['commit', '-m', 'baseline'], { cwd: demoWs, shell: false });

// Modify src/index.js on disk so Git diff has a real change
fs.writeFileSync(
  path.join(demoWs, 'src', 'index.js'),
  'export function greet(name) {\n  return `Welcome to Nexus, ${name}!`;\n}\n',
  'utf8',
);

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
  await page.waitForSelector('text=Nexus AI IDE', { timeout: 15_000 });
  await page.waitForTimeout(600);

  // Open disposable workspace via preload bridge and navigate to Workspace
  await page.evaluate(async (wsPath) => {
    await window.nexus.workspaceOpenPath(wsPath);
  }, demoWs);

  await page.getByRole('button', { name: 'Workspace', exact: true }).click();
  await page.waitForSelector('text=README.md', { timeout: 8_000 });

  // Expand src/ folder and open both index.js and calc.py in Monaco tabs
  await page.getByText('src', { exact: true }).click();
  await page.waitForSelector('text=index.js', { timeout: 5_000 });
  await page.getByText('index.js', { exact: true }).click();
  await page.waitForSelector('[data-testid="monaco-container"]', { timeout: 10_000 });
  await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, '04-workspace-explorer.png') });

  await page.getByText('calc.py', { exact: true }).click();
  await page.waitForTimeout(500);

  // Save a real edit to README.md via Ctrl+S
  await page.getByText('README.md', { exact: true }).click();
  await page.waitForTimeout(400);
  await page.locator('[data-testid="monaco-container"]').click();
  await page.keyboard.press('End');
  await page.keyboard.type('Edited via Monaco');
  await page.keyboard.press('Control+s');
  await page.waitForTimeout(500);

  const savedContent = fs.readFileSync(path.join(demoWs, 'README.md'), 'utf8');
  assert.ok(savedContent.includes('Edited via Monaco'), 'Expected README.md to be saved on disk');
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, '05-monaco-multi-tab.png') });

  // Search view
  await page.getByRole('button', { name: 'Search' }).click();
  await page.getByPlaceholder('Search file contents...').fill('Welcome to Nexus');
  await page.getByRole('button', { name: 'Go', exact: true }).click();
  await page.waitForSelector('text=src/index.js', { timeout: 5_000 });
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, '06-project-search.png') });

  // Git Changes & Diff view
  await page.getByRole('button', { name: 'Changes' }).click();
  await page.waitForSelector('text=src/index.js', { timeout: 5_000 });
  await page.locator('aside').getByText('src/index.js').click();
  await page.waitForSelector('text=Diff: src/index.js', { timeout: 8_000 });
  await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, '07-git-changes-diff.png') });

  console.log('PHASE4_E2E_OK screenshots=' + SCREENSHOT_DIR);
} finally {
  await app.close();
  fs.rmSync(demoWs, { recursive: true, force: true });
}
