import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { WorkspaceBoundaryError } from '../../shared/errors.js';
import {
  canonicalizeWorkspaceRoot,
  isSecretPath,
  resolvePathInWorkspace,
} from '../../shared/security/workspace-guard.js';
import { detectLanguageFromPath } from './file-ops.js';

function normalizeRel(p) {
  return String(p).replace(/\\/g, '/').replace(/^\.\//, '');
}

/**
 * Read-only local Git inspection for Phase 4 Changes & Diff view.
 * Never initializes Git, stages, commits, or pushes.
 * @param {string} workspaceRoot
 */
export function getReadOnlyGitStatus(workspaceRoot) {
  const realRoot = canonicalizeWorkspaceRoot(workspaceRoot);
  const inside = spawnSync('git', ['rev-parse', '--is-inside-work-tree'], {
    cwd: realRoot,
    shell: false,
    encoding: 'utf8',
    timeout: 5_000,
    windowsHide: true,
  });
  if (inside.error || inside.status !== 0 || inside.stdout.trim() !== 'true') {
    return { isGitRepo: false, branch: null, changes: [] };
  }

  const branchRes = spawnSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
    cwd: realRoot,
    shell: false,
    encoding: 'utf8',
    timeout: 5_000,
    windowsHide: true,
  });
  const branch = branchRes.status === 0 ? branchRes.stdout.trim() : 'HEAD';

  const statusRes = spawnSync('git', ['status', '--porcelain=v1', '-z', '-uall'], {
    cwd: realRoot,
    shell: false,
    encoding: 'utf8',
    timeout: 10_000,
    windowsHide: true,
  });
  if (statusRes.error || statusRes.status !== 0) {
    return { isGitRepo: true, branch, changes: [], error: 'Failed to read git status.' };
  }

  const tokens = (statusRes.stdout ?? '').split('\0');
  const changes = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i];
    if (!tok || tok.length < 4) continue;
    const code = tok.slice(0, 2);
    const rel = normalizeRel(tok.slice(3));
    if (code[0] === 'R' || code[0] === 'C') i += 1;
    if (!rel || isSecretPath(rel)) continue;

    let label = 'modified';
    if (code === '??') label = 'untracked';
    else if (code.includes('A')) label = 'added';
    else if (code.includes('D')) label = 'deleted';
    else if (code.includes('R')) label = 'renamed';

    changes.push({ path: rel, status: label, code });
  }

  return { isGitRepo: true, branch, changes };
}

/**
 * Return HEAD original content vs current disk content for Monaco DiffEditor.
 * Rejects secret files and outside-workspace paths.
 */
export function getReadOnlyFileDiff(workspaceRoot, relPath) {
  const realRoot = canonicalizeWorkspaceRoot(workspaceRoot);
  const absPath = resolvePathInWorkspace(realRoot, relPath);
  const cleanRel = normalizeRel(relPath);

  if (isSecretPath(cleanRel)) {
    throw new WorkspaceBoundaryError(`Restricted file cannot be diffed: ${cleanRel}`);
  }

  const headRes = spawnSync('git', ['show', `HEAD:${cleanRel}`], {
    cwd: realRoot,
    shell: false,
    encoding: 'utf8',
    timeout: 8_000,
    windowsHide: true,
  });
  const originalContent = headRes.status === 0 ? headRes.stdout : '';

  let modifiedContent = '';
  if (fs.existsSync(absPath) && fs.statSync(absPath).isFile()) {
    const buf = fs.readFileSync(absPath);
    if (buf.includes(0)) {
      throw new WorkspaceBoundaryError(`Binary files cannot be diffed: ${cleanRel}`);
    }
    modifiedContent = buf.toString('utf8');
  }

  return {
    path: cleanRel,
    language: detectLanguageFromPath(cleanRel),
    originalContent,
    modifiedContent,
  };
}
