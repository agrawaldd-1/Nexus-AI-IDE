import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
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
    if (norm === clean || norm.startsWith(`${clean}/`)) {
      return true;
    }
  }
  return false;
}

function parsePorcelainStatus(stdout) {
  const entries = [];
  const seen = new Set();
  for (const rawLine of stdout.split(/\r?\n/)) {
    if (!rawLine || rawLine.length < 4) continue;
    const statusCode = rawLine.slice(0, 2);
    let filePart = rawLine.slice(3).trim();
    if (filePart.includes(' -> ')) {
      filePart = filePart.split(' -> ').pop().trim();
    }
    if (filePart.startsWith('"') && filePart.endsWith('"')) {
      filePart = filePart.slice(1, -1);
    }
    if (!filePart) continue;
    const norm = normalizeRel(filePart);
    if (!seen.has(norm)) {
      seen.add(norm);
      entries.push({ path: norm, isUntracked: statusCode === '??' });
    }
  }
  return entries;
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

  const statusRes = spawnSync('git', ['status', '--porcelain', '-uall'], {
    cwd: safeRoot,
    shell: false,
    encoding: 'utf8',
    windowsHide: true,
  });
  const statusOut = statusRes.status === 0 ? statusRes.stdout : '';
  const allChanged = parsePorcelainStatus(statusOut);

  const actualChangedFiles = [];
  const trackedModifiedFiles = [];
  const untrackedNewFiles = [];
  const excludedSensitiveFiles = [];
  const outOfScopeChangedFiles = [];
  const safeTrackedForDiff = [];
  const fileSnippets = [];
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
      windowsHide: true,
    });
    if (diffRes.status === 0) {
      gitDiff = redactSensitiveText(diffRes.stdout.slice(0, maxTotalBytes));
    }
  }

  const safeStatusLines = statusOut
    .split(/\r?\n/)
    .filter((line) => {
      if (!line.trim()) return false;
      const rel = line.slice(3).trim();
      return !isSecretPath(rel);
    });

  return {
    workspaceRoot: safeRoot,
    gitStatus: redactSensitiveText(safeStatusLines.join('\n')),
    gitDiff,
    actualChangedFiles,
    trackedModifiedFiles,
    untrackedNewFiles,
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

  const addRes = spawnSync('git', ['add', '--', ...safeFiles], {
    cwd: safeRoot,
    shell: false,
    encoding: 'utf8',
    windowsHide: true,
  });
  if (addRes.status !== 0) {
    return { committed: false, sha: null, stagedFiles: [] };
  }

  const stagedCheck = spawnSync('git', ['diff', '--cached', '--name-only'], {
    cwd: safeRoot,
    shell: false,
    encoding: 'utf8',
    windowsHide: true,
  });
  if (stagedCheck.status !== 0 || !stagedCheck.stdout.trim()) {
    return { committed: false, sha: null, stagedFiles: [] };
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
