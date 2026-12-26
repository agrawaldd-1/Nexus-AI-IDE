import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { AppStateStore } from '../../packages/core/persistence/app-state-store.js';
import { WorkspaceService } from '../../packages/core/workspace/workspace-service.js';
import {
  createDirectory,
  createTextFile,
  deleteEntry,
  listDirectory,
  readTextFile,
  renameEntry,
  saveTextFile,
  searchWorkspace,
} from '../../packages/core/workspace/file-ops.js';
import { WorkspaceFileWatcher } from '../../packages/core/workspace/file-watcher.js';
import {
  getReadOnlyFileDiff,
  getReadOnlyGitStatus,
} from '../../packages/core/workspace/git-read-service.js';
import { WorkspaceBoundaryError } from '../../packages/shared/errors.js';

function makeTempDirs() {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-p4-state-'));
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-p4-ws-'));
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-p4-parent-'));
  fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
  fs.mkdirSync(path.join(ws, 'node_modules', 'pkg'), { recursive: true });
  fs.writeFileSync(path.join(ws, 'src', 'app.js'), 'export const hello = "world";\n', 'utf8');
  fs.writeFileSync(path.join(ws, 'src', 'helper.py'), 'def greet():\n    return "hi"\n', 'utf8');
  fs.writeFileSync(path.join(ws, '.env'), 'API_KEY=secret123\n', 'utf8');
  fs.writeFileSync(path.join(ws, 'node_modules', 'pkg', 'index.js'), 'module.exports = 1;\n', 'utf8');

  spawnSync('git', ['init'], { cwd: ws, shell: false });
  spawnSync('git', ['config', 'user.name', 'Test'], { cwd: ws, shell: false });
  spawnSync('git', ['config', 'user.email', 'test@local.invalid'], { cwd: ws, shell: false });
  spawnSync('git', ['add', 'src/app.js', 'src/helper.py'], { cwd: ws, shell: false });
  spawnSync('git', ['commit', '-m', 'init'], { cwd: ws, shell: false });

  return {
    stateDir,
    ws,
    parent,
    cleanup: () => {
      fs.rmSync(stateDir, { recursive: true, force: true });
      fs.rmSync(ws, { recursive: true, force: true });
      fs.rmSync(parent, { recursive: true, force: true });
    },
  };
}

describe('Phase 4 Workspace, FileOps, Search, Watcher & Git', () => {
  it('opens workspace, creates empty project, switches cleanly, and recovers corrupted state', () => {
    const dirs = makeTempDirs();
    try {
      // Corrupt state.json first and verify graceful recovery.
      fs.writeFileSync(path.join(dirs.stateDir, 'state.json'), '{corrupted-json', 'utf8');
      const store = new AppStateStore(dirs.stateDir);
      expect(store.recoveredFromCorruption).toBe(true);

      const wsSvc = new WorkspaceService(store);
      const opened = wsSvc.openWorkspace(dirs.ws);
      expect(opened.path).toBe(fs.realpathSync(dirs.ws));

      const created = wsSvc.createEmptyProject(dirs.parent, 'my-new-proj');
      expect(fs.existsSync(created.path)).toBe(true);
      expect(wsSvc.getRecentWorkspaces().length).toBe(2);

      wsSvc.closeWorkspace();
      expect(() => wsSvc.requireActiveRoot()).toThrow(WorkspaceBoundaryError);
    } finally {
      dirs.cleanup();
    }
  });

  it('lists directories lazily, enforces safe create/save/conflict/rename/delete, and blocks traversal/secrets', async () => {
    const dirs = makeTempDirs();
    try {
      const rootList = listDirectory(dirs.ws, '.');
      expect(rootList.entries.some((e) => e.name === 'node_modules' && e.isIgnored)).toBe(true);
      expect(rootList.entries.some((e) => e.name === '.env' && e.isSecret)).toBe(true);

      // Secret & binary & traversal guards
      expect(() => readTextFile(dirs.ws, '.env')).toThrow(WorkspaceBoundaryError);
      expect(() => readTextFile(dirs.ws, '../outside.txt')).toThrow(WorkspaceBoundaryError);
      expect(() => readTextFile(dirs.ws, '\\\\server\\share\\x.txt')).toThrow(WorkspaceBoundaryError);
      fs.writeFileSync(path.join(dirs.ws, 'bin.dat'), Buffer.from([0, 1, 2, 3]));
      expect(() => readTextFile(dirs.ws, 'bin.dat')).toThrow(/binary/i);

      // Create without silent overwrite
      createDirectory(dirs.ws, 'docs');
      const created = createTextFile(dirs.ws, 'docs/notes.md', '# Notes\n');
      expect(() => createTextFile(dirs.ws, 'docs/notes.md', 'overwrite')).toThrow(WorkspaceBoundaryError);

      // Save + external conflict detection
      const okSave = saveTextFile(dirs.ws, 'docs/notes.md', '# Notes v2\n', {
        expectedMtimeMs: created.mtimeMs,
      });
      expect(okSave.saved).toBe(true);
      const conflictSave = saveTextFile(dirs.ws, 'docs/notes.md', '# Stale\n', {
        expectedMtimeMs: created.mtimeMs - 5000,
      });
      expect(conflictSave.saved).toBe(false);
      expect(conflictSave.conflict).toBe(true);

      // Rename without overwrite
      const renamed = renameEntry(dirs.ws, 'docs/notes.md', 'docs/readme.md');
      expect(renamed.newPath).toBe('docs/readme.md');
      createTextFile(dirs.ws, 'docs/other.md', 'x');
      expect(() => renameEntry(dirs.ws, 'docs/readme.md', 'docs/other.md')).toThrow(WorkspaceBoundaryError);

      // Delete requires confirmation
      await expect(deleteEntry(dirs.ws, 'docs/other.md', { confirmed: false })).rejects.toThrow(
        WorkspaceBoundaryError,
      );
      const del = await deleteEntry(dirs.ws, 'docs/other.md', { confirmed: true });
      expect(del.deleted).toBe(true);
    } finally {
      dirs.cleanup();
    }
  });

  it('searches filenames and content while excluding secrets and node_modules', () => {
    const dirs = makeTempDirs();
    try {
      const fileSearch = searchWorkspace(dirs.ws, 'helper', { mode: 'files' });
      expect(fileSearch.results.map((r) => r.path)).toEqual(['src/helper.py']);

      const contentSearch = searchWorkspace(dirs.ws, 'secret123', { mode: 'content' });
      expect(contentSearch.results.length).toBe(0);

      const jsSearch = searchWorkspace(dirs.ws, 'world', { mode: 'content' });
      expect(jsSearch.results.length).toBe(1);
      expect(jsSearch.results[0].path).toBe('src/app.js');
      expect(jsSearch.results[0].line).toBe(1);
    } finally {
      dirs.cleanup();
    }
  });

  it('provides read-only Git status and diff, and handles non-Git folders gracefully', () => {
    const dirs = makeTempDirs();
    try {
      fs.writeFileSync(path.join(dirs.ws, 'src', 'app.js'), 'export const hello = "nexus";\n', 'utf8');
      const status = getReadOnlyGitStatus(dirs.ws);
      expect(status.isGitRepo).toBe(true);
      expect(status.changes.some((c) => c.path === 'src/app.js')).toBe(true);
      expect(status.changes.some((c) => c.path === '.env')).toBe(false);

      const diff = getReadOnlyFileDiff(dirs.ws, 'src/app.js');
      expect(diff.originalContent).toContain('"world"');
      expect(diff.modifiedContent).toContain('"nexus"');
      expect(() => getReadOnlyFileDiff(dirs.ws, '.env')).toThrow(WorkspaceBoundaryError);

      const nonGit = getReadOnlyGitStatus(dirs.parent);
      expect(nonGit.isGitRepo).toBe(false);
    } finally {
      dirs.cleanup();
    }
  });

  it('detects external file changes via WorkspaceFileWatcher', async () => {
    const dirs = makeTempDirs();
    const batches = [];
    const watcher = new WorkspaceFileWatcher({ onBatch: (b) => batches.push(...b) });
    try {
      await watcher.start(dirs.ws);
      await new Promise((r) => setTimeout(r, 250));
      fs.writeFileSync(path.join(dirs.ws, 'src', 'watched.js'), 'export const w = 1;\n', 'utf8');
      await new Promise((r) => setTimeout(r, 600));
      expect(batches.some((b) => b.path === 'src/watched.js')).toBe(true);
    } finally {
      await watcher.stop();
      dirs.cleanup();
    }
  });
});
