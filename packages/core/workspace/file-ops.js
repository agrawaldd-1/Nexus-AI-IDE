import fs from 'node:fs';
import path from 'node:path';
import { WorkspaceBoundaryError } from '../../shared/errors.js';
import {
  canonicalizeWorkspaceRoot,
  isSecretPath,
  resolvePathInWorkspace,
} from '../../shared/security/workspace-guard.js';

export const IGNORED_DIRECTORIES = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  'out',
  '.cache',
  '.vite',
  '__pycache__',
  '.next',
  'target',
]);

const EXT_TO_LANGUAGE = {
  '.js': 'javascript',
  '.mjs': 'javascript',
  '.cjs': 'javascript',
  '.jsx': 'javascript',
  '.ts': 'typescript',
  '.mts': 'typescript',
  '.tsx': 'typescript',
  '.py': 'python',
  '.java': 'java',
  '.c': 'c',
  '.h': 'c',
  '.cpp': 'cpp',
  '.cc': 'cpp',
  '.hpp': 'cpp',
  '.cs': 'csharp',
  '.go': 'go',
  '.rs': 'rust',
  '.php': 'php',
  '.html': 'html',
  '.htm': 'html',
  '.css': 'css',
  '.scss': 'scss',
  '.json': 'json',
  '.md': 'markdown',
  '.markdown': 'markdown',
  '.sql': 'sql',
  '.yml': 'yaml',
  '.yaml': 'yaml',
  '.xml': 'xml',
  '.sh': 'shell',
  '.bash': 'shell',
  '.ps1': 'powershell',
};

export function detectLanguageFromPath(filePath) {
  const ext = path.extname(String(filePath)).toLowerCase();
  return EXT_TO_LANGUAGE[ext] ?? 'plaintext';
}

function toRelPosix(realRoot, absTarget) {
  return path.relative(realRoot, absTarget).replace(/\\/g, '/');
}

/**
 * Lazy-load immediate children of a directory inside workspaceRoot.
 * Never loads full tree into memory and blocks symlink escapes.
 */
export function listDirectory(workspaceRoot, relDir = '.', { maxEntries = 500 } = {}) {
  const realRoot = canonicalizeWorkspaceRoot(workspaceRoot);
  const absDir = relDir === '.' || relDir === ''
    ? realRoot
    : resolvePathInWorkspace(realRoot, relDir);

  const stat = fs.statSync(absDir);
  if (!stat.isDirectory()) {
    throw new WorkspaceBoundaryError(`Target is not a directory: ${relDir}`);
  }

  const dirents = fs.readdirSync(absDir, { withFileTypes: true });
  const entries = [];
  let truncated = false;

  for (const d of dirents) {
    if (entries.length >= maxEntries) {
      truncated = true;
      break;
    }
    const childAbs = path.join(absDir, d.name);
    const childRel = toRelPosix(realRoot, childAbs);
    const isSymlink = d.isSymbolicLink();

    // Verify symlinks cannot escape workspace.
    let escapesWorkspace = false;
    if (isSymlink) {
      try {
        resolvePathInWorkspace(realRoot, childRel);
      } catch {
        escapesWorkspace = true;
      }
    }
    if (escapesWorkspace) continue;

    const isDir = d.isDirectory();
    entries.push({
      name: d.name,
      path: childRel,
      isDirectory: isDir,
      isIgnored: isDir && IGNORED_DIRECTORIES.has(d.name),
      isSecret: isSecretPath(childRel),
      isSymlink,
    });
  }

  entries.sort((a, b) => {
    if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
    return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
  });

  return {
    path: relDir === '' ? '.' : toRelPosix(realRoot, absDir) || '.',
    entries,
    truncated,
  };
}

/**
 * Read a UTF-8 text file inside workspaceRoot with size, binary, and secret checks.
 */
export function readTextFile(
  workspaceRoot,
  relPath,
  { maxBytes = 1_048_576, allowRestrictedHumanRead = false } = {},
) {
  const realRoot = canonicalizeWorkspaceRoot(workspaceRoot);
  const absPath = resolvePathInWorkspace(realRoot, relPath);
  const normalizedRel = toRelPosix(realRoot, absPath);

  if (isSecretPath(normalizedRel) && !allowRestrictedHumanRead) {
    throw new WorkspaceBoundaryError(
      `Restricted sensitive file requires explicit human authorization: ${normalizedRel}`,
    );
  }

  const stat = fs.statSync(absPath);
  if (!stat.isFile()) {
    throw new WorkspaceBoundaryError(`Target is not a file: ${normalizedRel}`);
  }
  if (stat.size > maxBytes) {
    throw new WorkspaceBoundaryError(
      `File exceeds maximum readable size (${stat.size} > ${maxBytes} bytes): ${normalizedRel}`,
    );
  }

  const buf = fs.readFileSync(absPath);
  if (buf.includes(0)) {
    throw new WorkspaceBoundaryError(`Binary files cannot be opened in the text editor: ${normalizedRel}`);
  }

  return {
    path: normalizedRel,
    content: buf.toString('utf8'),
    mtimeMs: stat.mtimeMs,
    size: stat.size,
    language: detectLanguageFromPath(normalizedRel),
    restricted: isSecretPath(normalizedRel),
  };
}

/**
 * Create a new text file without silently overwriting an existing file.
 */
export function createTextFile(workspaceRoot, relPath, content = '') {
  const realRoot = canonicalizeWorkspaceRoot(workspaceRoot);
  const absPath = resolvePathInWorkspace(realRoot, relPath);
  const normalizedRel = toRelPosix(realRoot, absPath);

  if (fs.existsSync(absPath)) {
    throw new WorkspaceBoundaryError(`File already exists: ${normalizedRel}`);
  }
  fs.mkdirSync(path.dirname(absPath), { recursive: true });
  fs.writeFileSync(absPath, String(content), { encoding: 'utf8', flag: 'wx' });
  const stat = fs.statSync(absPath);
  return { path: normalizedRel, mtimeMs: stat.mtimeMs, language: detectLanguageFromPath(normalizedRel) };
}

/**
 * Create a new directory inside workspaceRoot.
 */
export function createDirectory(workspaceRoot, relPath) {
  const realRoot = canonicalizeWorkspaceRoot(workspaceRoot);
  const absPath = resolvePathInWorkspace(realRoot, relPath);
  const normalizedRel = toRelPosix(realRoot, absPath);

  if (fs.existsSync(absPath)) {
    throw new WorkspaceBoundaryError(`Directory already exists: ${normalizedRel}`);
  }
  fs.mkdirSync(absPath, { recursive: true });
  return { path: normalizedRel };
}

/**
 * Save text file with external modification conflict detection.
 */
export function saveTextFile(workspaceRoot, relPath, content, { expectedMtimeMs, force = false } = {}) {
  const realRoot = canonicalizeWorkspaceRoot(workspaceRoot);
  const absPath = resolvePathInWorkspace(realRoot, relPath);
  const normalizedRel = toRelPosix(realRoot, absPath);

  if (fs.existsSync(absPath)) {
    const currentStat = fs.statSync(absPath);
    if (
      !force &&
      typeof expectedMtimeMs === 'number' &&
      Math.abs(currentStat.mtimeMs - expectedMtimeMs) > 5
    ) {
      return {
        saved: false,
        conflict: true,
        path: normalizedRel,
        actualMtimeMs: currentStat.mtimeMs,
        diskContent: fs.readFileSync(absPath, 'utf8'),
      };
    }
  }

  fs.mkdirSync(path.dirname(absPath), { recursive: true });
  const tmpPath = `${absPath}.${Date.now()}.nexus-tmp`;
  fs.writeFileSync(tmpPath, String(content), 'utf8');
  fs.renameSync(tmpPath, absPath);
  const updatedStat = fs.statSync(absPath);
  return {
    saved: true,
    conflict: false,
    path: normalizedRel,
    mtimeMs: updatedStat.mtimeMs,
  };
}

/**
 * Rename a file or folder inside workspaceRoot without overwriting an existing destination.
 */
export function renameEntry(workspaceRoot, oldRelPath, newRelPath) {
  const realRoot = canonicalizeWorkspaceRoot(workspaceRoot);
  const oldAbs = resolvePathInWorkspace(realRoot, oldRelPath);
  const newAbs = resolvePathInWorkspace(realRoot, newRelPath);

  if (!fs.existsSync(oldAbs)) {
    throw new WorkspaceBoundaryError(`Source path does not exist: ${oldRelPath}`);
  }
  if (fs.existsSync(newAbs)) {
    throw new WorkspaceBoundaryError(`Destination already exists: ${newRelPath}`);
  }
  fs.mkdirSync(path.dirname(newAbs), { recursive: true });
  fs.renameSync(oldAbs, newAbs);
  return {
    oldPath: toRelPosix(realRoot, oldAbs),
    newPath: toRelPosix(realRoot, newAbs),
  };
}

/**
 * Delete a file or folder safely (prefers OS recycle bin via trashFn when provided).
 */
export async function deleteEntry(workspaceRoot, relPath, { confirmed = false, trashFn } = {}) {
  if (!confirmed) {
    throw new WorkspaceBoundaryError('Deletion requires explicit confirmation.');
  }
  const realRoot = canonicalizeWorkspaceRoot(workspaceRoot);
  const absPath = resolvePathInWorkspace(realRoot, relPath);
  if (absPath.toLowerCase() === realRoot.toLowerCase()) {
    throw new WorkspaceBoundaryError('Cannot delete the workspace root directory.');
  }
  if (!fs.existsSync(absPath)) {
    throw new WorkspaceBoundaryError(`Path does not exist: ${relPath}`);
  }

  if (typeof trashFn === 'function') {
    await trashFn(absPath);
    return { deleted: true, recoverable: true, path: toRelPosix(realRoot, absPath) };
  }
  fs.rmSync(absPath, { recursive: true, force: false });
  return { deleted: true, recoverable: false, path: toRelPosix(realRoot, absPath) };
}

/**
 * Bounded file-name and text content search inside workspaceRoot.
 * Skips ignored dirs, secret files, binary files, and symlink escapes.
 */
export function searchWorkspace(
  workspaceRoot,
  query,
  { mode = 'content', maxResults = 150, maxFileBytes = 524_288, abortSignal } = {},
) {
  const realRoot = canonicalizeWorkspaceRoot(workspaceRoot);
  const needle = String(query ?? '').trim().toLowerCase();
  if (!needle) return { results: [], truncated: false };

  const results = [];
  let truncated = false;
  const stack = [realRoot];

  while (stack.length > 0 && !truncated) {
    if (abortSignal?.aborted) break;
    const currentDir = stack.pop();
    let dirents;
    try {
      dirents = fs.readdirSync(currentDir, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const d of dirents) {
      if (abortSignal?.aborted) break;
      if (results.length >= maxResults) {
        truncated = true;
        break;
      }

      const absChild = path.join(currentDir, d.name);
      const relChild = toRelPosix(realRoot, absChild);

      if (d.isSymbolicLink()) {
        try {
          resolvePathInWorkspace(realRoot, relChild);
        } catch {
          continue;
        }
      }

      if (d.isDirectory()) {
        if (!IGNORED_DIRECTORIES.has(d.name)) {
          stack.push(absChild);
        }
        continue;
      }

      if (isSecretPath(relChild)) continue;

      if (mode === 'files') {
        if (relChild.toLowerCase().includes(needle)) {
          results.push({ path: relChild });
        }
        continue;
      }

      // Content search
      let stat;
      try {
        stat = fs.statSync(absChild);
      } catch {
        continue;
      }
      if (!stat.isFile() || stat.size > maxFileBytes) continue;

      let buf;
      try {
        buf = fs.readFileSync(absChild);
      } catch {
        continue;
      }
      if (buf.includes(0)) continue;

      const lines = buf.toString('utf8').split(/\r?\n/);
      for (let idx = 0; idx < lines.length; idx += 1) {
        if (lines[idx].toLowerCase().includes(needle)) {
          results.push({
            path: relChild,
            line: idx + 1,
            preview: lines[idx].trim().slice(0, 200),
          });
          if (results.length >= maxResults) {
            truncated = true;
            break;
          }
        }
      }
    }
  }

  return { results, truncated };
}
