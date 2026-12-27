const { contextBridge, ipcRenderer } = require('electron');

/**
 * Hardened preload bridge: exposes only explicit, bounded named operations.
 * Never exposes ipcRenderer, Node APIs, or backend auth tokens.
 */
contextBridge.exposeInMainWorld('nexus', {
  getAppInfo: () => ipcRenderer.invoke('nexus:app-info'),
  getBackendStatus: () => ipcRenderer.invoke('nexus:backend-status'),
  apiRequest: (method, path, body, query) =>
    ipcRenderer.invoke('nexus:api-request', { method, path, body, query }),
  getSettings: () => ipcRenderer.invoke('nexus:settings-get'),
  updateSettings: (patch) => ipcRenderer.invoke('nexus:settings-patch', patch),
  openDirectoryDialog: () => ipcRenderer.invoke('nexus:dialog-open-dir'),
  windowControl: (action) => ipcRenderer.invoke('nexus:window-control', { action }),
  subscribeEvents: (callback) => {
    if (typeof callback !== 'function') {
      throw new TypeError('subscribeEvents requires a callback function.');
    }
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('nexus:event', listener);
    return () => ipcRenderer.removeListener('nexus:event', listener);
  },

  // Phase 4: Narrow validated workspace & file operations
  workspaceGetState: () => ipcRenderer.invoke('nexus:ws-get-state'),
  workspaceOpenDialog: () => ipcRenderer.invoke('nexus:ws-open-dialog'),
  workspaceOpenPath: (dirPath) => ipcRenderer.invoke('nexus:ws-open-path', { dirPath }),
  workspaceCreateProject: (folderName) =>
    ipcRenderer.invoke('nexus:ws-create-project', { folderName }),
  workspaceClose: () => ipcRenderer.invoke('nexus:ws-close'),
  workspaceSaveTabs: (layout) => ipcRenderer.invoke('nexus:ws-save-tabs', layout),

  fsListDirectory: (relDir) => ipcRenderer.invoke('nexus:fs-list-dir', { relDir }),
  fsReadTextFile: (relPath, opts) =>
    ipcRenderer.invoke('nexus:fs-read-file', { relPath, ...(opts ?? {}) }),
  fsCreateTextFile: (relPath, content) =>
    ipcRenderer.invoke('nexus:fs-create-file', { relPath, content }),
  fsCreateDirectory: (relPath) => ipcRenderer.invoke('nexus:fs-create-dir', { relPath }),
  fsSaveTextFile: (relPath, content, opts) =>
    ipcRenderer.invoke('nexus:fs-save-file', { relPath, content, ...(opts ?? {}) }),
  fsRenameEntry: (oldRelPath, newRelPath) =>
    ipcRenderer.invoke('nexus:fs-rename', { oldRelPath, newRelPath }),
  fsDeleteEntry: (relPath, confirmed) =>
    ipcRenderer.invoke('nexus:fs-delete', { relPath, confirmed }),
  fsSearchWorkspace: (query, mode) =>
    ipcRenderer.invoke('nexus:fs-search', { query, mode }),

  gitGetStatus: () => ipcRenderer.invoke('nexus:git-status'),
  gitGetFileDiff: (relPath) => ipcRenderer.invoke('nexus:git-diff', { relPath }),

  // Phase 6: Privileged task execution, approval resolution, verification & cancellation
  resolveApproval: (approvalId, decision) =>
    ipcRenderer.invoke('nexus:approval-resolve', { approvalId, decision }),
  startAuthorizedTask: (taskId, approvalId, supervisorId) =>
    ipcRenderer.invoke('nexus:task-start', { taskId, approvalId, supervisorId }),
  verifyRun: (runId, approvalId) =>
    ipcRenderer.invoke('nexus:run-verify', { runId, approvalId }),
  reviewRun: (runId) => ipcRenderer.invoke('nexus:run-review', { runId }),
  cancelRun: (runId) => ipcRenderer.invoke('nexus:run-cancel', { runId }),
  checkpointRun: (runId, approvalId) =>
    ipcRenderer.invoke('nexus:run-checkpoint', { runId, approvalId }),

  // Phase 7: Plan approval & .nexus/ memory export
  approvePlanRevision: (planId, revision) =>
    ipcRenderer.invoke('nexus:plan-approve', { planId, revision }),
  exportProjectMemory: () => ipcRenderer.invoke('nexus:memory-export'),

  // Phase 8: Autonomous Multi-Task Workflow
  workflowStart: (projectId, supervisorProvider) =>
    ipcRenderer.invoke('nexus:workflow-start', { projectId, supervisorProvider }),
  workflowDispatch: (projectId, taskId, approvalId, supervisorProvider) =>
    ipcRenderer.invoke('nexus:workflow-dispatch', { projectId, taskId, approvalId, supervisorProvider }),
  workflowVerifyAndReview: (projectId, runId, verificationApprovalId) =>
    ipcRenderer.invoke('nexus:workflow-verify-review', { projectId, runId, verificationApprovalId }),
  workflowCancel: (projectId, runId) =>
    ipcRenderer.invoke('nexus:workflow-cancel', { projectId, runId }),
  approvePhaseGate: (projectId, phaseId) =>
    ipcRenderer.invoke('nexus:phase-approve', { projectId, phaseId }),

  // Phase 10: Integrated Terminal, Process Control, Local Git & Checkpoints
  terminalCreate: (opts) => ipcRenderer.invoke('nexus:term-create', opts),
  terminalWrite: (termId, data) => ipcRenderer.invoke('nexus:term-write', { termId, data }),
  terminalResize: (termId, cols, rows) => ipcRenderer.invoke('nexus:term-resize', { termId, cols, rows }),
  terminalRename: (termId, name) => ipcRenderer.invoke('nexus:term-rename', { termId, name }),
  terminalClose: (termId) => ipcRenderer.invoke('nexus:term-close', { termId }),
  processStop: (processRecordId) => ipcRenderer.invoke('nexus:process-stop', { processRecordId }),
  gitInit: () => ipcRenderer.invoke('nexus:git-init'),
  gitStage: (relPaths) => ipcRenderer.invoke('nexus:git-stage', { relPaths }),
  gitUnstage: (relPaths) => ipcRenderer.invoke('nexus:git-unstage', { relPaths }),
  gitCommit: (message) => ipcRenderer.invoke('nexus:git-commit', { message }),
  gitCreateBranch: (branchName) => ipcRenderer.invoke('nexus:git-branch', { branchName }),
  checkpointCreate: (opts) => ipcRenderer.invoke('nexus:checkpoint-create', opts),
  checkpointRestore: (opts) => ipcRenderer.invoke('nexus:checkpoint-restore', opts),

  // Phase 11: Execution Policy Approval
  approveExecutionPolicy: (opts) => ipcRenderer.invoke('nexus:policy-approve', opts),
});
