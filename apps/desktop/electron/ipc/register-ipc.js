import http from 'node:http';
import { z } from 'zod';
import { assertTrustedIpcSender } from '../security/window-security.js';

const ApiRequestSchema = z.object({
  method: z.enum(['GET', 'POST', 'PATCH', 'DELETE']),
  path: z.string().regex(/^\/api\/[a-zA-Z0-9/_-]+$/),
  body: z.unknown().optional(),
});

const WindowControlSchema = z.object({
  action: z.enum(['minimize', 'maximize', 'unmaximize', 'toggle-maximize', 'close']),
});

/**
 * Forward authenticated requests from validated IPC to the loopback Express server.
 * Keeps the per-launch authToken strictly inside the privileged main process.
 */
async function callBackend({ baseUrl, authToken, method, reqPath, body }) {
  const res = await fetch(`${baseUrl}${reqPath}`, {
    method,
    headers: {
      'x-nexus-auth': authToken,
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { raw: text };
  }
  if (!res.ok) {
    const err = new Error(json?.error?.message ?? `Backend request failed (${res.status})`);
    err.code = json?.error?.code ?? `http_${res.status}`;
    throw err;
  }
  return json;
}

/**
 * Connect main-process SSE listener to Express `/api/events` and forward
 * sanitized events to the Electron renderer over IPC.
 */
export function startSseBridge({ baseUrl, authToken, getWindow }) {
  let destroyed = false;
  let activeReq = null;
  let reconnectTimer = null;

  const connect = () => {
    if (destroyed) return;
    const url = new URL(`${baseUrl}/api/events`);
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: url.port,
        path: url.pathname,
        method: 'GET',
        headers: { 'x-nexus-auth': authToken, Accept: 'text/event-stream' },
      },
      (res) => {
        let buffer = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          buffer += chunk;
          const blocks = buffer.split(/\r?\n\r?\n/);
          buffer = blocks.pop() ?? '';
          for (const block of blocks) {
            const dataLines = block
              .split(/\r?\n/)
              .filter((l) => l.startsWith('data:'))
              .map((l) => l.slice(5).trimStart());
            if (dataLines.length === 0) continue;
            try {
              const evt = JSON.parse(dataLines.join('\n'));
              const win = getWindow();
              if (win && !win.isDestroyed()) {
                win.webContents.send('nexus:event', evt);
              }
            } catch {
              // Ignore malformed SSE frame.
            }
          }
        });
        res.on('end', () => {
          if (!destroyed) {
            reconnectTimer = setTimeout(connect, 1500);
            reconnectTimer.unref?.();
          }
        });
      },
    );
    req.on('error', () => {
      if (!destroyed) {
        reconnectTimer = setTimeout(connect, 2000);
        reconnectTimer.unref?.();
      }
    });
    req.end();
    activeReq = req;
  };

  connect();

  return () => {
    destroyed = true;
    clearTimeout(reconnectTimer);
    try {
      activeReq?.destroy();
    } catch {
      // Ignore.
    }
  };
}

/**
 * Register all validated IPC handlers on Electron ipcMain.
 */
export function registerIpcHandlers({
  ipcMain,
  dialog,
  getWindow,
  backend,
  senderPolicy,
}) {
  const verify = (event) => assertTrustedIpcSender(event, senderPolicy);

  ipcMain.handle('nexus:app-info', async (event) => {
    verify(event);
    return callBackend({
      baseUrl: backend.baseUrl,
      authToken: backend.authToken,
      method: 'GET',
      reqPath: '/api/app/info',
    });
  });

  ipcMain.handle('nexus:backend-status', async (event) => {
    verify(event);
    return {
      connected: true,
      loopbackOnly: true,
      host: backend.host,
      port: backend.port,
    };
  });

  ipcMain.handle('nexus:api-request', async (event, rawInput) => {
    verify(event);
    const parsed = ApiRequestSchema.parse(rawInput);
    return callBackend({
      baseUrl: backend.baseUrl,
      authToken: backend.authToken,
      method: parsed.method,
      reqPath: parsed.path,
      body: parsed.body,
    });
  });

  ipcMain.handle('nexus:settings-get', async (event) => {
    verify(event);
    return callBackend({
      baseUrl: backend.baseUrl,
      authToken: backend.authToken,
      method: 'GET',
      reqPath: '/api/settings',
    });
  });

  ipcMain.handle('nexus:settings-patch', async (event, patch) => {
    verify(event);
    return callBackend({
      baseUrl: backend.baseUrl,
      authToken: backend.authToken,
      method: 'PATCH',
      reqPath: '/api/settings',
      body: patch,
    });
  });

  ipcMain.handle('nexus:dialog-open-dir', async (event) => {
    verify(event);
    const win = getWindow();
    const res = await dialog.showOpenDialog(win ?? undefined, {
      title: 'Select Approved Project Workspace',
      properties: ['openDirectory'],
    });
    if (res.canceled || res.filePaths.length === 0) {
      return { canceled: true, path: null };
    }
    return { canceled: false, path: res.filePaths[0] };
  });

  ipcMain.handle('nexus:window-control', async (event, rawInput) => {
    verify(event);
    const { action } = WindowControlSchema.parse(rawInput);
    const win = getWindow();
    if (!win || win.isDestroyed()) return { ok: false };
    switch (action) {
      case 'minimize':
        win.minimize();
        break;
      case 'maximize':
        win.maximize();
        break;
      case 'unmaximize':
        win.unmaximize();
        break;
      case 'toggle-maximize':
        if (win.isMaximized()) win.unmaximize();
        else win.maximize();
        break;
      case 'close':
        win.close();
        break;
    }
    return { ok: true, isMaximized: win.isMaximized() };
  });
}
