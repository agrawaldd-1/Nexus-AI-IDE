import crypto from 'node:crypto';
import http from 'node:http';
import { createApp } from './app.js';

/**
 * Start the Express backend bound strictly to loopback 127.0.0.1.
 * @param {object} [opts]
 * @param {number} [opts.port]
 * @param {string} [opts.authToken]
 * @param {string[]} [opts.allowedOrigins]
 * @param {object} [opts.providerDeps]
 * @param {string} [opts.appVersion]
 */
export async function startServer(opts = {}) {
  const authToken = opts.authToken ?? crypto.randomBytes(32).toString('hex');
  const port = opts.port ?? 0;

  const { app, eventHub, services } = createApp({
    authToken,
    allowedOrigins: opts.allowedOrigins ?? [],
    providerDeps: opts.providerDeps,
    stateStore: opts.stateStore,
    workspaceService: opts.workspaceService,
    conversationStore: opts.conversationStore,
    appVersion: opts.appVersion,
  });

  const server = http.createServer(app);
  server.requestTimeout = 30_000;
  server.headersTimeout = 15_000;
  server.maxConnections = 100;

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });

  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  async function stop() {
    await services.chatService?.cancelAll?.();
    eventHub.closeAll();
    await new Promise((resolve) => {
      server.close(() => resolve());
    });
  }

  return {
    server,
    port: addr.port,
    host: '127.0.0.1',
    baseUrl,
    authToken,
    eventHub,
    services,
    stop,
  };
}
