import path from 'node:path';
import chokidar from 'chokidar';
import { canonicalizeWorkspaceRoot, isSecretPath } from '../../shared/security/workspace-guard.js';
import { IGNORED_DIRECTORIES } from './file-ops.js';

/**
 * Debounced, loop-safe workspace file watcher using Chokidar.
 */
export class WorkspaceFileWatcher {
  constructor({ onBatch }) {
    this.onBatch = onBatch;
    this.watcher = null;
    this.root = null;
    this.pending = new Map();
    this.suppressedUntil = new Map();
    this.timer = null;
  }

  /**
   * Suppress watcher noise briefly after an application-driven save.
   * @param {string} relPath
   * @param {number} [durationMs]
   */
  suppressPath(relPath, durationMs = 600) {
    const key = String(relPath).replace(/\\/g, '/').toLowerCase();
    this.suppressedUntil.set(key, Date.now() + durationMs);
  }

  async start(workspaceRoot) {
    await this.stop();
    const realRoot = canonicalizeWorkspaceRoot(workspaceRoot);
    this.root = realRoot;

    this.watcher = chokidar.watch(realRoot, {
      ignoreInitial: true,
      persistent: true,
      awaitWriteFinish: { stabilityThreshold: 120, pollInterval: 50 },
      ignored: (targetPath) => {
        const rel = path.relative(realRoot, targetPath).replace(/\\/g, '/');
        if (!rel || rel.startsWith('..')) return false;
        const segments = rel.split('/');
        return segments.some((seg) => IGNORED_DIRECTORIES.has(seg)) || isSecretPath(rel);
      },
    });

    const enqueue = (kind, absPath) => {
      if (!this.root) return;
      const rel = path.relative(this.root, absPath).replace(/\\/g, '/');
      if (!rel || rel.startsWith('..') || isSecretPath(rel)) return;

      const supUntil = this.suppressedUntil.get(rel.toLowerCase()) ?? 0;
      if (Date.now() < supUntil) return;

      this.pending.set(`${kind}:${rel}`, { kind, path: rel, timestamp: new Date().toISOString() });
      clearTimeout(this.timer);
      this.timer = setTimeout(() => {
        const batch = [...this.pending.values()].slice(0, 100);
        this.pending.clear();
        if (batch.length > 0) {
          this.onBatch?.(batch);
        }
      }, 180);
      this.timer.unref?.();
    };

    this.watcher
      .on('add', (p) => enqueue('add', p))
      .on('change', (p) => enqueue('change', p))
      .on('unlink', (p) => enqueue('unlink', p))
      .on('addDir', (p) => enqueue('addDir', p))
      .on('unlinkDir', (p) => enqueue('unlinkDir', p))
      .on('error', () => {
        // Graceful handling of transient watcher errors.
      });
  }

  async stop() {
    clearTimeout(this.timer);
    this.pending.clear();
    this.suppressedUntil.clear();
    this.root = null;
    if (this.watcher) {
      await this.watcher.close();
      this.watcher = null;
    }
  }
}
