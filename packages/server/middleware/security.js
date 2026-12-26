import crypto from 'node:crypto';
import { redactSensitiveText } from '../../shared/security/redaction.js';

function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Validate Host header to prevent DNS rebinding against the local loopback server.
 * @param {string[]} allowedHosts
 */
export function createHostGuard(allowedHosts = ['127.0.0.1']) {
  return (req, res, next) => {
    const rawHost = String(req.headers.host ?? '').trim().toLowerCase();
    const hostname = rawHost.split(':')[0];
    if (!allowedHosts.includes(hostname)) {
      res.status(403).json({
        error: { code: 'invalid_host', message: 'Host header is not permitted for loopback API.' },
      });
      return;
    }
    next();
  };
}

/**
 * Validate Origin header when present; never allow wildcard CORS or arbitrary origins.
 * Requests without Origin (e.g. Electron main process / Node fetch) are allowed when authenticated.
 * @param {string[]} allowedOrigins
 */
export function createOriginGuard(allowedOrigins = []) {
  const allowedSet = new Set(allowedOrigins.map((o) => o.toLowerCase()));
  return (req, res, next) => {
    const origin = req.headers.origin;
    if (origin !== undefined) {
      const norm = String(origin).trim().toLowerCase();
      if (!allowedSet.has(norm)) {
        res.status(403).json({
          error: { code: 'forbidden_origin', message: 'Cross-origin access is not allowed.' },
        });
        return;
      }
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
    }
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  };
}

/**
 * Require per-launch cryptographic authorization token via header only.
 * Tokens in URL query parameters are explicitly rejected.
 * @param {string} authToken
 */
export function createAuthMiddleware(authToken) {
  return (req, res, next) => {
    if (req.query?.token || req.query?.auth || req.query?.access_token) {
      res.status(401).json({
        error: {
          code: 'query_token_forbidden',
          message: 'Authentication tokens in query parameters are forbidden.',
        },
      });
      return;
    }

    const headerToken = req.headers['x-nexus-auth'];
    const authHeader = req.headers.authorization;
    const bearer =
      typeof authHeader === 'string' && authHeader.startsWith('Bearer ')
        ? authHeader.slice(7).trim()
        : null;
    const supplied = typeof headerToken === 'string' ? headerToken : bearer;

    if (!supplied || !safeEqual(supplied, authToken)) {
      res.status(401).json({
        error: { code: 'unauthorized', message: 'Missing or invalid local backend authorization.' },
      });
      return;
    }
    next();
  };
}

/**
 * Sanitized error handler ensuring no stack traces or secrets leak to HTTP responses.
 */
export function sanitizedErrorHandler(err, _req, res, _next) {
  const status = typeof err?.status === 'number' ? err.status : err?.type === 'entity.too.large' ? 413 : 500;
  const code = typeof err?.code === 'string' ? err.code : status === 413 ? 'payload_too_large' : 'internal_error';
  const message =
    status === 413
      ? 'Request payload exceeds maximum allowed size.'
      : redactSensitiveText(err?.message ?? 'Internal server error.');

  res.status(status).json({
    error: { code, message },
  });
}
