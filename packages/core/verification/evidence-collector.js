import crypto from 'node:crypto';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { ProviderError } from '../../shared/errors.js';
import { redactSensitiveText } from '../../shared/security/redaction.js';
import {
  canonicalizeWorkspaceRoot,
  isSecretPath,
  resolvePathInWorkspace,
} from '../../shared/security/workspace-guard.js';

function normalizeRel(p) {
  return String(p).replace(/\\/g, '/').replace(/^\.\//, '');
}

function isPathInsideAnyScope(relPath, scopes) {
  const norm = normalizeRel(relPath).toLowerCase();
  for (const raw of scopes) {
    const clean = normalizeRel(raw).replace(/\/+$/, '').toLowerCase();
    if (!clean) continue;
    if (clean === '.' || norm === clean || norm.startsWith(`${clean}/`)) {
      return true;
    }
  }
  return false;
}

/**
 * Parse NUL-delimited `git status --porcelain=v1 -z -uall` output safely.
 * Handles spaces, quotes, Unicode, and renames/copies without escaping bugs.
 * @param {string} stdout
 */
function parsePorcelainStatusZ(stdout) {
  const entries = [];
  const seen = new Set();
  const tokens = stdout.split('\0');
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (!token || token.length < 4) continue;
    const statusCode = token.slice(0, 2);
    const filePart = token.slice(3);
    if (!filePart) continue;
    // Renames ('R') and copies ('C') emit a second NUL-terminated source path.
    if (statusCode[0] === 'R' || statusCode[0] === 'C') {
      i += 1;
    }
    const norm = normalizeRel(filePart);
    if (!seen.has(norm)) {
      seen.add(norm);
      entries.push({ path: norm, isUntracked: statusCode === '??', statusCode });
    }
  }
  return entries;
}

/**
 * Parse NUL-delimited file list from `git diff --cached --name-only -z`.
 * @param {string} stdout
 */
function parseNulFileList(stdout) {
  return stdout
    .split('\0')
    .filter((s) => s.length > 0)
    .map(normalizeRel);
}

/**
 * Collect trustworthy local workspace evidence without relying on agent claims.
 * Excludes all sensitive/secret paths from diffs and file contents, and flags
 * any out-of-scope file modifications relative to TaskSpec.allowedPaths / forbiddenPaths.
 * @param {object} params
 * @param {string} params.workspaceRoot
 * @param {object} params.taskSpec
 * @param {Array<object>} [params.verificationResults]
 * @param {number} [params.maxFileBytes]
 * @param {number} [params.maxTotalBytes]
 */
export function collectWorkspaceEvidence({
  workspaceRoot,
  taskSpec,
  verificationResults = [],
  maxFileBytes = 32_768,
  maxTotalBytes = 131_072,
}) {
  const safeRoot = canonicalizeWorkspaceRoot(workspaceRoot);

  const statusRes = spawnSync('git', ['status', '--porcelain=v1', '-z', '-uall'], {
    cwd: safeRoot,
    shell: false,
    encoding: 'utf8',
    timeout: 15_000,
    windowsHide: true,
  });
  if (statusRes.error || statusRes.status !== 0) {
    throw new ProviderError(
      `Evidence collection failed (fail-closed): git status exited ${statusRes.status ?? 'error'}: ${redactSensitiveText(statusRes.stderr || statusRes.error?.message || '')}`,
      { provider: 'verification', code: 'evidence_collection_failed' },
    );
  }
  const allChanged = parsePorcelainStatusZ(statusRes.stdout ?? '');

  const actualChangedFiles = [];
  const trackedModifiedFiles = [];
  const untrackedNewFiles = [];
  const excludedSensitiveFiles = [];
  const outOfScopeChangedFiles = [];
  const safeTrackedForDiff = [];
  const fileSnippets = [];
  const fileHashes = {};
  let usedBytes = 0;

  const allowedPaths = Array.isArray(taskSpec?.allowedPaths) ? taskSpec.allowedPaths : [];
  const forbiddenPaths = Array.isArray(taskSpec?.forbiddenPaths)
    ? taskSpec.forbiddenPaths.filter((p) => p !== 'outside workspace')
    : ['.env', '.git/'];

  for (const entry of allChanged) {
    const rel = entry.path;
    if (isSecretPath(rel)) {
      excludedSensitiveFiles.push(rel);
      continue;
    }

    let safeAbs;
    try {
      safeAbs = resolvePathInWorkspace(safeRoot, rel);
    } catch {
      outOfScopeChangedFiles.push(rel);
      continue;
    }

    actualChangedFiles.push(rel);
    if (entry.isUntracked) {
      untrackedNewFiles.push(rel);
    } else {
      trackedModifiedFiles.push(rel);
    }
    safeTrackedForDiff.push(rel);

    const explicitlyForbidden =
      forbiddenPaths.length > 0 && isPathInsideAnyScope(rel, forbiddenPaths);
    const insideAllowed =
      allowedPaths.length === 0 || isPathInsideAnyScope(rel, allowedPaths);

    if (explicitlyForbidden || !insideAllowed) {
      outOfScopeChangedFiles.push(rel);
    }

    if (fs.existsSync(safeAbs) && fs.statSync(safeAbs).isFile()) {
      const stat = fs.statSync(safeAbs);
      if (stat.size <= 1_048_576) {
        const fullBuf = fs.readFileSync(safeAbs);
        fileHashes[rel] = crypto.createHash('sha256').update(fullBuf).digest('hex');
      } else {
        fileHashes[rel] = `oversize:${stat.size}:${stat.mtimeMs}`;
      }
    } else {
      fileHashes[rel] = 'deleted_or_missing';
    }

    if (fs.existsSync(safeAbs) && fs.statSync(safeAbs).isFile() && usedBytes < maxTotalBytes) {
      const stat = fs.statSync(safeAbs);
      if (stat.size <= maxFileBytes) {
        const buf = fs.readFileSync(safeAbs);
        // Skip binary files containing null bytes.
        if (!buf.includes(0)) {
          const text = redactSensitiveText(buf.toString('utf8'));
          if (usedBytes + text.length <= maxTotalBytes) {
            usedBytes += text.length;
            fileSnippets.push({ path: rel, content: text, truncated: false });
          }
        }
      } else {
        const text = redactSensitiveText(
          fs.readFileSync(safeAbs, 'utf8').slice(0, Math.min(maxFileBytes, maxTotalBytes - usedBytes)),
        );
        usedBytes += text.length;
        fileSnippets.push({ path: rel, content: text, truncated: true });
      }
    }
  }

  let gitDiff = '';
  if (safeTrackedForDiff.length > 0) {
    const diffRes = spawnSync('git', ['diff', '--', ...safeTrackedForDiff], {
      cwd: safeRoot,
      shell: false,
      encoding: 'utf8',
      timeout: 15_000,
      windowsHide: true,
    });
    if (diffRes.error || diffRes.status !== 0) {
      throw new ProviderError(
        `Evidence collection failed (fail-closed): git diff exited ${diffRes.status ?? 'error'}: ${redactSensitiveText(diffRes.stderr || diffRes.error?.message || '')}`,
        { provider: 'verification', code: 'evidence_collection_failed' },
      );
    }
    gitDiff = redactSensitiveText((diffRes.stdout ?? '').slice(0, maxTotalBytes));
  }

  const safeStatusLines = allChanged
    .filter((entry) => !isSecretPath(entry.path))
    .map((entry) => `${entry.statusCode} ${entry.path}`);

  const headRes = spawnSync('git', ['rev-parse', 'HEAD'], {
    cwd: safeRoot,
    shell: false,
    encoding: 'utf8',
    timeout: 5_000,
    windowsHide: true,
  });
  const headSha = headRes.status === 0 ? (headRes.stdout || '').trim() : 'no-head';

  const snapshotDigest = crypto
    .createHash('sha256')
    .update(
      JSON.stringify({
        headSha,
        gitStatus: safeStatusLines,
        fileHashes: Object.keys(fileHashes)
          .sort()
          .map((k) => [k, fileHashes[k]]),
      }),
    )
    .digest('hex');

  return {
    workspaceRoot: safeRoot,
    headSha,
    gitStatus: redactSensitiveText(safeStatusLines.join('\n')),
    gitDiff,
    actualChangedFiles,
    trackedModifiedFiles,
    untrackedNewFiles,
    fileHashes,
    snapshotDigest,
    fileSnippets,
    outOfScopeChangedFiles,
    excludedSensitiveFiles,
    verificationResults,
    collectedAt: new Date().toISOString(),
  };
}

/**
 * Create a safe local Git checkpoint commit containing ONLY explicitly listed,
 * non-secret files inside workspaceRoot (never `git add -A`, never pushes).
 * Gives the next sequential task a clean tracked baseline for accurate diffs.
 * @param {object} params
 * @param {string} params.workspaceRoot
 * @param {string} params.taskId
 * @param {string[]} params.filesToStage
 * @returns {{ committed: boolean, sha: string|null, stagedFiles: string[] }}
 */
export function createSafeLocalCheckpoint({ workspaceRoot, taskId, filesToStage = [] }) {
  const safeRoot = canonicalizeWorkspaceRoot(workspaceRoot);
  const safeFiles = [];
  for (const rawFile of filesToStage) {
    const rel = normalizeRel(rawFile);
    if (!rel || isSecretPath(rel)) continue;
    try {
      resolvePathInWorkspace(safeRoot, rel);
      safeFiles.push(rel);
    } catch {
      // Never stage files escaping workspace.
    }
  }
  if (safeFiles.length === 0) {
    return { committed: false, sha: null, stagedFiles: [] };
  }

  // 1. Inspect initial staged index — never silently unstage or include unrelated user changes.
  const preStagedRes = spawnSync('git', ['diff', '--cached', '--name-only', '-z'], {
    cwd: safeRoot,
    shell: false,
    encoding: 'utf8',
    timeout: 10_000,
    windowsHide: true,
  });
  if (preStagedRes.error || preStagedRes.status !== 0) {
    return {
      committed: false,
      sha: null,
      stagedFiles: [],
      reason: 'git_index_check_failed',
    };
  }
  const preStaged = parseNulFileList(preStagedRes.stdout ?? '');
  const safeSet = new Set(safeFiles.map((f) => f.toLowerCase()));
  const unrelatedPreStaged = preStaged.filter((f) => !safeSet.has(f.toLowerCase()));
  if (unrelatedPreStaged.length > 0) {
    return {
      committed: false,
      sha: null,
      stagedFiles: [],
      reason: 'unrelated_staged_changes',
      unrelatedPreStaged,
    };
  }

  const addRes = spawnSync('git', ['add', '--', ...safeFiles], {
    cwd: safeRoot,
    shell: false,
    encoding: 'utf8',
    windowsHide: true,
  });
  if (addRes.status !== 0) {
    return { committed: false, sha: null, stagedFiles: [] };
  }

  const stagedCheck = spawnSync('git', ['diff', '--cached', '--name-only', '-z'], {
    cwd: safeRoot,
    shell: false,
    encoding: 'utf8',
    windowsHide: true,
  });
  if (stagedCheck.status !== 0) {
    return { committed: false, sha: null, stagedFiles: [] };
  }
  const actualStaged = parseNulFileList(stagedCheck.stdout ?? '');
  if (actualStaged.length === 0) {
    return { committed: false, sha: null, stagedFiles: [] };
  }
  const unexpectedStaged = actualStaged.filter((f) => !safeSet.has(f.toLowerCase()));
  if (unexpectedStaged.length > 0) {
    return {
      committed: false,
      sha: null,
      stagedFiles: [],
      reason: 'unexpected_staged_files',
      unexpectedStaged,
    };
  }

  const commitMsg = `checkpoint(${String(taskId).replace(/[^a-zA-Z0-9._-]/g, '_')}): verified`;
  const commitRes = spawnSync('git', ['commit', '-m', commitMsg], {
    cwd: safeRoot,
    shell: false,
    encoding: 'utf8',
    windowsHide: true,
  });
  if (commitRes.status !== 0) {
    return { committed: false, sha: null, stagedFiles: [] };
  }

  const revRes = spawnSync('git', ['rev-parse', '--short', 'HEAD'], {
    cwd: safeRoot,
    shell: false,
    encoding: 'utf8',
    windowsHide: true,
  });
  return {
    committed: true,
    sha: revRes.status === 0 ? revRes.stdout.trim() : null,
    stagedFiles: safeFiles,
  };
}
