import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import {
  buildAuthorizationUrl,
  exchangeAuthorizationCode,
  generatePkcePair,
  refreshTokensSerialized,
  revokeSession,
  SIWC_REQUESTED_SCOPES,
  startLoopbackCallbackServer,
  verifyIdTokenAndScopes,
} from '../../packages/providers/chatgpt/siwc-auth.js';
import {
  listModels,
  mapSiwcError,
  streamResponses,
  validateResponsesRequestBody,
} from '../../packages/providers/chatgpt/responses-client.js';
import {
  getTokenFilePath,
  loadEncryptedJson,
  saveEncryptedJson,
} from '../../packages/providers/chatgpt/dpapi-store.js';
import {
  AuthError,
  EligibilityError,
  QuotaExceededError,
  ScopeNotAuthorizedError,
  TransientNetworkError,
  UnsupportedCapabilityError,
} from '../../packages/shared/errors.js';

function makeSseResponse(blocks, headers = {}) {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      for (const b of blocks) controller.enqueue(encoder.encode(b));
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream', ...headers },
  });
}

describe('SIWC OAuth/OIDC Auth', () => {
  it('generates valid S256 PKCE verifier/challenge pairs', () => {
    const a = generatePkcePair();
    const b = generatePkcePair();
    expect(a.method).toBe('S256');
    expect(a.codeVerifier).not.toBe(b.codeVerifier);
    expect(a.codeChallenge).toMatch(/^[A-Za-z0-9_-]+$/);
  });

  it('builds dynamic registration URL with agent_name_hint and returning URL without it', () => {
    const freshUrl = new URL(
      buildAuthorizationUrl({
        authorizationEndpoint: 'https://auth.openai.com/api/accounts/authorize',
        extAgentHostId: 'urn:uuid:00000000-0000-4000-8000-000000000001',
        redirectUri: 'http://127.0.0.1:4567/auth/callback',
        state: 's1',
        nonce: 'n1',
        codeChallenge: 'c1',
      }),
    );
    expect(freshUrl.searchParams.get('client_id')).toBe('dynamic_agent_client');
    expect(freshUrl.searchParams.get('agent_name_hint')).toBe('Nexus AI IDE');
    expect(freshUrl.searchParams.get('scope')).toBe(SIWC_REQUESTED_SCOPES);
    expect(freshUrl.searchParams.get('resource')).toBe('https://api.openai.com/v1');

    const returningUrl = new URL(
      buildAuthorizationUrl({
        authorizationEndpoint: 'https://auth.openai.com/api/accounts/authorize',
        issuedClientId: 'oaiapp_test123',
        extAgentHostId: 'urn:uuid:00000000-0000-4000-8000-000000000001',
        redirectUri: 'http://127.0.0.1:4567/auth/callback',
        state: 's2',
        nonce: 'n2',
        codeChallenge: 'c2',
        idTokenHint: 'hint-jwt',
      }),
    );
    expect(returningUrl.searchParams.get('client_id')).toBe('oaiapp_test123');
    expect(returningUrl.searchParams.has('agent_name_hint')).toBe(false);
    expect(returningUrl.searchParams.get('id_token_hint')).toBe('hint-jwt');
  });

  it('rejects localhost or non-/auth/callback redirect URIs', () => {
    expect(() =>
      buildAuthorizationUrl({
        authorizationEndpoint: 'https://auth.openai.com/api/accounts/authorize',
        extAgentHostId: 'urn:uuid:00000000-0000-4000-8000-000000000001',
        redirectUri: 'http://localhost:4567/auth/callback',
        state: 's',
        nonce: 'n',
        codeChallenge: 'c',
      }),
    ).toThrow(AuthError);
  });

  it('rejects state mismatch and access_denied on loopback callback', async () => {
    const srv1 = await startLoopbackCallbackServer({ expectedState: 'expected-1', timeoutMs: 5000 });
    const p1 = srv1.waitForCallback().catch((e) => e);
    await fetch(`${srv1.redirectUri}?code=abc&state=wrong-state`);
    const err1 = await p1;
    expect(err1).toBeInstanceOf(AuthError);
    expect(err1.code).toBe('invalid_state');

    const srv2 = await startLoopbackCallbackServer({ expectedState: 'expected-2', timeoutMs: 5000 });
    const p2 = srv2.waitForCallback().catch((e) => e);
    await fetch(`${srv2.redirectUri}?error=access_denied&state=expected-2`);
    const err2 = await p2;
    expect(err2).toBeInstanceOf(AuthError);
    expect(err2.code).toBe('access_denied');
  });

  it('accepts valid RS256 ID token + chatgpt.tokens.use.direct and rejects missing scope', async () => {
    const { privateKey, publicKey } = await generateKeyPair('RS256');
    const pubJwk = await exportJWK(publicKey);
    const keyResolver = async () => pubJwk;

    const idToken = await new SignJWT({ nonce: 'nonce-123' })
      .setProtectedHeader({ alg: 'RS256' })
      .setIssuer('https://auth.openai.com')
      .setAudience('oaiapp_client1')
      .setSubject('sub-user-1')
      .setIssuedAt()
      .setExpirationTime('1h')
      .sign(privateKey);

    const ok = await verifyIdTokenAndScopes(
      {
        id_token: idToken,
        access_token: 'access-placeholder',
        scope: SIWC_REQUESTED_SCOPES,
      },
      {
        keyResolver,
        issuer: 'https://auth.openai.com',
        issuedClientId: 'oaiapp_client1',
        expectedNonce: 'nonce-123',
      },
    );
    expect(ok.subject).toBe('sub-user-1');
    expect(ok.hasPlanUsageScope).toBe(true);

    await expect(
      verifyIdTokenAndScopes(
        {
          id_token: idToken,
          access_token: 'access-placeholder',
          scope: 'openid profile email',
        },
        {
          keyResolver,
          issuer: 'https://auth.openai.com',
          issuedClientId: 'oaiapp_client1',
          expectedNonce: 'nonce-123',
        },
      ),
    ).rejects.toThrow(ScopeNotAuthorizedError);
  });

  it('rejects exchanging code with dynamic_agent_client', async () => {
    await expect(
      exchangeAuthorizationCode({
        tokenEndpoint: 'https://auth.openai.com/api/accounts/oauth/token',
        issuedClientId: 'dynamic_agent_client',
        code: 'c',
        codeVerifier: 'v',
        redirectUri: 'http://127.0.0.1:4567/auth/callback',
      }),
    ).rejects.toThrow(AuthError);
  });

  it('serializes concurrent refresh calls and clears tokens on invalid_grant', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-siwc-test-'));
    try {
      const clientId = 'oaiapp_refresh_1';
      const tokenPath = getTokenFilePath(tmpDir, clientId);
      await saveEncryptedJson(tokenPath, {
        client_id: clientId,
        access_token: 'old-access',
        refresh_token: 'old-refresh',
        expires_in: 3600,
        scopes: ['openid', 'chatgpt.tokens.use.direct'],
        saved_at: '2020-01-01T00:00:00.000Z',
      });

      const fetchSpy = vi.fn(async () => {
        await new Promise((r) => setTimeout(r, 30));
        return new Response(
          JSON.stringify({
            access_token: 'new-access',
            refresh_token: 'new-refresh',
            expires_in: 3600,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      });

      const [r1, r2] = await Promise.all([
        refreshTokensSerialized({
          storeDir: tmpDir,
          clientId,
          tokenEndpoint: 'https://auth.openai.com/api/accounts/oauth/token',
          fetchImpl: fetchSpy,
        }),
        refreshTokensSerialized({
          storeDir: tmpDir,
          clientId,
          tokenEndpoint: 'https://auth.openai.com/api/accounts/oauth/token',
          fetchImpl: fetchSpy,
        }),
      ]);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(r1.access_token).toBe('new-access');
      expect(r2.access_token).toBe('new-access');

      const badFetch = vi.fn(
        async () =>
          new Response(JSON.stringify({ error: 'invalid_grant' }), {
            status: 400,
            headers: { 'Content-Type': 'application/json' },
          }),
      );
      await expect(
        refreshTokensSerialized({
          storeDir: tmpDir,
          clientId,
          tokenEndpoint: 'https://auth.openai.com/api/accounts/oauth/token',
          fetchImpl: badFetch,
        }),
      ).rejects.toThrow(AuthError);
      expect(await loadEncryptedJson(tokenPath)).toBeNull();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('revokes session and clears local tokens even if remote returns 503', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-revoke-test-'));
    try {
      const clientId = 'oaiapp_revoke_1';
      const tokenPath = getTokenFilePath(tmpDir, clientId);
      await saveEncryptedJson(tokenPath, { refresh_token: 'rt-123' });

      const failFetch = vi.fn(async () => new Response('', { status: 503 }));
      const res = await revokeSession({
        storeDir: tmpDir,
        clientId,
        revocationEndpoint: 'https://auth.openai.com/api/accounts/oauth/revoke',
        fetchImpl: failFetch,
        maxRetries: 1,
        backoffMs: 10,
      });
      expect(res.revokedRemotely).toBe(false);
      expect(res.clearedLocally).toBe(true);
      expect(res.warning).toContain('ChatGPT Settings');
      expect(fs.existsSync(tokenPath)).toBe(false);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('SIWC Models & Responses Client', () => {
  it('filters /v1/models to visibility === list', async () => {
    const fetchImpl = async () =>
      new Response(
        JSON.stringify({
          models: [
            { slug: 'model-a', display_name: 'Model A', visibility: 'list' },
            { slug: 'model-hidden', display_name: 'Hidden', visibility: 'hide' },
            { slug: 'model-b', display_name: 'Model B', visibility: 'list' },
          ],
        }),
        { status: 200 },
      );
    const models = await listModels('tok', { fetchImpl });
    expect(models).toEqual([
      { slug: 'model-a', displayName: 'Model A' },
      { slug: 'model-b', displayName: 'Model B' },
    ]);
  });

  it('rejects system role and unsupported preview fields', () => {
    expect(() =>
      validateResponsesRequestBody({
        model: 'm1',
        store: false,
        stream: true,
        input: [{ role: 'system', content: 'nope' }],
      }),
    ).toThrow(UnsupportedCapabilityError);

    expect(() =>
      validateResponsesRequestBody({
        model: 'm1',
        store: false,
        stream: true,
        temperature: 0.2,
        input: [{ role: 'user', content: 'hi' }],
      }),
    ).toThrow(UnsupportedCapabilityError);
  });

  it('streams output deltas and succeeds only on response.completed', async () => {
    const deltas = [];
    const fetchImpl = async () =>
      makeSseResponse(
        [
          'data: {"type":"response.output_text.delta","delta":"Hello, "}\n\n',
          'data: {"type":"response.output_text.delta","delta":"Nexus!"}\n\n',
          'data: {"type":"response.completed","response":{"id":"resp_1","usage":{"input_tokens":10,"output_tokens":5,"total_tokens":15}}}\n\n',
        ],
        { 'x-request-id': 'req_123' },
      );

    const res = await streamResponses({
      accessToken: 'tok',
      model: 'm1',
      input: [{ role: 'user', content: 'hi' }],
      fetchImpl,
      onEvent: (e) => {
        if (e.type === 'message_delta') deltas.push(e.payload.delta);
      },
    });
    expect(res.completed).toBe(true);
    expect(res.text).toBe('Hello, Nexus!');
    expect(deltas).toEqual(['Hello, ', 'Nexus!']);
    expect(res.requestId).toBe('req_123');

    const missingTerminalFetch = async () =>
      makeSseResponse(['data: {"type":"response.output_text.delta","delta":"partial"}\n\n']);
    await expect(
      streamResponses({
        accessToken: 'tok',
        model: 'm1',
        input: [{ role: 'user', content: 'hi' }],
        fetchImpl: missingTerminalFetch,
      }),
    ).rejects.toThrow(/response\.completed/i);
  });

  it('maps mid-stream quota limit and eligibility errors accurately', async () => {
    const quotaFetch = async () =>
      makeSseResponse([
        'data: {"type":"response.failed","response":{"error":{"code":"subscription_sharing_usage_limit_exceeded","message":"limit reached"}}}\n\n',
      ]);
    await expect(
      streamResponses({
        accessToken: 'tok',
        model: 'm1',
        input: [{ role: 'user', content: 'hi' }],
        fetchImpl: quotaFetch,
      }),
    ).rejects.toThrow(QuotaExceededError);

    expect(
      mapSiwcError({
        httpStatus: 403,
        errorCode: 'subscription_sharing_user_not_eligible',
        message: 'ineligible',
      }),
    ).toBeInstanceOf(EligibilityError);

    expect(
      mapSiwcError({ httpStatus: 503, message: '{"detail":"unavailable"}' }),
    ).toBeInstanceOf(TransientNetworkError);
  });
});
