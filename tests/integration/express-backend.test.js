import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startServer } from '../../packages/server/server.js';
import { createMockAntigravityAdapter, createMockChatGPTAdapter } from '../../packages/providers/mock/index.js';

describe('Express loopback backend security & API', () => {
  let srv;

  beforeAll(async () => {
    srv = await startServer({
      allowedOrigins: ['http://127.0.0.1:5173'],
      dbPath: ':memory:',
      skipLegacyMigration: true,
      providerDeps: {
        chatgpt: createMockChatGPTAdapter(),
        antigravity: createMockAntigravityAdapter(),
      },
    });
  });

  afterAll(async () => {
    await srv?.stop();
    srv?.services?.db?.close?.();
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

  it('serves Phase 5 provider status, unavailable provider errors, and conversation CRUD routes', async () => {
    const provRes = await fetch(`${srv.baseUrl}/api/providers`, {
      headers: { 'x-nexus-auth': srv.authToken },
    });
    expect(provRes.status).toBe(200);
    const provJson = await provRes.json();
    expect(provJson.providers.map((p) => p.id)).toEqual(
      expect.arrayContaining(['chatgpt', 'antigravity', 'gemini', 'claude']),
    );

    const badModels = await fetch(`${srv.baseUrl}/api/providers/gemini/models`, {
      headers: { 'x-nexus-auth': srv.authToken },
    });
    expect(badModels.status).toBe(400);

    const createConv = await fetch(`${srv.baseUrl}/api/conversations`, {
      method: 'POST',
      headers: { 'x-nexus-auth': srv.authToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'API Integration Chat', providerId: 'chatgpt' }),
    });
    expect(createConv.status).toBe(201);
    const { conversation } = await createConv.json();
    expect(conversation.id).toBeTruthy();

    const listRes = await fetch(`${srv.baseUrl}/api/conversations`, {
      headers: { 'x-nexus-auth': srv.authToken },
    });
    expect(listRes.status).toBe(200);
    const listJson = await listRes.json();
    expect(listJson.conversations.some((c) => c.id === conversation.id)).toBe(true);

    const patchRes = await fetch(`${srv.baseUrl}/api/conversations/${conversation.id}`, {
      method: 'PATCH',
      headers: { 'x-nexus-auth': srv.authToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Renamed API Chat' }),
    });
    expect(patchRes.status).toBe(200);
    expect((await patchRes.json()).conversation.title).toBe('Renamed API Chat');

    const delRes = await fetch(`${srv.baseUrl}/api/conversations/${conversation.id}`, {
      method: 'DELETE',
      headers: { 'x-nexus-auth': srv.authToken },
    });
    expect(delRes.status).toBe(200);
  });

  it('enforces Phase 6 approval security: rejects unprivileged approval resolution and missing approvals', async () => {
    // Express must NOT expose an approval resolution endpoint (only privileged Electron IPC can resolve)
    const resolveAttempt = await fetch(`${srv.baseUrl}/api/approvals/fake-id/resolve`, {
      method: 'POST',
      headers: { 'x-nexus-auth': srv.authToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({ decision: 'approve' }),
    });
    expect(resolveAttempt.status).toBe(404);

    // Proposing a task without an active workspace fails closed (403)
    const badPropose = await fetch(`${srv.baseUrl}/api/tasks/propose`, {
      method: 'POST',
      headers: { 'x-nexus-auth': srv.authToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        workspaceId: 'unapproved-ws',
        title: 'Test proposal',
        objective: 'Should be rejected without active workspace',
      }),
    });
    expect([400, 403, 500]).toContain(badPropose.status);
  });
});
