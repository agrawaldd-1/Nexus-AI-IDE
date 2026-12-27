import { spawnSync } from 'node:child_process';
import { PermissionDeniedError, WorkspaceBoundaryError } from '../../shared/errors.js';
import {
  canonicalizeWorkspaceRoot,
  isSecretPath,
  resolvePathInWorkspace,
} from '../../shared/security/workspace-guard.js';

function runGit(cwd, args, { disableHooks = true, timeout = 10_000 } = {}) {
  const finalArgs = disableHooks ? ['-c', 'core.hooksPath=/dev/null', ...args] : args;
  return spawnSync('git', finalArgs, {
    cwd,
    shell: false,
    encoding: 'utf8',
    timeout,
    windowsHide: true,
  });
}

function normalizeRel(p) {
  return String(p).replace(/\\/g, '/').replace(/^\.\//, '');
}

/**
 * Phase 10 Controlled Local Git Service.
 * Uses argv-only subprocess execution, disables untrusted project hooks during automated operations,
 * excludes secret paths, and never runs push/pull/reset --hard/clean.
 */
export class GitControlService {
  detectGit() {
    const res = spawnSync('git', ['--version'], {
      shell: false,
      encoding: 'utf8',
      timeout: 5_000,
      windowsHide: true,
    });
    if (res.error || res.status !== 0) {
      return { installed: false, version: null };
    }
    return { installed: true, version: res.stdout.trim() };
  }

  getDetailedStatus(workspaceRoot) {
    const realRoot = canonicalizeWorkspaceRoot(workspaceRoot);
    const inside = runGit(realRoot, ['rev-parse', '--is-inside-work-tree']);
    if (inside.error || inside.status !== 0 || inside.stdout.trim() !== 'true') {
      return { isGitRepo: false, branch: null, staged: [], unstaged: [], untracked: [] };
    }

    const branchRes = runGit(realRoot, ['rev-parse', '--abbrev-ref', 'HEAD']);
    const branch = branchRes.status === 0 ? branchRes.stdout.trim() : 'HEAD';

    const statusRes = runGit(realRoot, ['status', '--porcelain=v1', '-z', '-uall']);
    if (statusRes.error || statusRes.status !== 0) {
      throw new Error('Failed to read git status.');
    }

    const staged = [];
    const unstaged = [];
    const untracked = [];
    const tokens = (statusRes.stdout ?? '').split('\0');
    for (let i = 0; i < tokens.length; i += 1) {
      const tok = tokens[i];
      if (!tok || tok.length < 4) continue;
      const x = tok[0];
      const y = tok[1];
      const rel = normalizeRel(tok.slice(3));
      if (x === 'R' || x === 'C') i += 1;
      if (!rel || isSecretPath(rel)) continue;

      if (x === '?' && y === '?') {
        untracked.push({ path: rel, status: 'untracked', code: '??' });
        continue;
      }
      if (x !== ' ') {
        staged.push({ path: rel, status: x === 'A' ? 'added' : x === 'D' ? 'deleted' : x === 'R' ? 'renamed' : 'modified', code: `${x}${y}` });
      }
      if (y !== ' ') {
        unstaged.push({ path: rel, status: y === 'D' ? 'deleted' : 'modified', code: `${x}${y}` });
      }
    }

    return { isGitRepo: true, branch, staged, unstaged, untracked };
  }

  initRepo(workspaceRoot, { privilegedCaller = false, ownerConfirmed = false } = {}) {
    if (!privilegedCaller || !ownerConfirmed) {
      throw new PermissionDeniedError('Git repository initialization requires owner confirmation.', {
        provider: 'git',
        code: 'owner_confirmation_required',
      });
    }
    const realRoot = canonicalizeWorkspaceRoot(workspaceRoot);
    const res = runGit(realRoot, ['init']);
    if (res.status !== 0) {
      throw new Error(res.stderr || 'git init failed.');
    }
    return this.getDetailedStatus(realRoot);
  }

  getBranches(workspaceRoot) {
    const realRoot = canonicalizeWorkspaceRoot(workspaceRoot);
    const res = runGit(realRoot, ['branch', '--format=%(refname:short)']);
    if (res.status !== 0) return [];
    return res.stdout
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
  }

  createLocalBranch(workspaceRoot, branchName, { privilegedCaller = false, ownerConfirmed = false } = {}) {
    if (!privilegedCaller || !ownerConfirmed) {
      throw new PermissionDeniedError('Creating a branch requires owner confirmation.', {
        provider: 'git',
        code: 'owner_confirmation_required',
      });
    }
    const clean = String(branchName || '').trim();
    if (!/^[a-zA-Z0-9._/-]+$/.test(clean) || clean.startsWith('-')) {
      throw new WorkspaceBoundaryError(`Invalid branch name: "${branchName}".`);
    }
    const realRoot = canonicalizeWorkspaceRoot(workspaceRoot);
    const res = runGit(realRoot, ['checkout', '-b', clean]);
    if (res.status !== 0) {
      throw new Error(res.stderr || 'Failed to create branch.');
    }
    return { branch: clean, branches: this.getBranches(realRoot) };
  }

  stageFiles(workspaceRoot, relPaths = []) {
    const realRoot = canonicalizeWorkspaceRoot(workspaceRoot);
    const safePaths = [];
    for (const p of relPaths) {
      const clean = normalizeRel(p);
      if (isSecretPath(clean)) {
        throw new WorkspaceBoundaryError(`Refusing to stage secret path: ${clean}`);
      }
      resolvePathInWorkspace(realRoot, clean);
      safePaths.push(clean);
    }
    if (safePaths.length === 0) return this.getDetailedStatus(realRoot);
    const res = runGit(realRoot, ['add', '--', ...safePaths]);
    if (res.status !== 0) {
      throw new Error(res.stderr || 'Failed to stage files.');
    }
    return this.getDetailedStatus(realRoot);
  }

  unstageFiles(workspaceRoot, relPaths = []) {
    const realRoot = canonicalizeWorkspaceRoot(workspaceRoot);
    const safePaths = relPaths.map((p) => {
      const clean = normalizeRel(p);
      resolvePathInWorkspace(realRoot, clean);
      return clean;
    });
    if (safePaths.length === 0) return this.getDetailedStatus(realRoot);
    const res = runGit(realRoot, ['reset', 'HEAD', '--', ...safePaths]);
    if (res.status !== 0) {
      throw new Error(res.stderr || 'Failed to unstage files.');
    }
    return this.getDetailedStatus(realRoot);
  }

  createLocalCommit(workspaceRoot, message, { privilegedCaller = false, ownerConfirmed = false } = {}) {
    if (!privilegedCaller || !ownerConfirmed) {
      throw new PermissionDeniedError('Creating a local commit requires owner confirmation.', {
        provider: 'git',
        code: 'owner_confirmation_required',
      });
    }
    const msg = String(message || '').trim();
    if (!msg) throw new Error('Commit message cannot be empty.');
    const realRoot = canonicalizeWorkspaceRoot(workspaceRoot);
    const res = runGit(realRoot, ['commit', '-m', msg]);
    if (res.status !== 0) {
      throw new Error(res.stderr || res.stdout || 'git commit failed.');
    }
    const shaRes = runGit(realRoot, ['rev-parse', 'HEAD']);
    return { sha: shaRes.stdout.trim(), message: msg };
  }

  getCommitHistory(workspaceRoot, limit = 20) {
    const realRoot = canonicalizeWorkspaceRoot(workspaceRoot);
    const res = runGit(realRoot, [
      'log',
      `-n`,
      String(Math.min(Math.max(1, Number(limit) || 20), 100)),
      '--format=%H%x1f%h%x1f%an%x1f%aI%x1f%s',
    ]);
    if (res.status !== 0) return [];
    return res.stdout
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => {
        const [sha, shortSha, author, date, subject] = line.split('\x1f');
        return { sha, shortSha, author, date, subject };
      });
  }
}
