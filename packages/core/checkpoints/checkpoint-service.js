import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PermissionDeniedError } from '../../shared/errors.js';
import {
  canonicalizeWorkspaceRoot,
  isSecretPath,
  resolvePathInWorkspace,
} from '../../shared/security/workspace-guard.js';

function getDefaultSnapshotDir() {
  const base = process.env.NEXUS_APP_DATA_DIR || path.join(process.env.LOCALAPPDATA || os.homedir(), 'NexusAIIDE');
  return path.join(base, 'checkpoints');
}

function collectWorkspaceFiles(rootDir, currentDir = rootDir, acc = { included: [], excluded: [] }) {
  const entries = fs.readdirSync(currentDir, { withFileTypes: true });
  for (const entry of entries) {
    const abs = path.join(currentDir, entry.name);
    const rel = path.relative(rootDir, abs).replace(/\\/g, '/');
    if (entry.name === '.git' || entry.name === 'node_modules' || entry.name === '.nexus-runs') {
      acc.excluded.push(rel);
      continue;
    }
    if (entry.isSymbolicLink()) {
      acc.excluded.push(rel);
      continue;
    }
    if (entry.isDirectory()) {
      collectWorkspaceFiles(rootDir, abs, acc);
    } else if (entry.isFile()) {
      if (isSecretPath(rel)) {
        acc.excluded.push(rel);
      } else {
        acc.included.push(rel);
      }
    }
  }
  return acc;
}

function hashFile(absPath) {
  return crypto.createHash('sha256').update(fs.readFileSync(absPath)).digest('hex');
}

/**
 * Phase 10 Safe Local Checkpoint & Preview-First Rollback Service.
 * Stores protected file-hash snapshots in AppData without touching Git staged index,
 * excludes secrets, protects unsaved editor buffers, and invalidates stale verification on restore.
 */
export class CheckpointService {
  /**
   * @param {object} opts
   * @param {import('../persistence/database.js').NexusDatabase} opts.db
   * @param {string} [opts.snapshotRoot]
   */
  constructor({ db, snapshotRoot = getDefaultSnapshotDir() }) {
    this.db = db;
    this.snapshotRoot = path.resolve(snapshotRoot);
    fs.mkdirSync(this.snapshotRoot, { recursive: true });
  }

  createCheckpoint({
    projectId,
    workspaceRoot,
    type = 'manual',
    label = null,
    planRevision = 1,
    taskId = null,
    runId = null,
    verificationRefs = [],
    ownerApproved = true,
  }) {
    const realRoot = canonicalizeWorkspaceRoot(workspaceRoot);
    const checkpointId = `chk-${crypto.randomUUID().slice(0, 12)}`;
    const snapDir = path.join(this.snapshotRoot, checkpointId);
    fs.mkdirSync(snapDir, { recursive: true });

    const { included, excluded } = collectWorkspaceFiles(realRoot);
    const fileHashes = {};
    for (const rel of included) {
      const src = path.join(realRoot, rel);
      const dest = path.join(snapDir, rel);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(src, dest);
      fileHashes[rel] = hashFile(src);
    }

    const createdAt = new Date().toISOString();
    const record = {
      checkpointId,
      projectId,
      workspaceRoot: realRoot,
      type,
      label: label || `${type} checkpoint`,
      planRevision,
      taskId,
      runId,
      fileHashes,
      includedPaths: included,
      excludedPaths: excluded,
      verificationRefs,
      ownerApproved,
      createdAt,
    };

    this.db
      .prepare(
        `INSERT INTO checkpoints (
          checkpoint_id, project_id, run_id, task_id, git_sha, staged_files_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        checkpointId,
        projectId,
        runId ?? 'manual',
        taskId ?? 'manual',
        `snapshot:${checkpointId}`,
        JSON.stringify(record),
        createdAt,
      );

    return record;
  }

  listCheckpoints(projectId) {
    return this.db
      .prepare('SELECT staged_files_json FROM checkpoints WHERE project_id = ? ORDER BY created_at DESC LIMIT 50')
      .all(projectId)
      .map((r) => JSON.parse(r.staged_files_json));
  }

  getCheckpoint(checkpointId) {
    const row = this.db
      .prepare('SELECT staged_files_json FROM checkpoints WHERE checkpoint_id = ?')
      .get(checkpointId);
    return row ? JSON.parse(row.staged_files_json) : null;
  }

  previewRestore(checkpointId, { workspaceRoot, unsavedPaths = [] } = {}) {
    const chk = this.getCheckpoint(checkpointId);
    if (!chk) {
      const err = new Error(`Checkpoint "${checkpointId}" not found.`);
      err.status = 404;
      throw err;
    }
    const realRoot = canonicalizeWorkspaceRoot(workspaceRoot ?? chk.workspaceRoot);
    const { included: currentFiles } = collectWorkspaceFiles(realRoot);
    const currentSet = new Set(currentFiles);
    const unsavedSet = new Set(unsavedPaths.map((p) => String(p).replace(/\\/g, '/')));

    const filesToChange = [];
    const filesToRemove = [];
    const unrelatedUserChanges = [];
    const unsavedEditorConflicts = [];

    for (const [rel, snapHash] of Object.entries(chk.fileHashes)) {
      const abs = path.join(realRoot, rel);
      const exists = fs.existsSync(abs);
      if (!exists || hashFile(abs) !== snapHash) {
        filesToChange.push(rel);
        if (unsavedSet.has(rel)) {
          unsavedEditorConflicts.push(rel);
        }
      }
    }

    for (const rel of currentSet) {
      if (!(rel in chk.fileHashes)) {
        // Untracked/new file created after checkpoint — preserve by default unless explicitly selected
        unrelatedUserChanges.push(rel);
      }
    }

    return {
      checkpointId,
      label: chk.label,
      createdAt: chk.createdAt,
      filesToChange,
      filesToRemove,
      unrelatedUserChanges,
      unsavedEditorConflicts,
      canAutoRestore: unsavedEditorConflicts.length === 0,
    };
  }

  applyRestore(
    checkpointId,
    {
      workspaceRoot,
      selectedFiles = null,
      unsavedPaths = [],
      privilegedCaller = false,
      ownerConfirmed = false,
    } = {},
  ) {
    if (!privilegedCaller || !ownerConfirmed) {
      throw new PermissionDeniedError('Checkpoint restore requires privileged IPC and owner confirmation.', {
        provider: 'checkpoint',
        code: 'owner_confirmation_required',
      });
    }

    const chk = this.getCheckpoint(checkpointId);
    if (!chk) {
      throw new Error(`Checkpoint "${checkpointId}" not found.`);
    }
    const realRoot = canonicalizeWorkspaceRoot(workspaceRoot ?? chk.workspaceRoot);
    const preview = this.previewRestore(checkpointId, { workspaceRoot: realRoot, unsavedPaths });
    if (preview.unsavedEditorConflicts.length > 0) {
      throw new PermissionDeniedError(
        `Cannot restore files with unsaved editor buffers: ${preview.unsavedEditorConflicts.join(', ')}`,
        { provider: 'checkpoint', code: 'unsaved_editor_conflict' },
      );
    }

    // Create automatic safety backup before restoring
    const safetyBackup = this.createCheckpoint({
      projectId: chk.projectId,
      workspaceRoot: realRoot,
      type: 'pre_restore_backup',
      label: `Safety backup before restoring ${checkpointId}`,
      planRevision: chk.planRevision,
    });

    const targets = selectedFiles
      ? preview.filesToChange.filter((f) => selectedFiles.includes(f))
      : preview.filesToChange;

    const restoredFiles = [];
    const snapDir = path.join(this.snapshotRoot, checkpointId);
    for (const rel of targets) {
      if (isSecretPath(rel)) continue;
      const dest = resolvePathInWorkspace(realRoot, rel);
      const src = path.join(snapDir, rel);
      if (fs.existsSync(src)) {
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.copyFileSync(src, dest);
        restoredFiles.push(rel);
      }
    }

    // Invalidate stale verification results for the project when files are restored
    if (restoredFiles.length > 0) {
      this.db
        .prepare('DELETE FROM verification_results WHERE task_id IN (SELECT task_id FROM tasks WHERE project_id = ?)')
        .run(chk.projectId);
    }

    return {
      restored: true,
      checkpointId,
      safetyBackupId: safetyBackup.checkpointId,
      restoredFiles,
      preservedUnrelatedFiles: preview.unrelatedUserChanges,
    };
  }
}
