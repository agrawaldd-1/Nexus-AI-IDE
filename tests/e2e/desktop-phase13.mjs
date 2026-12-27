import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { _electron as electron } from 'playwright';

const ROOT = process.cwd();
const APP_DATA_DIR = path.join(os.tmpdir(), `nexus-phase13-e2e-${Date.now()}`);
const SCREENSHOT_DIR = path.join(
  'C:/Users/DELL/.gemini/antigravity/brain/ba46e24b-c9fe-424b-9302-581ccda0e1f4/scratch/screenshots/phase13',
);
fs.mkdirSync(APP_DATA_DIR, { recursive: true });
fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
env.NEXUS_APP_DATA_DIR = APP_DATA_DIR;
env.NEXUS_E2E_HIDDEN = '1';
env.NEXUS_MOCK_E2E = '1';

const app = await electron.launch({
  args: [path.join(ROOT, 'apps/desktop/electron/main.js')],
  env,
});

try {
  const win = await app.firstWindow();
  await win.waitForLoadState('domcontentloaded');

  // Verify Claude & Gemini unavailable statuses in ProviderManager
  const providers = await win.evaluate(async () => {
    const res = await window.nexus.apiRequest('GET', '/api/providers');
    return res.providers;
  });
  const claude = providers.find((p) => p.id === 'claude');
  const gemini = providers.find((p) => p.id === 'gemini');
  assert.equal(claude?.connectionStatus, 'unavailable');
  assert.equal(gemini?.connectionStatus, 'unavailable');

  // Navigate to Preview & Asset Studio
  await win.getByRole('button', { name: 'Preview', exact: true }).click();
  await win.waitForSelector('[data-testid="phase13-preview-page"]', { timeout: 8_000 });
  await win.screenshot({ path: path.join(SCREENSHOT_DIR, '01-browser-preview.png') });

  await win.getByTestId('tab-asset-studio').click();
  await win.waitForSelector('[data-testid="asset-studio-panel"]', { timeout: 5_000 });
  const assetText = await win.locator('[data-testid="asset-studio-panel"]').innerText();
  assert.match(assetText, /Unavailable/i);
  await win.screenshot({ path: path.join(SCREENSHOT_DIR, '02-asset-studio.png') });

  console.log(
    JSON.stringify(
      {
        status: 'PHASE13_E2E_OK',
        claudeStatus: claude.connectionStatus,
        geminiStatus: gemini.connectionStatus,
        assetGenerationUnavailable: true,
      },
      null,
      2,
    ),
  );
} finally {
  await app.close();
  fs.rmSync(APP_DATA_DIR, { recursive: true, force: true });
}
