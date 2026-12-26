/**
 * Safe renderer client talking exclusively through the hardened preload bridge (`window.nexus`).
 */

function getBridge() {
  if (typeof window === 'undefined' || !window.nexus) {
    throw new Error('Nexus preload bridge is unavailable outside the Electron runtime.');
  }
  return window.nexus;
}

export const desktopApi = {
  isAvailable: () => typeof window !== 'undefined' && Boolean(window.nexus),
  getAppInfo: () => getBridge().getAppInfo(),
  getBackendStatus: () => getBridge().getBackendStatus(),
  apiRequest: (method, path, body) => getBridge().apiRequest(method, path, body),
  getProvidersStatus: () => getBridge().apiRequest('GET', '/api/providers/status'),
  getArchitecture: () => getBridge().apiRequest('GET', '/api/architecture'),
  getRuns: () => getBridge().apiRequest('GET', '/api/runs'),
  triggerMockRun: () => getBridge().apiRequest('POST', '/api/runs/mock'),
  getSettings: () => getBridge().getSettings(),
  updateSettings: (patch) => getBridge().updateSettings(patch),
  openDirectoryDialog: () => getBridge().openDirectoryDialog(),
  windowControl: (action) => getBridge().windowControl(action),
  subscribeEvents: (cb) => getBridge().subscribeEvents(cb),

  // Phase 4 Workspace, FS, and Git read-only operations
  workspaceGetState: () => getBridge().workspaceGetState(),
  workspaceOpenDialog: () => getBridge().workspaceOpenDialog(),
  workspaceOpenPath: (dirPath) => getBridge().workspaceOpenPath(dirPath),
  workspaceCreateProject: (folderName) => getBridge().workspaceCreateProject(folderName),
  workspaceClose: () => getBridge().workspaceClose(),
  workspaceSaveTabs: (layout) => getBridge().workspaceSaveTabs(layout),

  fsListDirectory: (relDir) => getBridge().fsListDirectory(relDir),
  fsReadTextFile: (relPath, opts) => getBridge().fsReadTextFile(relPath, opts),
  fsCreateTextFile: (relPath, content) => getBridge().fsCreateTextFile(relPath, content),
  fsCreateDirectory: (relPath) => getBridge().fsCreateDirectory(relPath),
  fsSaveTextFile: (relPath, content, opts) => getBridge().fsSaveTextFile(relPath, content, opts),
  fsRenameEntry: (oldRelPath, newRelPath) => getBridge().fsRenameEntry(oldRelPath, newRelPath),
  fsDeleteEntry: (relPath, confirmed) => getBridge().fsDeleteEntry(relPath, confirmed),
  fsSearchWorkspace: (query, mode) => getBridge().fsSearchWorkspace(query, mode),

  gitGetStatus: () => getBridge().gitGetStatus(),
  gitGetFileDiff: (relPath) => getBridge().gitGetFileDiff(relPath),
};
