import crypto from 'node:crypto';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import {
  AuthError,
  ScopeNotAuthorizedError,
  TransientNetworkError,
} from '../../shared/errors.js';
import { redactSensitiveText } from '../../shared/security/redaction.js';
import {
  deleteFileIfExists,
  getOrCreateHostId,
  getTokenFilePath,
  loadEncryptedJson,
  loadRegistrations,
  saveEncryptedJson,
  saveRegistrationMetadata,
} from './dpapi-store.js';

export const OPENAI_OIDC_DISCOVERY_URL = 'https://auth.openai.com/.well-known/openid-configuration';
export const OPENAI_RESPONSES_RESOURCE = 'https://api.openai.com/v1';
export const SIWC_AGENT_NAME_HINT = 'Nexus AI IDE';
export const SIWC_PLAN_USAGE_SCOPE = 'chatgpt.tokens.use.direct';
export const SIWC_REQUESTED_SCOPES = [
  'openid',
  'profile',
  'email',
  'offline_access',
  'resource.invoke',
  SIWC_PLAN_USAGE_SCOPE,
].join(' ');

export const UNUSABLE_REFRESH_ERROR_CODES = new Set([
  'invalid_grant',
  'invalid_refresh_token',
  'token_expired',
  'refresh_token_expired',
  'refresh_token_invalidated',
  'refresh_token_reused',
]);

/** @type {Map<string, Promise<object>>} */
const refreshLocks = new Map();

/** @type {Map<string, object>} */
const discoveryCache = new Map();

/**
 * Fetch and cache OpenAI OIDC discovery document.
 * @param {string} [discoveryUrl]
 * @param {typeof fetch} [fetchImpl]
 */
export async function discoverOidc(discoveryUrl = OPENAI_OIDC_DISCOVERY_URL, fetchImpl = fetch) {
  if (discoveryCache.has(discoveryUrl)) {
    return discoveryCache.get(discoveryUrl);
  }
  const res = await fetchImpl(discoveryUrl, { method: 'GET' });
  if (!res.ok) {
    throw new TransientNetworkError(`OIDC discovery failed with HTTP ${res.status}`, {
      provider: 'chatgpt',
      httpStatus: res.status,
      code: 'oidc_discovery_failed',
    });
  }
  const doc = await res.json();
  for (const key of [
    'issuer',
    'authorization_endpoint',
    'token_endpoint',
    'revocation_endpoint',
    'jwks_uri',
  ]) {
    if (typeof doc[key] !== 'string' || !doc[key].startsWith('https://')) {
      throw new AuthError(`OIDC discovery missing valid HTTPS field "${key}".`, {
        provider: 'chatgpt',
        code: 'oidc_discovery_invalid',
      });
    }
  }
  discoveryCache.set(discoveryUrl, doc);
  return doc;
}

export function clearDiscoveryCache() {
  discoveryCache.clear();
}

/**
 * Generate a PKCE S256 verifier + challenge pair.
 * @returns {{ codeVerifier: string, codeChallenge: string, method: 'S256' }}
 */
export function generatePkcePair() {
  const codeVerifier = crypto.randomBytes(32).toString('base64url');
  const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');
  return { codeVerifier, codeChallenge, method: 'S256' };
}

/**
 * Generate fresh random OAuth state and OIDC nonce values.
 */
export function generateStateAndNonce() {
  return {
    state: crypto.randomBytes(24).toString('base64url'),
    nonce: crypto.randomBytes(24).toString('base64url'),
  };
}

/**
 * Validate redirect URI obeys SIWC loopback rules: HTTP, 127.0.0.1 only (never localhost).
 * @param {string} redirectUri
 */
export function assertLoopbackRedirectUri(redirectUri) {
  const parsed = new URL(redirectUri);
  if (parsed.protocol !== 'http:' || parsed.hostname !== '127.0.0.1') {
    throw new AuthError(
      'SIWC redirect_uri must use http://127.0.0.1:<port>/auth/callback (never localhost).',
      { provider: 'chatgpt', code: 'invalid_redirect_uri' },
    );
  }
  if (parsed.pathname !== '/auth/callback') {
    throw new AuthError('SIWC redirect_uri path must be /auth/callback.', {
      provider: 'chatgpt',
      code: 'invalid_redirect_uri',
    });
  }
}

/**
 * Build OpenAI Sign in with ChatGPT authorization URL.
 * New registrations send client_id=dynamic_agent_client + agent_name_hint.
 * Returning sign-ins send issued client_id and omit agent_name_hint.
 * @param {object} params
 */
export function buildAuthorizationUrl(params) {
  const {
    authorizationEndpoint,
    issuedClientId,
    extAgentHostId,
    redirectUri,
    state,
    nonce,
    codeChallenge,
    idTokenHint,
    agentNameHint = SIWC_AGENT_NAME_HINT,
    scope = SIWC_REQUESTED_SCOPES,
    resource = OPENAI_RESPONSES_RESOURCE,
    prompt,
  } = params;

  assertLoopbackRedirectUri(redirectUri);
  if (!extAgentHostId) {
    throw new AuthError('ext_agent_host_id is required for SIWC authorization.', {
      provider: 'chatgpt',
      code: 'missing_host_id',
    });
  }

  const url = new URL(authorizationEndpoint);
  const isReturning = Boolean(issuedClientId && issuedClientId !== 'dynamic_agent_client');

  url.searchParams.set('client_id', isReturning ? issuedClientId : 'dynamic_agent_client');
  if (!isReturning) {
    url.searchParams.set('agent_name_hint', agentNameHint);
  }
  url.searchParams.set('ext_agent_host_id', extAgentHostId);
  if (isReturning && idTokenHint) {
    url.searchParams.set('id_token_hint', idTokenHint);
  }
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('redirect_uri', redirectUri);
  url.searchParams.set('scope', scope);
  url.searchParams.set('resource', resource);
  url.searchParams.set('state', state);
  url.searchParams.set('nonce', nonce);
  url.searchParams.set('code_challenge_method', 'S256');
  url.searchParams.set('code_challenge', codeChallenge);
  if (prompt) {
    url.searchParams.set('prompt', prompt);
  }
  return url.toString();
}

/**
 * Constant-time string comparison for OAuth state validation.
 * @param {string} a
 * @param {string} b
 * @returns {boolean}
 */
export function timingSafeEqualStr(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Start a temporary HTTP loopback callback server bound exclusively to 127.0.0.1.
 * @param {object} opts
 * @param {string} opts.expectedState
 * @param {number} [opts.timeoutMs]
 * @param {number} [opts.port]
 * @returns {Promise<{ redirectUri: string, waitForCallback: () => Promise<object>, close: () => void }>}
 */
export async function startLoopbackCallbackServer({
  expectedState,
  timeoutMs = 300_000,
  port = 0,
}) {
  let resolveResult;
  let rejectResult;
  let settled = false;
  let timer;

  const resultPromise = new Promise((resolve, reject) => {
    resolveResult = resolve;
    rejectResult = reject;
  });

  const finish = (err, data) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    setImmediate(() => server.close());
    if (err) rejectResult(err);
    else resolveResult(data);
  };

  const server = http.createServer((req, res) => {
    try {
      const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (reqUrl.pathname !== '/auth/callback') {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end('Not Found');
        return;
      }

      const returnedState = reqUrl.searchParams.get('state') ?? '';
      const oauthError = reqUrl.searchParams.get('error');
      const code = reqUrl.searchParams.get('code');
      const clientId = reqUrl.searchParams.get('client_id');
      const scope = reqUrl.searchParams.get('scope');

      if (!timingSafeEqualStr(expectedState, returnedState)) {
        res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<h2>Nexus AI IDE</h2><p>Invalid state parameter. You may close this tab.</p>');
        finish(
          new AuthError('OAuth callback state validation failed (possible CSRF mismatch).', {
            provider: 'chatgpt',
            code: 'invalid_state',
          }),
        );
        return;
      }

      if (oauthError) {
        const desc = reqUrl.searchParams.get('error_description') ?? oauthError;
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(
          `<h2>Nexus AI IDE</h2><p>Sign-in was not completed (${oauthError}). You may close this tab.</p>`,
        );
        finish(
          new AuthError(`OAuth authorization failed: ${redactSensitiveText(desc)}`, {
            provider: 'chatgpt',
            code: oauthError,
          }),
        );
        return;
      }

      if (!code) {
        res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<h2>Nexus AI IDE</h2><p>Missing authorization code. You may close this tab.</p>');
        finish(
          new AuthError('OAuth callback missing authorization code.', {
            provider: 'chatgpt',
            code: 'missing_auth_code',
          }),
        );
        return;
      }

      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(
        '<h2>Nexus AI IDE</h2><p>Authorization received. Return to your terminal — you may close this tab.</p>',
      );
      finish(null, { code, state: returnedState, clientId, scope });
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'text/plain' });
      res.end('Internal Error');
      finish(err);
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });

  const addr = server.address();
  const redirectUri = `http://127.0.0.1:${addr.port}/auth/callback`;

  timer = setTimeout(() => {
    finish(
      new AuthError('Timed out waiting for Sign in with ChatGPT browser callback.', {
        provider: 'chatgpt',
        code: 'oauth_timeout',
      }),
    );
  }, timeoutMs);
  timer.unref?.();

  return {
    redirectUri,
    waitForCallback: () => resultPromise,
    close: () => {
      clearTimeout(timer);
      server.close();
    },
  };
}

/**
 * Open a URL in the system default browser on Windows without exposing it in argv.
 * @param {string} url
 */
export function openSystemBrowser(url) {
  if (process.platform !== 'win32') {
    throw new AuthError('System browser launcher in Phase 1 POC supports Windows only.', {
      provider: 'chatgpt',
      code: 'unsupported_platform',
    });
  }
  const script = '$u = [Console]::In.ReadToEnd().Trim(); Start-Process -FilePath $u';
  const child = spawn(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', script],
    { shell: false, windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'] },
  );
  child.stdin.end(url, 'utf8');
  child.unref();
}

/**
 * Exchange authorization code for OAuth tokens (public client, PKCE, no client secret).
 * @param {object} params
 */
export async function exchangeAuthorizationCode({
  tokenEndpoint,
  issuedClientId,
  code,
  codeVerifier,
  redirectUri,
  resource = OPENAI_RESPONSES_RESOURCE,
  fetchImpl = fetch,
}) {
  if (!issuedClientId || issuedClientId === 'dynamic_agent_client') {
    throw new AuthError(
      'Cannot exchange code without an issued client_id (dynamic_agent_client is registration-only).',
      { provider: 'chatgpt', code: 'missing_issued_client_id' },
    );
  }
  assertLoopbackRedirectUri(redirectUri);

  const form = new URLSearchParams({
    grant_type: 'authorization_code',
    client_id: issuedClientId,
    code,
    code_verifier: codeVerifier,
    redirect_uri: redirectUri,
    resource,
  });

  const res = await fetchImpl(tokenEndpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form.toString(),
  });

  const requestId = res.headers?.get?.('x-request-id') ?? null;
  let body;
  try {
    body = await res.json();
  } catch {
    body = {};
  }

  if (!res.ok) {
    const codeStr = body.error ?? 'token_exchange_failed';
    const desc = body.error_description ?? `HTTP ${res.status}`;
    throw new AuthError(`Token exchange failed (${codeStr}): ${redactSensitiveText(desc)}`, {
      provider: 'chatgpt',
      code: codeStr,
      httpStatus: res.status,
      requestId,
    });
  }

  return body;
}

/**
 * Parse space-separated scope string into array.
 * @param {string|string[]} scopeValue
 * @returns {string[]}
 */
export function parseScopes(scopeValue) {
  if (Array.isArray(scopeValue)) return scopeValue.filter(Boolean);
  if (typeof scopeValue !== 'string') return [];
  return scopeValue
    .split(/\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Validate ID token signature/claims against JWKS and verify ChatGPT plan usage scope.
 * @param {object} tokenResponse
 * @param {object} opts
 * @param {string} [opts.jwksUri]
 * @param {ReturnType<typeof createRemoteJWKSet>|Function} [opts.keyResolver]
 * @param {string} opts.issuer
 * @param {string} opts.issuedClientId
 * @param {string} opts.expectedNonce
 * @param {string} [opts.expectedSubject]
 */
export async function verifyIdTokenAndScopes(tokenResponse, opts) {
  const { id_token: idToken, access_token: accessToken, scope } = tokenResponse ?? {};
  if (!idToken || typeof idToken !== 'string') {
    throw new AuthError('Token response missing id_token.', {
      provider: 'chatgpt',
      code: 'missing_id_token',
    });
  }
  if (!accessToken || typeof accessToken !== 'string') {
    throw new AuthError('Token response missing access_token.', {
      provider: 'chatgpt',
      code: 'missing_access_token',
    });
  }

  const keyResolver = opts.keyResolver ?? createRemoteJWKSet(new URL(opts.jwksUri));
  let payload;
  try {
    const verified = await jwtVerify(idToken, keyResolver, {
      issuer: opts.issuer,
      audience: opts.issuedClientId,
      algorithms: ['RS256'],
    });
    payload = verified.payload;
  } catch (err) {
    throw new AuthError(`ID token validation failed: ${redactSensitiveText(err.message)}`, {
      provider: 'chatgpt',
      code: 'invalid_id_token',
      cause: err,
    });
  }

  if (payload.nonce !== opts.expectedNonce) {
    throw new AuthError('ID token nonce mismatch.', {
      provider: 'chatgpt',
      code: 'invalid_nonce',
    });
  }
  if (!payload.sub || typeof payload.sub !== 'string') {
    throw new AuthError('ID token missing subject (sub).', {
      provider: 'chatgpt',
      code: 'missing_subject',
    });
  }
  if (opts.expectedSubject && payload.sub !== opts.expectedSubject) {
    throw new AuthError('Returning account identity does not match selected registration.', {
      provider: 'chatgpt',
      code: 'account_identity_mismatch',
    });
  }

  const grantedScopes = parseScopes(scope);
  const hasPlanUsageScope = grantedScopes.includes(SIWC_PLAN_USAGE_SCOPE);
  if (!hasPlanUsageScope) {
    throw new ScopeNotAuthorizedError(
      `Sign-in succeeded, but ChatGPT plan usage scope "${SIWC_PLAN_USAGE_SCOPE}" was not granted. Inference is blocked.`,
      {
        provider: 'chatgpt',
        code: 'missing_plan_usage_scope',
        details: { grantedScopes },
      },
    );
  }

  return {
    subject: payload.sub,
    grantedScopes,
    hasPlanUsageScope,
  };
}

/**
 * Determine whether a stored token record is expired or within a refresh buffer.
 * @param {object} record
 * @param {number} [skewSeconds]
 */
export function isAccessTokenExpiring(record, skewSeconds = 120) {
  if (!record?.access_token || !record?.saved_at || !record?.expires_in) return true;
  const savedMs = Date.parse(record.saved_at);
  if (Number.isNaN(savedMs)) return true;
  const expiresAtMs = savedMs + Number(record.expires_in) * 1000;
  return Date.now() >= expiresAtMs - skewSeconds * 1000;
}

/**
 * Refresh OAuth tokens with per-client serialization to prevent rotating refresh races.
 * Clears unusable local tokens on terminal refresh errors while keeping registration metadata.
 * @param {object} params
 */
export async function refreshTokensSerialized({
  storeDir,
  clientId,
  tokenEndpoint,
  resource = OPENAI_RESPONSES_RESOURCE,
  fetchImpl = fetch,
  workspaceRoot,
}) {
  if (refreshLocks.has(clientId)) {
    return refreshLocks.get(clientId);
  }

  const promise = (async () => {
    const tokenPath = getTokenFilePath(storeDir, clientId);
    const current = await loadEncryptedJson(tokenPath);
    if (!current?.refresh_token) {
      throw new AuthError('No refresh token available. Please sign in again.', {
        provider: 'chatgpt',
        code: 'missing_refresh_token',
      });
    }

    const form = new URLSearchParams({
      grant_type: 'refresh_token',
      client_id: clientId,
      refresh_token: current.refresh_token,
      resource,
    });

    const res = await fetchImpl(tokenEndpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
    });
    const requestId = res.headers?.get?.('x-request-id') ?? null;

    let body;
    try {
      body = await res.json();
    } catch {
      body = {};
    }

    if (!res.ok) {
      const errCode = body.error ?? 'refresh_failed';
      if (UNUSABLE_REFRESH_ERROR_CODES.has(errCode)) {
        deleteFileIfExists(tokenPath);
        throw new AuthError(
          `Refresh token is no longer usable (${errCode}); cleared local tokens. Please sign in again.`,
          {
            provider: 'chatgpt',
            code: errCode,
            httpStatus: res.status,
            requestId,
          },
        );
      }
      if (res.status >= 500) {
        throw new TransientNetworkError(`Temporary refresh failure (HTTP ${res.status}).`, {
          provider: 'chatgpt',
          code: errCode,
          httpStatus: res.status,
          requestId,
        });
      }
      throw new AuthError(`Token refresh failed (${errCode}).`, {
        provider: 'chatgpt',
        code: errCode,
        httpStatus: res.status,
        requestId,
      });
    }

    const updated = {
      ...current,
      access_token: body.access_token,
      refresh_token: body.refresh_token ?? current.refresh_token,
      id_token: body.id_token ?? current.id_token,
      token_type: body.token_type ?? 'Bearer',
      expires_in: body.expires_in ?? 3600,
      scopes: body.scope ? parseScopes(body.scope) : current.scopes,
      saved_at: new Date().toISOString(),
    };

    await saveEncryptedJson(tokenPath, updated, { workspaceRoot });
    return updated;
  })();

  refreshLocks.set(clientId, promise);
  try {
    return await promise;
  } finally {
    refreshLocks.delete(clientId);
  }
}

/**
 * Revoke the renewable session via OIDC revocation_endpoint and clear local tokens.
 * Retries transient 5xx/network errors up to 2 times with bounded backoff.
 * @param {object} params
 * @returns {Promise<{ revokedRemotely: boolean, clearedLocally: true, warning: string|null }>}
 */
export async function revokeSession({
  storeDir,
  clientId,
  revocationEndpoint,
  fetchImpl = fetch,
  maxRetries = 2,
  backoffMs = 300,
}) {
  const tokenPath = getTokenFilePath(storeDir, clientId);
  const current = await loadEncryptedJson(tokenPath);
  let revokedRemotely = false;
  let warning = null;

  if (current?.refresh_token) {
    const form = new URLSearchParams({
      token: current.refresh_token,
      token_type_hint: 'refresh_token',
      client_id: clientId,
    });

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        const res = await fetchImpl(revocationEndpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: form.toString(),
        });
        if (res.ok) {
          revokedRemotely = true;
          break;
        }
        if (res.status < 500) {
          warning = `Remote revocation returned HTTP ${res.status}; cleared local tokens.`;
          break;
        }
        warning = `Remote revocation returned HTTP ${res.status}.`;
      } catch (err) {
        warning = `Remote revocation network error: ${redactSensitiveText(err.message)}.`;
      }
      if (attempt < maxRetries) {
        await new Promise((r) => setTimeout(r, backoffMs * 2 ** attempt));
      }
    }
  } else {
    revokedRemotely = true;
  }

  deleteFileIfExists(tokenPath);
  return {
    revokedRemotely,
    clearedLocally: true,
    warning: revokedRemotely
      ? null
      : `${warning ?? 'Remote revocation not confirmed.'} You can also disconnect the app in ChatGPT Settings.`,
  };
}

/**
 * Full interactive SIWC browser sign-in flow.
 * @param {object} params
 */
export async function runInteractiveSiwcLogin({
  storeDir,
  workspaceRoot,
  existingClientId,
  discoveryUrl = OPENAI_OIDC_DISCOVERY_URL,
  fetchImpl = fetch,
  openBrowser = openSystemBrowser,
  keyResolver,
  timeoutMs = 300_000,
  prompt,
}) {
  const oidc = await discoverOidc(discoveryUrl, fetchImpl);
  const extAgentHostId = await getOrCreateHostId(storeDir, { workspaceRoot });
  const { codeVerifier, codeChallenge } = generatePkcePair();
  const { state, nonce } = generateStateAndNonce();

  let idTokenHint;
  let expectedSubject;
  if (existingClientId) {
    const regs = loadRegistrations(storeDir);
    const match = regs.registrations.find((r) => r.clientId === existingClientId);
    expectedSubject = match?.subject;
    const prevTokens = await loadEncryptedJson(getTokenFilePath(storeDir, existingClientId));
    idTokenHint = prevTokens?.id_token;
  }

  const callbackServer = await startLoopbackCallbackServer({ expectedState: state, timeoutMs });
  const authUrl = buildAuthorizationUrl({
    authorizationEndpoint: oidc.authorization_endpoint,
    issuedClientId: existingClientId,
    extAgentHostId,
    redirectUri: callbackServer.redirectUri,
    state,
    nonce,
    codeChallenge,
    idTokenHint,
    prompt,
  });

  openBrowser(authUrl);
  const callback = await callbackServer.waitForCallback();

  let issuedClientId;
  if (existingClientId) {
    if (callback.clientId && callback.clientId !== existingClientId) {
      throw new AuthError('Callback returned a different client_id than requested.', {
        provider: 'chatgpt',
        code: 'client_id_mismatch',
      });
    }
    issuedClientId = existingClientId;
  } else {
    if (!callback.clientId || callback.clientId === 'dynamic_agent_client') {
      throw new AuthError('New registration callback did not include an issued client_id.', {
        provider: 'chatgpt',
        code: 'missing_issued_client_id',
      });
    }
    issuedClientId = callback.clientId;
  }

  const tokenResponse = await exchangeAuthorizationCode({
    tokenEndpoint: oidc.token_endpoint,
    issuedClientId,
    code: callback.code,
    codeVerifier,
    redirectUri: callbackServer.redirectUri,
    fetchImpl,
  });

  const verified = await verifyIdTokenAndScopes(tokenResponse, {
    jwksUri: oidc.jwks_uri,
    keyResolver,
    issuer: oidc.issuer,
    issuedClientId,
    expectedNonce: nonce,
    expectedSubject,
  });

  const record = {
    issuer: oidc.issuer,
    subject: verified.subject,
    client_id: issuedClientId,
    ext_agent_host_id: extAgentHostId,
    id_token: tokenResponse.id_token,
    access_token: tokenResponse.access_token,
    refresh_token: tokenResponse.refresh_token,
    token_type: tokenResponse.token_type ?? 'Bearer',
    expires_in: tokenResponse.expires_in ?? 3600,
    scopes: verified.grantedScopes,
    saved_at: new Date().toISOString(),
  };

  await saveEncryptedJson(getTokenFilePath(storeDir, issuedClientId), record, { workspaceRoot });
  saveRegistrationMetadata(
    storeDir,
    {
      clientId: issuedClientId,
      subject: verified.subject,
      scopes: verified.grantedScopes,
      active: true,
    },
    { workspaceRoot },
  );

  return {
    clientIdSuffix: issuedClientId.slice(-6),
    grantedScopes: verified.grantedScopes,
    hasPlanUsageScope: verified.hasPlanUsageScope,
    expiresIn: record.expires_in,
  };
}
