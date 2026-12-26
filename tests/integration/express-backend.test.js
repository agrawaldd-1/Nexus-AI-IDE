import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startServer } from '../../packages/server/server.js';
import { createMockAntigravityAdapter, createMockChatGPTAdapter } from '../../packages/providers/mock/index.js';

describe('Express loopback backend security & API', () => {
  let srv;

  beforeAll(async () => {
    srv = await startServer({
      allowedOrigins: ['http://127.0.0.1:5173'],
      providerDeps: {
        chatgpt: createMockChatGPTAdapter(),
        antigravity: createMockAntigravityAdapter(),
      },
    });
  });

  afterAll(async () => {
    await srv?.stop();
  });

  it('binds strictly to 127.0.0.1 and serves /api/health', async () => {
    expect(srv.host).toBe('127.0.0.1');
    const res = await fetch(`${srv.baseUrl}/api/health`);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.loopbackOnly).toBe(true);
  });

  it('rejects unauthenticated requests, query tokens, and invalid origins/hosts', async () => {
    const noAuth = await fetch(`${srv.baseUrl}/api/settings`);
    expect(noAuth.status).toBe(401);

    const queryAuth = await fetch(`${srv.baseUrl}/api/settings?token=${srv.authToken}`);
    expect(queryAuth.status).toBe(401);

    const badOrigin = await fetch(`${srv.baseUrl}/api/settings`, {
      headers: {
        'x-nexus-auth': srv.authToken,
        Origin: 'https://evil.example.com',
      },
    });
    expect(badOrigin.status).toBe(403);

    const goodOrigin = await fetch(`${srv.baseUrl}/api/settings`, {
      headers: {
        'x-nexus-auth': srv.authToken,
        Origin: 'http://127.0.0.1:5173',
      },
    });
    expect(goodOrigin.status).toBe(200);

    // Invalid Host header (DNS rebinding protection)
    const badHostStatus = await new Promise((resolve, reject) => {
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port: srv.port,
          path: '/api/health',
          method: 'GET',
          headers: { Host: 'attacker.com' },
        },
        (res) => resolve(res.statusCode),
      );
      req.on('error', reject);
      req.end();
    });
    expect(badHostStatus).toBe(403);
  });

  it('validates settings payloads and rejects unvalidated Supervisors', async () => {
    const badPatch = await fetch(`${srv.baseUrl}/api/settings`, {
      method: 'PATCH',
      headers: {
        'x-nexus-auth': srv.authToken,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ unknownKey: 123 }),
    });
    expect(badPatch.status).toBe(400);

    const unavailableSup = await fetch(`${srv.baseUrl}/api/settings`, {
      method: 'PATCH',
      headers: {
        'x-nexus-auth': srv.authToken,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ defaultSupervisor: 'gemini' }),
    });
    expect(unavailableSup.status).toBe(400);

    const okPatch = await fetch(`${srv.baseUrl}/api/settings`, {
      method: 'PATCH',
      headers: {
        'x-nexus-auth': srv.authToken,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ fontSize: 14 }),
    });
    expect(okPatch.status).toBe(200);
    const body = await okPatch.json();
    expect(body.settings.fontSize).toBe(14);
  });

  it('streams authenticated SSE events and cleans up on disconnect', async () => {
    const ac = new AbortController();
    const res = await fetch(`${srv.baseUrl}/api/events`, {
      headers: { 'x-nexus-auth': srv.authToken, Accept: 'text/event-stream' },
      signal: ac.signal,
    });
    expect(res.status).toBe(200);

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    const first = await reader.read();
    const text = decoder.decode(first.value);
    expect(text).toContain('APP_READY');

    // Trigger mock run and verify MOCK_RUN_STARTED arrives over SSE
    const triggerRes = await fetch(`${srv.baseUrl}/api/runs/mock`, {
      method: 'POST',
      headers: { 'x-nexus-auth': srv.authToken },
    });
    expect(triggerRes.status).toBe(201);

    const second = await reader.read();
    const text2 = decoder.decode(second.value);
    expect(text2).toContain('MOCK_RUN_STARTED');

    ac.abort();
    await new Promise((r) => setTimeout(r, 100));
    expect(srv.eventHub.clients.size).toBe(0);
  });
});
