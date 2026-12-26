import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { redactObject, redactSensitiveText } from '../../packages/shared/security/redaction.js';
import {
  canonicalizeWorkspaceRoot,
  isSecretPath,
  resolvePathInWorkspace,
} from '../../packages/shared/security/workspace-guard.js';
import { WorkspaceBoundaryError } from '../../packages/shared/errors.js';

describe('Sensitive-data redaction', () => {
  it('redacts Bearer tokens, JWTs, API keys, URL query secrets, and emails', () => {
    const raw =
      'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcDEF123456 ' +
      'url=https://auth.openai.com/api/accounts/authorize?id_token_hint=secretHint&code=authCode99 ' +
      'key=sk-testSecretKey1234567890 mail=alice.smith@example.org';
    const out = redactSensitiveText(raw);
    expect(out).not.toContain('eyJhbGciOiJIUzI1NiJ9');
    expect(out).not.toContain('secretHint');
    expect(out).not.toContain('authCode99');
    expect(out).not.toContain('sk-testSecretKey1234567890');
    expect(out).not.toContain('alice.smith@example.org');
    expect(out).toContain('[REDACTED_EMAIL]');
  });

  it('redacts nested sensitive object keys recursively', () => {
    const out = redactObject({
      access_token: 'abc',
      refresh_token: 'def',
      nested: { cookie: 'sid=1', note: 'safe text for bob@example.com' },
    });
    expect(out.access_token).toBe('[REDACTED]');
    expect(out.refresh_token).toBe('[REDACTED]');
    expect(out.nested.cookie).toBe('[REDACTED]');
    expect(out.nested.note).toBe('safe text for [REDACTED_EMAIL]');
  });

  it('preserves safe diagnostic error.code while still redacting OAuth authorization codes (B-008)', () => {
    const out = redactObject({
      error: {
        code: 'soft_denied',
        message: 'callback had ?code=oauthSecret999&state=abc',
      },
      authorization_code: 'authCodeSecret123',
      oauth_code: 'oauthCode456',
      auth_code: 'authCode789',
    });
    expect(out.error.code).toBe('soft_denied');
    expect(out.error.message).not.toContain('oauthSecret999');
    expect(out.error.message).toContain('?code=[REDACTED]');
    expect(out.authorization_code).toBe('[REDACTED]');
    expect(out.oauth_code).toBe('[REDACTED]');
    expect(out.auth_code).toBe('[REDACTED]');
  });

  it('redacts session tokens, x-nexus-auth headers, raw JSON strings, and nested Error objects', () => {
    const err = new Error('Header x-nexus-auth: superSecretHeader123 failed');
    err.code = 'unauthorized';
    const out = redactObject({
      session_id: 'sess-secret-1',
      sessionToken: 'st-secret-2',
      rawJson: '{"access_token":"tok123","session_id":"s99"}',
      nestedErr: err,
    });
    expect(out.session_id).toBe('[REDACTED]');
    expect(out.sessionToken).toBe('[REDACTED]');
    expect(out.rawJson).not.toContain('tok123');
    expect(out.rawJson).not.toContain('s99');
    expect(out.nestedErr.message).not.toContain('superSecretHeader123');
    expect(out.nestedErr.code).toBe('unauthorized');
  });
});

describe('Workspace boundary guard', () => {
  it('allows valid paths inside workspace and blocks traversal, outside paths, and UNC paths', () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-ws-guard-'));
    try {
      const safe = resolvePathInWorkspace(ws, 'src/math.js');
      expect(safe.startsWith(canonicalizeWorkspaceRoot(ws))).toBe(true);

      expect(() => resolvePathInWorkspace(ws, '../escape.txt')).toThrow(WorkspaceBoundaryError);
      expect(() => resolvePathInWorkspace(ws, 'C:\\Windows\\System32\\cmd.exe')).toThrow(
        WorkspaceBoundaryError,
      );
      expect(() => resolvePathInWorkspace(ws, '\\\\server\\share\\file.txt')).toThrow(
        WorkspaceBoundaryError,
      );
      expect(() => resolvePathInWorkspace(ws, '\\\\?\\C:\\temp\\a.txt')).toThrow(
        WorkspaceBoundaryError,
      );
      expect(() => canonicalizeWorkspaceRoot(os.homedir())).toThrow(WorkspaceBoundaryError);
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  it('flags default secret file patterns', () => {
    expect(isSecretPath('.env')).toBe(true);
    expect(isSecretPath('config/.env.local')).toBe(true);
    expect(isSecretPath('.ssh/id_rsa')).toBe(true);
    expect(isSecretPath('certs/server.pem')).toBe(true);
    expect(isSecretPath('.git-credentials')).toBe(true);
    expect(isSecretPath('auth/tokens.dpapi')).toBe(true);
    expect(isSecretPath('src/math.js')).toBe(false);
    expect(isSecretPath('README.md')).toBe(false);
  });
});
