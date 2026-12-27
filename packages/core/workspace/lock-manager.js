import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PermissionDeniedError } from '../../shared/errors.js';

function getDefaultLocksPath() {
  const base = process.env.LOCALAPPDATA || os.homedir();
  return path.join(base, 'NexusAIIDE', 'locks', 'workspace-locks.json');
}

/**
 * Durable workspace lock manager with owner-token enforcement and startup reconciliation.
 * Prevents concurrent writers, unauthorized lock release, and unsafe lock clearing
 * when child process termination is unverified.
 */
export class DurableLockManager {
  /**
   * @param {string} [locksPath]
   */
  constructor(locksPath = getDefaultLocksPath(), opts = {}) {
    this.locksPath = path.resolve(locksPath);
    this.db = opts.db ?? null;
    if (!this.db) {
      fs.mkdirSync(path.dirname(this.locksPath), { recursive: true });
    }
    /** @type {Map<string, object>} */
    this.locks = new Map();
    this._loadAndReconcile();
  }

  _persist() {
    if (this.db) {
      this.db.transaction(() => {
        this.db.prepare('DELETE FROM workspace_locks').run();
        const stmt = this.db.prepare(
          `INSERT INTO workspace_locks (
            workspace_id, workspace_path, run_id, task_id, owner_token,
            pids_json, status, termination_verified, recovery_required, reason, acquired_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        for (const lock of this.locks.values()) {
          stmt.run(
            lock.workspaceId,
            lock.workspacePath,
            lock.runId,
            lock.taskId,
            lock.ownerToken,
            JSON.stringify(lock.pids ?? []),
            lock.status,
            lock.terminationVerified == null ? null : lock.terminationVerified ? 1 : 0,
            lock.recoveryRequired ? 1 : 0,
            lock.reason ?? null,
            lock.acquiredAt,
          );
        }
      });
      return;
    }
    const payload = {
      schemaVersion: 1,
      locks: [...this.locks.values()],
    };
    const tmp = `${this.locksPath}.${crypto.randomUUID()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf8');
    fs.renameSync(tmp, this.locksPath);
  }

  _loadAndReconcile() {
    if (this.db) {
      const rows = this.db.prepare('SELECT * FROM workspace_locks').all();
      let dirty = false;
      for (const r of rows) {
        const lock = {
          workspaceId: r.workspace_id,
          workspacePath: r.workspace_path,
          runId: r.run_id,
          taskId: r.task_id,
          ownerToken: r.owner_token,
          pids: JSON.parse(r.pids_json || '[]'),
          status: r.status,
          terminationVerified: r.termination_verified == null ? null : Boolean(r.termination_verified),
          recoveryRequired: Boolean(r.recovery_required),
          reason: r.reason ?? null,
          acquiredAt: r.acquired_at,
        };
        if (lock.status === 'ACTIVE') {
          lock.status = 'BLOCKED_UNVERIFIED';
          lock.recoveryRequired = true;
          lock.reason = 'Interrupted by prior shutdown; process termination must be verified before releasing lock.';
          dirty = true;
        }
        this.locks.set(lock.workspaceId, lock);
      }
      if (dirty) this._persist();
      return;
    }
    if (!fs.existsSync(this.locksPath)) return;
    try {
      const raw = JSON.parse(fs.readFileSync(this.locksPath, 'utf8'));
      let dirty = false;
      for (const lock of raw.locks ?? []) {
        if (!lock?.workspaceId) continue;
        if (lock.status === 'ACTIVE') {
          lock.status = 'BLOCKED_UNVERIFIED';
          lock.recoveryRequired = true;
          lock.reason = 'Interrupted by prior shutdown; process termination must be verified before releasing lock.';
          dirty = true;
        }
        this.locks.set(lock.workspaceId, lock);
      }
      if (dirty) this._persist();
    } catch {
      // Preserve empty map only if file unreadable; callers should inspect.
    }
  }

  getLock(workspaceId) {
    const l = this.locks.get(workspaceId);
    return l ? structuredClone(l) : null;
  }

  hasLock(workspaceId) {
    return this.locks.has(workspaceId);
  }

  acquireLock({ workspaceId, workspacePath, runId, taskId, pids = [] }) {
    const existing = this.locks.get(workspaceId);
    if (existing) {
      const err = new PermissionDeniedError(
        `Workspace "${workspaceId}" is locked by run "${existing.runId}" (status=${existing.status}).`,
        { provider: 'lock_manager', code: 'single_writer_conflict' },
      );
      err.status = 409;
      throw err;
    }
    const ownerToken = crypto.randomUUID();
    const record = {
      workspaceId,
      workspacePath,
      runId,
      taskId,
      ownerToken,
      pids: [...pids],
      status: 'ACTIVE',
      terminationVerified: null,
      recoveryRequired: false,
      reason: null,
      acquiredAt: new Date().toISOString(),
    };
    this.locks.set(workspaceId, record);
    this._persist();
    return structuredClone(record);
  }

  updatePids(workspaceId, runId, ownerToken, pids) {
    const existing = this.locks.get(workspaceId);
    if (!existing || existing.runId !== runId || existing.ownerToken !== ownerToken) {
      throw new PermissionDeniedError('Unauthorized lock PID update rejected.', {
        provider: 'lock_manager',
        code: 'unauthorized_lock_mutation',
      });
    }
    existing.pids = [...new Set((pids || []).filter((p) => Number.isInteger(p) && p > 0))];
    this._persist();
  }

  markBlocked(workspaceId, runId, ownerToken, reason) {
    const existing = this.locks.get(workspaceId);
    if (!existing || existing.runId !== runId || existing.ownerToken !== ownerToken) {
      throw new PermissionDeniedError('Unauthorized lock block mutation rejected.', {
        provider: 'lock_manager',
        code: 'unauthorized_lock_mutation',
      });
    }
    existing.status = 'BLOCKED_UNVERIFIED';
    existing.terminationVerified = false;
    existing.recoveryRequired = true;
    existing.reason = String(reason || 'Process termination unverified.');
    this._persist();
    return structuredClone(existing);
  }

  releaseLock({ workspaceId, runId, ownerToken, forceReconcile = false }) {
    const existing = this.locks.get(workspaceId);
    if (!existing) return false;
    if (!forceReconcile) {
      if (existing.runId !== runId || existing.ownerToken !== ownerToken) {
        throw new PermissionDeniedError(
          'Unauthorized workspace lock release rejected (runId/ownerToken mismatch).',
          { provider: 'lock_manager', code: 'unauthorized_lock_release' },
        );
      }
      if (existing.status === 'BLOCKED_UNVERIFIED' || existing.terminationVerified === false) {
        throw new PermissionDeniedError(
          'Cannot release workspace lock while process termination is unverified.',
          { provider: 'lock_manager', code: 'termination_unverified' },
        );
      }
    }
    this.locks.delete(workspaceId);
    this._persist();
    return true;
  }
}
