import fs from 'node:fs';
import path from 'node:path';
import { app, BrowserWindow, dialog, ipcMain, session, shell } from 'electron';
import { startServer } from '../../../packages/server/server.js';
import { AppStateStore } from '../../../packages/core/persistence/app-state-store.js';
import { WorkspaceService } from '../../../packages/core/workspace/workspace-service.js';
import { WorkspaceFileWatcher } from '../../../packages/core/workspace/file-watcher.js';
import {
  attachNavigationGuards,
  getContentSecurityPolicy,
  getSecureWebPreferences,
} from './security/window-security.js';
import { registerIpcHandlers, startSseBridge } from './ipc/register-ipc.js';

const DEV_SERVER_URL = process.env.NEXUS_DEV_URL || 'http://127.0.0.1:5173';
const DIST_INDEX = path.resolve(import.meta.dirname, '..', 'dist', 'index.html');
const PRELOAD_PATH = path.resolve(import.meta.dirname, 'preload.cjs');
const isDev = Boolean(process.env.NEXUS_DEV_URL) || !fs.existsSync(DIST_INDEX);

let mainWindow = null;
let backend = null;
let stopSseBridge = null;
let fileWatcher = null;
let shuttingDown = false;

async function shutdownGracefully() {
  if (shuttingDown) return;
  shuttingDown = true;
  try {
    await backend?.services?.desktopTaskService?.cancelAll?.();
    await backend?.services?.terminalService?.closeAll?.();
    await backend?.services?.processManager?.stopAllForAppShutdown?.();
  } catch {
    // Ignore.
  }
  try {
    await fileWatcher?.stop();
  } catch {
    // Ignore.
  }
  try {
    stopSseBridge?.();
  } catch {
    // Ignore.
  }
  try {
    await backend?.stop();
  } catch {
    // Ignore.
  }
  try {
    backend?.services?.db?.close?.();
  } catch {
    // Ignore.
  }
}

function applyCspHeader(devMode, devOrigin) {
  const csp = getContentSecurityPolicy(devMode, devOrigin);
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    const isNexusAppUrl = details.url.startsWith('file://') || (devMode && details.url.startsWith(devOrigin));
    if (!isNexusAppUrl) {
      callback({ responseHeaders: details.responseHeaders });
      return;
    }
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': [csp],
      },
    });
  });
}

function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1380,
    height: 860,
    minWidth: 1024,
    minHeight: 680,
    backgroundColor: '#10151E',
    frame: false,
    show: false,
    title: 'Nexus AI IDE',
    webPreferences: getSecureWebPreferences(PRELOAD_PATH),
  });

  attachNavigationGuards(mainWindow.webContents, {
    isDev,
    devOrigin: new URL(DEV_SERVER_URL).origin,
  });

  mainWindow.once('ready-to-show', () => {
    if (process.env.NEXUS_E2E_HIDDEN === '1') {
      mainWindow?.showInactive();
    } else {
      mainWindow?.show();
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  if (isDev) {
    mainWindow.loadURL(DEV_SERVER_URL);
  } else {
    mainWindow.loadFile(DIST_INDEX);
  }
}

async function bootstrap() {
  const devOrigin = new URL(DEV_SERVER_URL).origin;
  applyCspHeader(isDev, devOrigin);

  const stateStore = new AppStateStore();
  const workspaceService = new WorkspaceService(stateStore);

  try {
    backend = await startServer({
      allowedOrigins: isDev ? [devOrigin] : [],
      appVersion: app.getVersion(),
      stateStore,
      workspaceService,
    });
  } catch (err) {
    const res = await dialog.showMessageBox({
      type: 'error',
      title: 'Nexus AI IDE — Backend Startup Failed',
      message: 'Could not start the local loopback Express backend.',
      detail: err?.message ?? 'Unknown error',
      buttons: ['Retry', 'Exit'],
      defaultId: 0,
      cancelId: 1,
    });
    if (res.response === 0) {
      return bootstrap();
    }
    app.quit();
    return;
  }

  fileWatcher = new WorkspaceFileWatcher({
    onBatch: (changes) => {
      backend?.eventHub?.publish('WORKSPACE_FILES_CHANGED', { changes });
    },
  });

  registerIpcHandlers({
    ipcMain,
    dialog,
    shell,
    getWindow: () => mainWindow,
    backend,
    workspaceService,
    fileWatcher,
    senderPolicy: { isDev, devOrigin },
  });

  stopSseBridge = startSseBridge({
    baseUrl: backend.baseUrl,
    authToken: backend.authToken,
    getWindow: () => mainWindow,
  });

  createMainWindow();
}

app.whenReady().then(bootstrap);

app.on('window-all-closed', async () => {
  await shutdownGracefully();
  app.quit();
});

app.on('before-quit', async () => {
  await shutdownGracefully();
});
