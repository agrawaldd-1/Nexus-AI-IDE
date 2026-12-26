import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { WorkspaceBoundaryError } from '../../shared/errors.js';
import {
  assertNotUncOrDevicePath,
  canonicalizeWorkspaceRoot,
} from '../../shared/security/workspace-guard.js';

function computeWorkspaceId(realRoot) {
  return crypto.createHash('sha256').update(realRoot.toLowerCase()).digest('hex').slice(0, 12);
}

/**
 * Manages approved local workspace selection, creation, recent history,
 * and strict workspace boundary identity. Never runs repo scripts or `git init`.
 */
export class WorkspaceService {
  /**
   * @param {import('../persistence/app-state-store.js').AppStateStore} stateStore
   */
  constructor(stateStore) {
    this.stateStore = stateStore;
    this.activeWorkspace = null;
  }

  /**
   * Open an explicitly user-selected local directory as the active workspace.
   * @param {string} dirPath
   */
  openWorkspace(dirPath) {
    const realRoot = canonicalizeWorkspaceRoot(dirPath);
    const id = computeWorkspaceId(realRoot);
    const name = path.basename(realRoot) || realRoot;
    const now = new Date().toISOString();

    this.activeWorkspace = { id, name, path: realRoot, openedAt: now };

    this.stateStore.update((draft) => {
      const filtered = draft.recentWorkspaces.filter((w) => w.id !== id);
      draft.recentWorkspaces = [
        { id, name, path: realRoot, lastOpenedAt: now },
        ...filtered,
      ].slice(0, 12);
      draft.activeWorkspaceId = id;
    });

    return { ...this.activeWorkspace };
  }

  /**
   * Create a new empty project folder inside an approved parent directory.
   * Does not silently install dependencies or generate files.
   * @param {string} parentDir
   * @param {string} folderName
   */
  createEmptyProject(parentDir, folderName) {
    const safeParent = canonicalizeWorkspaceRoot(parentDir);
    assertNotUncOrDevicePath(folderName);
    const cleanName = String(folderName).trim();
    if (!cleanName || cleanName === '.' || cleanName === '..' || /[\\/:*?"<>|]/.test(cleanName)) {
      throw new WorkspaceBoundaryError(`Invalid project folder name: "${folderName}"`);
    }

    const targetDir = path.join(safeParent, cleanName);
    if (fs.existsSync(targetDir)) {
      throw new WorkspaceBoundaryError(`Destination folder already exists: "${cleanName}"`);
    }
    fs.mkdirSync(targetDir, { recursive: false });
    return this.openWorkspace(targetDir);
  }

  closeWorkspace() {
    this.activeWorkspace = null;
    this.stateStore.update((draft) => {
      draft.activeWorkspaceId = null;
    });
    return { closed: true };
  }

  getActiveWorkspace() {
    return this.activeWorkspace ? { ...this.activeWorkspace } : null;
  }

  requireActiveRoot() {
    if (!this.activeWorkspace?.path) {
      throw new WorkspaceBoundaryError('No active workspace is currently open.');
    }
    return canonicalizeWorkspaceRoot(this.activeWorkspace.path);
  }

  getRecentWorkspaces() {
    return this.stateStore.getState().recentWorkspaces;
  }

  getTabLayout(workspaceId) {
    const layouts = this.stateStore.getState().workspaceTabLayouts;
    return layouts[workspaceId] ?? { openTabs: [], activeTab: null };
  }

  saveTabLayout(workspaceId, layout) {
    this.stateStore.update((draft) => {
      draft.workspaceTabLayouts[workspaceId] = {
        openTabs: Array.isArray(layout.openTabs) ? layout.openTabs.slice(0, 30) : [],
        activeTab: typeof layout.activeTab === 'string' ? layout.activeTab : null,
      };
    });
  }
}
