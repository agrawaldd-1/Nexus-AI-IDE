import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  dpapiProtect,
  dpapiUnprotect,
  getOrCreateHostId,
  loadEncryptedJson,
  saveEncryptedJson,
} from '../../packages/providers/chatgpt/dpapi-store.js';
import { WorkspaceBoundaryError } from '../../packages/shared/errors.js';

describe('Windows DPAPI Credential Store', () => {
  it('encrypts and decrypts secret JSON without storing plaintext on disk', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-dpapi-test-'));
    try {
      const secretPayload = {
        access_token: 'secret-access-token-value-123',
        refresh_token: 'secret-refresh-token-value-456',
      };
      const filePath = path.join(tmpDir, 'tokens.dpapi');
      await saveEncryptedJson(filePath, secretPayload);

      const rawDisk = fs.readFileSync(filePath, 'utf8');
      expect(rawDisk).not.toContain('secret-access-token-value-123');
      expect(rawDisk).not.toContain('secret-refresh-token-value-456');

      const loaded = await loadEncryptedJson(filePath);
      expect(loaded).toEqual(secretPayload);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('rejects tampered DPAPI ciphertext', async () => {
    const encrypted = await dpapiProtect('nexus-integrity-check');
    const tampered = Buffer.from(encrypted, 'base64');
    tampered[tampered.length - 1] ^= 0xff;
    await expect(dpapiUnprotect(tampered.toString('base64'))).rejects.toThrow();
  });

  it('persists a stable RFC 9278 JWK thumbprint ext_agent_host_id', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-hostid-test-'));
    try {
      const first = await getOrCreateHostId(tmpDir);
      const second = await getOrCreateHostId(tmpDir);
      expect(first).toMatch(/^urn:ietf:params:oauth:jwk-thumbprint:sha-256:/);
      expect(second).toBe(first);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('refuses saving credentials inside a workspace/repository', async () => {
    const fakeRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-repo-guard-'));
    try {
      const insidePath = path.join(fakeRepo, 'auth', 'tokens.dpapi');
      await expect(
        saveEncryptedJson(insidePath, { access_token: 'x' }, { workspaceRoot: fakeRepo }),
      ).rejects.toThrow(WorkspaceBoundaryError);
    } finally {
      fs.rmSync(fakeRepo, { recursive: true, force: true });
    }
  });
});
