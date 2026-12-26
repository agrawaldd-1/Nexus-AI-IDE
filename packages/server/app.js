import express from 'express';
import {
  createAuthMiddleware,
  createHostGuard,
  createOriginGuard,
  sanitizedErrorHandler,
} from './middleware/security.js';
import { SseEventHub } from './services/event-hub.js';
import { createBackendServices } from './services/backend-services.js';

/**
 * Create the modular Express.js application without binding a port
 * so integration tests can mount or test it deterministically.
 * @param {object} opts
 * @param {string} opts.authToken
 * @param {string[]} [opts.allowedOrigins]
 * @param {string[]} [opts.allowedHosts]
 * @param {object} [opts.providerDeps]
 * @param {string} [opts.appVersion]
 */
export function createApp(opts) {
  if (!opts?.authToken || typeof opts.authToken !== 'string' || opts.authToken.length < 16) {
    throw new Error('Express backend requires a strong per-launch authToken.');
  }

  const app = express();
  const eventHub = new SseEventHub();
  const services = createBackendServices({
    eventHub,
    providerDeps: opts.providerDeps,
    stateStore: opts.stateStore,
  });

  app.disable('x-powered-by');
  app.use(createHostGuard(opts.allowedHosts ?? ['127.0.0.1']));
  app.use(createOriginGuard(opts.allowedOrigins ?? []));
  app.use(express.json({ limit: '64kb' }));

  // Unauthenticated health probe (returns minimal liveness only).
  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, service: 'nexus-backend', loopbackOnly: true });
  });

  // All remaining /api routes require per-launch cryptographic local auth.
  const requireAuth = createAuthMiddleware(opts.authToken);
  app.use('/api', requireAuth);

  app.get('/api/app/info', (_req, res) => {
    res.json({
      name: 'Nexus AI IDE',
      version: opts.appVersion ?? '0.2.0',
      phase: 'phase-3',
      capabilities: {
        mockRuns: true,
        liveWorkspaceEditor: false,
        liveChat: false,
        liveDeveloperExecution: false,
      },
    });
  });

  app.get('/api/providers/status', async (_req, res, next) => {
    try {
      res.json(await services.getProvidersStatus());
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/architecture', (_req, res) => {
    res.json(services.getArchitecture());
  });

  app.get('/api/runs', (_req, res) => {
    res.json(services.getRuns());
  });

  app.post('/api/runs/mock', (_req, res) => {
    res.status(201).json(services.triggerMockRun());
  });

  app.get('/api/settings', (_req, res) => {
    res.json({ settings: services.getSettings() });
  });

  app.patch('/api/settings', (req, res, next) => {
    try {
      const updated = services.updateSettings(req.body);
      res.json({ settings: updated });
    } catch (err) {
      if (err?.name === 'ZodError') {
        err.status = 400;
        err.code = 'invalid_settings_payload';
      }
      next(err);
    }
  });

  app.get('/api/events', (req, res) => {
    eventHub.subscribe(req, res);
  });

  app.use((_req, res) => {
    res.status(404).json({
      error: { code: 'not_found', message: 'Route not found.' },
    });
  });

  app.use(sanitizedErrorHandler);

  return { app, eventHub, services };
}
