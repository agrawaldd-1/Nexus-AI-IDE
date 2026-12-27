import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ClaudeSupervisorAdapter } from '../../packages/providers/claude/index.js';
import { AssetStudioService } from '../../packages/core/assets/asset-studio-service.js';

describe('Phase 13 — Claude Adapter Discovery & AI Asset Studio', () => {
  it('reports ClaudeSupervisorAdapter as unavailable when official CLI is absent', async () => {
    const claude = new ClaudeSupervisorAdapter({
      execFile: async () => {
        throw new Error('INFO: Could not find files');
      },
    });
    expect(await claude.getConnectionStatus()).toBe('unavailable');
    await expect(claude.startSession()).rejects.toThrow(/unavailable/);
  });

  it('validates imported assets, rejects disguised executables, and reports generation unavailable', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-p13-assets-'));
    try {
      const studio = new AssetStudioService();
      expect(studio.getGenerationStatus().available).toBe(false);

      // Disguised PE executable ('MZ...') must be rejected
      const fakePng = Buffer.from([0x4d, 0x5a, 0x90, 0x00]).toString('base64');
      expect(() =>
        studio.importAsset(root, {
          category: 'images',
          fileName: 'malware.png',
          base64Data: fakePng,
          privilegedCaller: true,
          ownerConfirmed: true,
        }),
      ).toThrow(/Executable payload/);

      // Valid PNG header succeeds
      const validPng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).toString('base64');
      const imported = studio.importAsset(root, {
        category: 'logos',
        fileName: 'nexus-logo.png',
        base64Data: validPng,
        privilegedCaller: true,
        ownerConfirmed: true,
      });
      expect(imported.relPath).toBe('assets/logos/nexus-logo.png');
      expect(studio.listAssets(root)).toHaveLength(1);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
