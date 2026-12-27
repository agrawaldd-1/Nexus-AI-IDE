import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PermissionDeniedError } from '../../shared/errors.js';
import { canonicalizeWorkspaceRoot } from '../../shared/security/workspace-guard.js';

function getDefaultRegistryPath() {
  const base = process.env.LOCALAPPDATA || os.homedir();
  return path.join(base, 'NexusAIIDE', 'fixtures', 'trusted-fixtures.json');
}

/**
 * Reject symlinks, junctions, and reparse points along the target path.
 */
export function assertNoReparseOrSymlink(targetPath) {
  const resolved = path.resolve(targetPath);
  const stat = fs.lstatSync(resolved);
  if (stat.isSymbolicLink()) {
    throw new PermissionDeniedError(`Symlink or reparse point rejected: "${resolved}".`, {
      provider: 'fixture_registry',
      code: 'symlink_rejected',
    });
  }
  const real = fs.realpathSync.native(resolved);
  if (real.toLowerCase() !== resolved.toLowerCase()) {
    throw new PermissionDeniedError(
      `Canonical path mismatch (junction/reparse point rejected): "${resolved}".`,
      { provider: 'fixture_registry', code: 'reparse_point_rejected' },
    );
  }
  return real;
}

export function computeWorkspaceIdentity(realRoot) {
  return crypto.createHash('sha256').update(realRoot.toLowerCase()).digest('hex').slice(0, 16);
}

/**
 * Privileged registry for trusted disposable verification fixtures.
 * Never trusts arbitrary marker files (e.g., .nexus-disposable-fixture) or directory-name prefixes.
 */
export class FixtureRegistry {
  /**
   * @param {string} [registryPath]
   */
  constructor(registryPath = getDefaultRegistryPath()) {
    this.registryPath = path.resolve(registryPath);
    fs.mkdirSync(path.dirname(this.registryPath), { recursive: true });
    /** @type {Map<string, object>} */
    this.fixtures = new Map();
    this._load();
  }

  _load() {
    if (!fs.existsSync(this.registryPath)) return;
    try {
      const raw = JSON.parse(fs.readFileSync(this.registryPath, 'utf8'));
      for (const item of raw.fixtures ?? []) {
        if (item?.workspaceId && item?.realRoot) {
          this.fixtures.set(item.workspaceId, item);
        }
      }
    } catch {
      // Fail-closed: corrupted registry means zero trusted fixtures.
      this.fixtures.clear();
    }
  }

  _persist() {
    const payload = {
      schemaVersion: 1,
      fixtures: [...this.fixtures.values()],
    };
    const tmp = `${this.registryPath}.${crypto.randomUUID()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf8');
    fs.renameSync(tmp, this.registryPath);
  }

  registerFixture(workspaceRoot, { owner = 'nexus_app', purpose = 'verification_fixture' } = {}) {
    const safeRoot = canonicalizeWorkspaceRoot(workspaceRoot);
    const realRoot = assertNoReparseOrSymlink(safeRoot);
    const workspaceId = computeWorkspaceIdentity(realRoot);
    const entry = {
      workspaceId,
      realRoot,
      owner: String(owner),
      purpose: String(purpose),
      registeredAt: new Date().toISOString(),
    };
    this.fixtures.set(workspaceId, entry);
    this._persist();
    return structuredClone(entry);
  }

  unregisterFixture(workspaceRoot) {
    try {
      const realRoot = fs.realpathSync.native(path.resolve(workspaceRoot));
      const workspaceId = computeWorkspaceIdentity(realRoot);
      const removed = this.fixtures.delete(workspaceId);
      if (removed) this._persist();
      return removed;
    } catch {
      return false;
    }
  }

  isRegistered(workspaceRoot) {
    this._load();
    let realRoot;
    try {
      const safeRoot = canonicalizeWorkspaceRoot(workspaceRoot);
      realRoot = assertNoReparseOrSymlink(safeRoot);
    } catch {
      return false;
    }
    const workspaceId = computeWorkspaceIdentity(realRoot);
    const entry = this.fixtures.get(workspaceId);
    if (!entry) return false;
    return entry.realRoot.toLowerCase() === realRoot.toLowerCase();
  }

  listFixtures() {
    this._load();
    return structuredClone([...this.fixtures.values()]);
  }
}

export const defaultFixtureRegistry = new FixtureRegistry();
