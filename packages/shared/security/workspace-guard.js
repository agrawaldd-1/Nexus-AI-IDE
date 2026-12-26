import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WorkspaceBoundaryError } from '../errors.js';

const UNC_OR_DEVICE_PREFIX = /^(\\\\(?:\?|\.|[^\\]+\\)|\/\/)/;

const SECRET_FILE_PATTERNS = [
  /^\.env($|\.)/i,
  /\.pem$/i,
  /\.key$/i,
  /\.p12$/i,
  /\.pfx$/i,
  /^id_(?:rsa|dsa|ecdsa|ed25519)/i,
  /(^|[\\/])\.ssh([\\/]|$)/i,
  /^\.git-credentials$/i,
  /^\.npmrc$/i,
  /\.credentials$/i,
  /\.secret($|\.)/i,
  /\.dpapi$/i,
];

function isWindowsPathEqualOrInside(childPath, parentPath) {
  const normChild = path.resolve(childPath).toLowerCase();
  const normParent = path.resolve(parentPath).toLowerCase();
  if (normChild === normParent) return true;
  const withSep = normParent.endsWith(path.sep) ? normParent : normParent + path.sep;
  return normChild.startsWith(withSep);
}

/**
 * Reject UNC and Windows device paths.
 * @param {string} target
 */
export function assertNotUncOrDevicePath(target) {
  if (typeof target !== 'string' || target.trim().length === 0) {
    throw new WorkspaceBoundaryError('Path must be a non-empty string.');
  }
  if (UNC_OR_DEVICE_PREFIX.test(target)) {
    throw new WorkspaceBoundaryError(`UNC or device path is not allowed: ${target}`);
  }
  if (target.includes('\0')) {
    throw new WorkspaceBoundaryError('Path contains null byte.');
  }
}

/**
 * Canonicalize and validate an approved local workspace root.
 * Rejects filesystem roots, user home, Windows system dir, and UNC/device paths.
 * @param {string} dirPath
 * @returns {string}
 */
export function canonicalizeWorkspaceRoot(dirPath) {
  assertNotUncOrDevicePath(dirPath);
  const resolved = path.resolve(dirPath);

  let realRoot;
  try {
    realRoot = fs.realpathSync(resolved);
  } catch (err) {
    throw new WorkspaceBoundaryError(`Workspace directory does not exist or is inaccessible: ${resolved}`, {
      cause: err,
    });
  }

  assertNotUncOrDevicePath(realRoot);
  const stat = fs.statSync(realRoot);
  if (!stat.isDirectory()) {
    throw new WorkspaceBoundaryError(`Workspace path is not a directory: ${realRoot}`);
  }

  const parsed = path.parse(realRoot);
  if (realRoot.toLowerCase() === parsed.root.toLowerCase()) {
    throw new WorkspaceBoundaryError(`Filesystem root cannot be granted as a workspace: ${realRoot}`);
  }

  const forbiddenRoots = [os.homedir(), process.env.WINDIR, process.env.SystemRoot].filter(Boolean);
  for (const forbidden of forbiddenRoots) {
    if (realRoot.toLowerCase() === path.resolve(forbidden).toLowerCase()) {
      throw new WorkspaceBoundaryError(`Protected OS/profile directory cannot be granted as a workspace: ${realRoot}`);
    }
  }

  return realRoot;
}

/**
 * Resolve the nearest existing ancestor's realpath so symlinks/junctions
 * cannot escape even when the leaf file does not exist yet.
 * @param {string} absPath
 * @returns {string}
 */
function resolveRealPathWithMissingLeaf(absPath) {
  const missingSegments = [];
  let cursor = absPath;
  while (true) {
    if (fs.existsSync(cursor)) {
      const realCursor = fs.realpathSync(cursor);
      return missingSegments.length > 0
        ? path.join(realCursor, ...missingSegments.reverse())
        : realCursor;
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) return absPath;
    missingSegments.push(path.basename(cursor));
    cursor = parent;
  }
}

/**
 * Safely resolve targetPath inside an approved workspaceRoot.
 * Rejects path traversal, outside absolute paths, UNC/device paths,
 * and symlink/junction escapes.
 * @param {string} workspaceRoot
 * @param {string} targetPath
 * @returns {string}
 */
export function resolvePathInWorkspace(workspaceRoot, targetPath) {
  const realRoot = canonicalizeWorkspaceRoot(workspaceRoot);
  assertNotUncOrDevicePath(targetPath);

  const candidate = path.isAbsolute(targetPath)
    ? path.resolve(targetPath)
    : path.resolve(realRoot, targetPath);

  if (!isWindowsPathEqualOrInside(candidate, realRoot)) {
    throw new WorkspaceBoundaryError(
      `Path escapes approved workspace boundary: ${targetPath}`,
    );
  }

  const realCandidate = resolveRealPathWithMissingLeaf(candidate);
  assertNotUncOrDevicePath(realCandidate);

  if (!isWindowsPathEqualOrInside(realCandidate, realRoot)) {
    throw new WorkspaceBoundaryError(
      `Resolved real path (symlink/junction) escapes approved workspace boundary: ${targetPath}`,
    );
  }

  return realCandidate;
}

/**
 * Check whether a relative or absolute path matches the default secret deny-list.
 * @param {string} filePath
 * @returns {boolean}
 */
export function isSecretPath(filePath) {
  if (typeof filePath !== 'string' || filePath.length === 0) return false;
  const normalized = filePath.replace(/\\/g, '/');
  const segments = normalized.split('/').filter(Boolean);
  for (const seg of segments) {
    for (const pattern of SECRET_FILE_PATTERNS) {
      if (pattern.test(seg)) return true;
    }
  }
  for (const pattern of SECRET_FILE_PATTERNS) {
    if (pattern.test(normalized)) return true;
  }
  return false;
}

/**
 * Ensure a credential store directory is strictly outside a given workspace/repo.
 * @param {string} storeDir
 * @param {string} workspaceRoot
 */
export function assertOutsideWorkspace(storeDir, workspaceRoot) {
  assertNotUncOrDevicePath(storeDir);
  const resolvedStore = path.resolve(storeDir);
  const resolvedWorkspace = path.resolve(workspaceRoot);
  if (isWindowsPathEqualOrInside(resolvedStore, resolvedWorkspace)) {
    throw new WorkspaceBoundaryError(
      `Credential storage directory must be outside the repository/workspace: ${resolvedStore}`,
    );
  }
}

/**
 * Create a disposable, explicitly approved test workspace strictly outside
 * the repository, outside the shared system %TEMP% directory, and separate
 * from the DPAPI credential store (%LOCALAPPDATA%\NexusAIIDE\poc-auth).
 * @param {string} [namePrefix]
 * @returns {string}
 */
export function createApprovedDisposableWorkspace(namePrefix = 'phase2-demo') {
  const safePrefix = String(namePrefix).replace(/[^a-zA-Z0-9_-]/g, '-');
  const baseRoot = process.env.LOCALAPPDATA
    ? path.join(process.env.LOCALAPPDATA, 'NexusAIIDE', 'poc-workspaces')
    : path.join(os.homedir(), '.nexus-poc-workspaces');
  const workspaceDir = path.join(baseRoot, `${safePrefix}-${Date.now()}`);
  fs.mkdirSync(workspaceDir, { recursive: true });
  return canonicalizeWorkspaceRoot(workspaceDir);
}

/**
 * Create a sibling journal/state directory separate from the workspace and poc-auth.
 * @param {string} [namePrefix]
 * @returns {string}
 */
export function createPocStateDir(namePrefix = 'phase2-journal') {
  const safePrefix = String(namePrefix).replace(/[^a-zA-Z0-9_-]/g, '-');
  const baseRoot = process.env.LOCALAPPDATA
    ? path.join(process.env.LOCALAPPDATA, 'NexusAIIDE', 'poc-journals')
    : path.join(os.homedir(), '.nexus-poc-journals');
  const stateDir = path.join(baseRoot, `${safePrefix}-${Date.now()}`);
  fs.mkdirSync(stateDir, { recursive: true });
  return path.resolve(stateDir);
}
