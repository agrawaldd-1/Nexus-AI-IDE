import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { _electron as electron } from 'playwright';

const ROOT = process.cwd();
const APP_DATA_DIR = path.join(os.tmpdir(), `nexus-preview-e2e-${Date.now()}`);
fs.mkdirSync(APP_DATA_DIR, { recursive: true });
let hitCount = 0;

// Spin up a real local HTTP server to test Sandboxed Browser Preview
const previewServer = http.createServer((_req, res) => {
  hitCount += 1;
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(`<!doctype html>
<html>
  <body>
    <h1 id="heading">Local Preview App</h1>
    <div id="hit-count">hit-${hitCount}</div>
    <div id="nexus-check"></div>
    <script>
      let parentBlocked = false;
      try {
        parentBlocked = typeof window.parent.nexus === 'undefined';
      } catch (e) {
        parentBlocked = true;
      }
      const ownBlocked = typeof window.nexus === 'undefined';
      document.getElementById('nexus-check').textContent = 'ISOLATED:' + (ownBlocked && parentBlocked);
    </script>
  </body>
</html>`);
});

await new Promise((resolve) => previewServer.listen(0, '127.0.0.1', resolve));
const { port } = previewServer.address();
const previewUrl = `http://127.0.0.1:${port}/`;

let app;
try {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  env.NEXUS_APP_DATA_DIR = APP_DATA_DIR;
  env.NEXUS_E2E_HIDDEN = '1';
  env.NEXUS_MOCK_E2E = '1';

  app = await electron.launch({
    args: [path.join(ROOT, 'apps', 'desktop', 'electron', 'main.js')],
    env,
  });

  const win = await app.firstWindow();
  win.on('console', (m) => console.error('[CONSOLE]', m.type(), m.text()));
  await win.waitForLoadState('domcontentloaded');

  // Navigate to Preview tab
  await win.getByRole('button', { name: 'Preview', exact: true }).click();
  await win.getByTestId('preview-url-input').fill(previewUrl);
  await win.getByTestId('preview-load-btn').click();

  const iframeEl = win.getByTestId('preview-iframe');
  await iframeEl.waitFor({ state: 'visible', timeout: 10000 });
  const frame = win.frameLocator('[data-testid="preview-iframe"]');
  await frame.locator('#nexus-check').waitFor({ state: 'visible', timeout: 10000 });

  const firstHit = await frame.locator('#hit-count').textContent();
  const isoText = await frame.locator('#nexus-check').textContent();
  assert.equal(firstHit, 'hit-1');
  assert.equal(isoText, 'ISOLATED:true');

  // Click Refresh and verify actual reload increments server hitCount
  await win.getByTestId('preview-refresh-btn').click();
  await frame.locator('#hit-count', { hasText: 'hit-2' }).waitFor({ state: 'visible', timeout: 10000 });

  // Verify terminal IPC cannot be abused through generic apiRequest
  const termApiBlocked = await win.evaluate(async () => {
    try {
      await window.nexus.apiRequest('POST', '/api/terminal/sessions', { shell: 'cmd' });
      return false;
    } catch {
      return true;
    }
  });
  assert.equal(termApiBlocked, true);

  console.log(
    JSON.stringify(
      {
        status: 'PREVIEW_AND_TERMINAL_AUDIT_OK',
        previewUrl,
        firstHit,
        refreshedHit: 'hit-2',
        iframeIsolatedFromNexusBridge: true,
        terminalApiBlocked: true,
      },
      null,
      2,
    ),
  );
} finally {
  console.error('FINAL_HIT_COUNT=', hitCount);
  if (app) await app.close().catch(() => {});
  previewServer.close();
}
