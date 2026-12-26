#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { _electron as electron } from 'playwright';
import electronPath from 'electron';

const SCREENSHOT_DIR = path.resolve(
  'C:/Users/DELL/.gemini/antigravity/brain/ba46e24b-c9fe-424b-9302-581ccda0e1f4/scratch/screenshots/phase5',
);
fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });

// Create a disposable demonstration workspace (no private project or personal data)
const demoWs = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-p5-live-ws-'));
fs.writeFileSync(
  path.join(demoWs, 'calculator.js'),
  'export function add(a, b) {\n  return a + b;\n}\n\nexport function multiply(a, b) {\n  return a * b;\n}\n',
  'utf8',
);
fs.writeFileSync(path.join(demoWs, 'README.md'), '# Disposable Phase 5 Demo\n', 'utf8');

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
delete env.NEXUS_DEV_URL;

async function launchIde() {
  const app = await electron.launch({
    executablePath: electronPath,
    args: [path.resolve('apps/desktop/electron/main.js')],
    env,
  });
  const page = await app.firstWindow();
  await page.waitForSelector('text=Nexus AI IDE', { timeout: 15_000 });
  await page.waitForTimeout(600);
  return { app, page };
}

let app1;
let savedConvTitle = '';
let savedAssistantSnippet = '';

try {
  const launched = await launchIde();
  app1 = launched.app;
  const page = launched.page;

  // 1. Open disposable workspace and load it in Workspace view
  await page.evaluate(async (wsPath) => {
    await window.nexus.workspaceOpenPath(wsPath);
  }, demoWs);
  await page.getByRole('button', { name: 'Workspace', exact: true }).click();
  await page.waitForSelector('text=calculator.js', { timeout: 8_000 });
  await page.getByText('calculator.js', { exact: true }).click();
  await page.waitForTimeout(400);

  // 2. Navigate to Settings -> AI Providers & Supervisor
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.waitForSelector('text=AI Account Connections & Supervisor', { timeout: 8_000 });
  await page.waitForTimeout(1500); // Allow live refreshStatus + usage + model discovery

  const bodyText = await page.locator('body').innerText();
  assert.ok(bodyText.includes('ChatGPT'), 'ChatGPT section visible');
  assert.ok(bodyText.includes('Google Antigravity'), 'Antigravity section visible');
  assert.ok(bodyText.includes('Google Gemini'), 'Gemini section visible');
  assert.ok(bodyText.includes('Claude'), 'Claude section visible');
  assert.ok(bodyText.includes('Unavailable'), 'Deferred providers marked Unavailable');

  await page.screenshot({ path: path.join(SCREENSHOT_DIR, '11-ai-provider-settings.png') });
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, '12-account-connection-states.png') });

  // Verify real provider statuses via API
  const provResp = await page.evaluate(async () => {
    return window.nexus.apiRequest('GET', '/api/providers', undefined, { includeUsage: 'true' });
  });
  const chatgpt = provResp.providers.find((p) => p.id === 'chatgpt');
  const antigravity = provResp.providers.find((p) => p.id === 'antigravity');
  const gemini = provResp.providers.find((p) => p.id === 'gemini');
  const claude = provResp.providers.find((p) => p.id === 'claude');

  assert.equal(chatgpt?.connectionStatus, 'connected', 'ChatGPT live SIWC session must be connected');
  assert.ok(antigravity?.exePath, 'Antigravity CLI path must be detected');
  assert.equal(gemini?.connectionStatus, 'unavailable');
  assert.equal(claude?.connectionStatus, 'unavailable');

  // 3. Navigate to Discussion
  await page.getByRole('button', { name: 'Discussion' }).click();
  await page.waitForSelector('[data-testid="new-conversation-btn"]', { timeout: 8_000 });
  await page.waitForTimeout(1200);

  // Verify discovered models
  const modelOptions = await page.locator('[data-testid="model-select"] option').allInnerTexts();
  assert.ok(modelOptions.length > 0 && !modelOptions[0].includes('No models'), `Discovered models: ${modelOptions.join(', ')}`);

  // Create new conversation
  await page.locator('[data-testid="new-conversation-btn"]').click();
  await page.waitForTimeout(500);

  // Select calculator.js in Workspace Context Panel
  await page.locator('[data-testid="ctx-file-calculator.js"] input[type="checkbox"]').check();
  await page.waitForTimeout(300);

  await page.screenshot({ path: path.join(SCREENSHOT_DIR, '09-model-supervisor-selection.png') });
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, '10-workspace-context-panel.png') });

  // Send a bounded real prompt analyzing calculator.js
  const promptText = 'In 2 short sentences, explain what calculator.js does and whether add(a, b) handles non-numbers.';
  await page.locator('[data-testid="chat-input"]').fill(promptText);
  await page.locator('[data-testid="chat-send-btn"]').click();

  // Wait for streaming completion (Send button returns when streaming finishes)
  await page.waitForSelector('[data-testid="chat-message-assistant"]', { timeout: 15_000 });
  await page.waitForSelector('[data-testid="chat-send-btn"]', { timeout: 45_000 });
  await page.waitForTimeout(500);

  const assistantText = await page.locator('[data-testid="chat-message-assistant"]').last().innerText();
  assert.ok(assistantText.length > 20, 'Live ChatGPT response must not be empty');
  assert.ok(!assistantText.includes('Bearer '), 'No bearer token in UI');
  savedAssistantSnippet = assistantText.slice(0, 40);
  savedConvTitle = await page.locator('aside button').first().innerText();

  await page.screenshot({ path: path.join(SCREENSHOT_DIR, '08-ai-discussion.png') });

  await app1.close();
  app1 = null;

  // 4. Relaunch Electron and verify conversation recovery
  const relaunched = await launchIde();
  const app2 = relaunched.app;
  const page2 = relaunched.page;

  try {
    await page2.getByRole('button', { name: 'Discussion' }).click();
    await page2.waitForSelector('[data-testid="new-conversation-btn"]', { timeout: 8_000 });
    await page2.waitForTimeout(800);

    // Click the first conversation in sidebar and verify persisted messages
    await page2.locator('aside button').filter({ hasText: 'Discussion' }).first().click();
    await page2.waitForSelector('[data-testid="chat-message-assistant"]', { timeout: 8_000 });
    const recoveredAssistant = await page2.locator('[data-testid="chat-message-assistant"]').last().innerText();
    assert.ok(recoveredAssistant.includes(savedAssistantSnippet.slice(0, 20)), 'Persisted assistant message must recover after relaunch');

    console.log(
      JSON.stringify({
        status: 'PHASE5_LIVE_E2E_OK',
        chatgptStatus: chatgpt.connectionStatus,
        discoveredModelsCount: modelOptions.length,
        firstModel: modelOptions[0],
        antigravityExe: antigravity.exePath,
        antigravityVersion: antigravity.version,
        antigravityStatus: antigravity.connectionStatus,
        geminiStatus: gemini.connectionStatus,
        claudeStatus: claude.connectionStatus,
        liveResponseLength: assistantText.length,
        recoveredAfterRelaunch: true,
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
