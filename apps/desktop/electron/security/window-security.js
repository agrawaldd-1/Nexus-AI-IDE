import { URL } from 'node:url';

/**
 * Return mandatory hardened Electron BrowserWindow webPreferences.
 * @param {string} preloadPath
 */
export function getSecureWebPreferences(preloadPath) {
  return {
    preload: preloadPath,
    nodeIntegration: false,
    contextIsolation: true,
    sandbox: true,
    webSecurity: true,
    allowRunningInsecureContent: false,
    spellcheck: false,
  };
}

/**
 * Build strict Content Security Policy separating dev and prod origins.
 * @param {boolean} isDev
 * @param {string} [devOrigin]
 */
export function getContentSecurityPolicy(isDev, devOrigin = 'http://127.0.0.1:5173') {
  if (isDev) {
    const wsOrigin = devOrigin.replace(/^http/, 'ws');
    return [
      "default-src 'self'",
      `script-src 'self' 'unsafe-inline' ${devOrigin}`,
      `style-src 'self' 'unsafe-inline' ${devOrigin}`,
      "img-src 'self' data: blob:",
      "font-src 'self' data:",
      `connect-src 'self' ${devOrigin} ${wsOrigin}`,
      "worker-src 'self' blob:",
      "frame-src http://127.0.0.1:* http://localhost:*",
      "object-src 'none'",
      "base-uri 'self'",
      "frame-ancestors 'none'",
    ].join('; ');
  }

  return [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "connect-src 'self'",
    "worker-src 'self' blob:",
    "frame-src http://127.0.0.1:* http://localhost:*",
    "object-src 'none'",
    "base-uri 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
}

/**
 * Validate that an IPC sender frame belongs to our trusted renderer origin.
 * @param {import('electron').IpcMainInvokeEvent} event
 * @param {object} opts
 * @param {boolean} opts.isDev
 * @param {string} [opts.devOrigin]
 */
export function assertTrustedIpcSender(event, { isDev, devOrigin = 'http://127.0.0.1:5173' }) {
  const frameUrl = event?.senderFrame?.url;
  if (!frameUrl) {
    throw new Error('IPC rejected: missing senderFrame URL.');
  }
  const parsed = new URL(frameUrl);
  if (isDev) {
    if (parsed.origin !== devOrigin) {
      throw new Error(`IPC rejected: untrusted dev origin ${parsed.origin}`);
    }
    return true;
  }
  if (parsed.protocol !== 'file:') {
    throw new Error(`IPC rejected: untrusted prod protocol ${parsed.protocol}`);
  }
  return true;
}

/**
 * Restrict navigation and new-window creation inside BrowserWindow.
 * @param {import('electron').WebContents} webContents
 * @param {object} opts
 * @param {boolean} opts.isDev
 * @param {string} [opts.devOrigin]
 */
export function attachNavigationGuards(webContents, { isDev, devOrigin = 'http://127.0.0.1:5173' }) {
  webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  webContents.on('will-navigate', (event, targetUrl) => {
    try {
      const parsed = new URL(targetUrl);
      if (isDev && parsed.origin === devOrigin) return;
      if (!isDev && parsed.protocol === 'file:') return;
    } catch {
      // Fall through to deny.
    }
    event.preventDefault();
  });
}
