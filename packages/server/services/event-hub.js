import crypto from 'node:crypto';
import { redactObject } from '../../shared/security/redaction.js';
import { SseEventEnvelopeSchema } from '../schemas/api-schemas.js';

/**
 * Authenticated SSE event hub with heartbeat, max subscriber limit,
 * automatic disconnect cleanup, and graceful shutdown.
 */
export class SseEventHub {
  /**
   * @param {object} [opts]
   * @param {number} [opts.maxSubscribers]
   * @param {number} [opts.heartbeatMs]
   */
  constructor(opts = {}) {
    this.maxSubscribers = opts.maxSubscribers ?? 20;
    this.heartbeatMs = opts.heartbeatMs ?? 25_000;
    /** @type {Set<import('express').Response>} */
    this.clients = new Set();
    /** @type {Array<object>} */
    this.history = [];
    this.heartbeatTimer = setInterval(() => this._sendHeartbeat(), this.heartbeatMs);
    this.heartbeatTimer.unref?.();
  }

  _sendHeartbeat() {
    for (const res of this.clients) {
      try {
        res.write(': heartbeat\n\n');
      } catch {
        this.clients.delete(res);
      }
    }
  }

  /**
   * Register a validated SSE response stream.
   * @param {import('express').Request} req
   * @param {import('express').Response} res
   */
  subscribe(req, res) {
    if (this.clients.size >= this.maxSubscribers) {
      res.status(429).json({
        error: { code: 'too_many_sse_connections', message: 'Maximum SSE subscriber limit reached.' },
      });
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    this.clients.add(res);

    const readyEvt = this.publish('APP_READY', {
      connectedClients: this.clients.size,
      mode: 'PHASE_3_FOUNDATION',
    });
    res.write(`id: ${readyEvt.eventId}\nevent: ${readyEvt.type}\ndata: ${JSON.stringify(readyEvt)}\n\n`);

    const cleanup = () => {
      this.clients.delete(res);
    };
    req.on('close', cleanup);
    res.on('close', cleanup);
  }

  /**
   * Publish a normalized, redacted event to all active SSE subscribers.
   * @param {string} type
   * @param {Record<string, unknown>} [payload]
   */
  publish(type, payload = {}) {
    const evt = SseEventEnvelopeSchema.parse({
      eventId: crypto.randomUUID(),
      timestamp: new Date().toISOString(),
      type,
      schemaVersion: 1,
      payload: redactObject(payload),
    });

    this.history.push(evt);
    if (this.history.length > 100) {
      this.history.shift();
    }

    const frame = `id: ${evt.eventId}\nevent: ${evt.type}\ndata: ${JSON.stringify(evt)}\n\n`;
    for (const res of this.clients) {
      try {
        res.write(frame);
      } catch {
        this.clients.delete(res);
      }
    }
    return evt;
  }

  closeAll() {
    clearInterval(this.heartbeatTimer);
    for (const res of this.clients) {
      try {
        res.end();
      } catch {
        // Ignore already closed streams.
      }
    }
    this.clients.clear();
  }
}
