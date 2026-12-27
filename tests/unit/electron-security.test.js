import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  assertTrustedIpcSender,
  attachNavigationGuards,
  getContentSecurityPolicy,
  getSecureWebPreferences,
} from '../../apps/desktop/electron/security/window-security.js';

describe('Electron security configuration & IPC guards', () => {
  it('enforces hardened BrowserWindow webPreferences', () => {
    const prefs = getSecureWebPreferences('C:\\app\\preload.cjs');
    expect(prefs.nodeIntegration).toBe(false);
    expect(prefs.contextIsolation).toBe(true);
    expect(prefs.sandbox).toBe(true);
    expect(prefs.webSecurity).toBe(true);
    expect(prefs.allowRunningInsecureContent).toBe(false);
  });

  it('produces strict CSP without unsafe-eval or remote script origins', () => {
    const prodCsp = getContentSecurityPolicy(false);
    expect(prodCsp).toContain("script-src 'self'");
    expect(prodCsp).not.toContain('unsafe-eval');
    expect(prodCsp).toContain("object-src 'none'");

    const devCsp = getContentSecurityPolicy(true, 'http://127.0.0.1:5173');
    expect(devCsp).toContain('http://127.0.0.1:5173');
    expect(devCsp).not.toContain(' * ');
  });

  it('validates IPC sender frame origin', () => {
    expect(
      assertTrustedIpcSender(
        { senderFrame: { url: 'http://127.0.0.1:5173/index.html' } },
        { isDev: true, devOrigin: 'http://127.0.0.1:5173' },
      ),
    ).toBe(true);

    expect(() =>
      assertTrustedIpcSender(
        { senderFrame: { url: 'https://evil.example.com/' } },
        { isDev: true, devOrigin: 'http://127.0.0.1:5173' },
      ),
    ).toThrow(/untrusted/i);

    expect(() =>
      assertTrustedIpcSender(
        { senderFrame: { url: 'https://evil.example.com/' } },
        { isDev: false },
      ),
    ).toThrow(/untrusted/i);
  });

  it('blocks external navigation and new-window popups', () => {
    const handlers = {};
    let windowOpenHandler = null;
    const mockWebContents = {
      setWindowOpenHandler: (fn) => {
        windowOpenHandler = fn;
      },
      on: (evt, fn) => {
        handlers[evt] = fn;
      },
    };
    attachNavigationGuards(mockWebContents, { isDev: false });
    expect(windowOpenHandler({ url: 'https://example.com' })).toEqual({ action: 'deny' });

    let prevented = false;
    handlers['will-navigate'](
      {
        preventDefault: () => {
          prevented = true;
        },
      },
      'https://example.com',
    );
    expect(prevented).toBe(true);
  });

  it('preload script never exposes ipcRenderer directly', () => {
    const preloadSrc = fs.readFileSync(
      path.resolve('apps/desktop/electron/preload.cjs'),
      'utf8',
    );
    expect(preloadSrc).toContain('contextBridge.exposeInMainWorld');
    const exposedSection = preloadSrc.slice(preloadSrc.indexOf('contextBridge.exposeInMainWorld'));
    expect(exposedSection).not.toMatch(/:\s*ipcRenderer\b|\bipcRenderer\s*[,}]/);
  });
});
