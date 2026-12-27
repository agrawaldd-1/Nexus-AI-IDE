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
  apiRequest: (method, path, body, query) => getBridge().apiRequest(method, path, body, query),
  getProvidersStatus: (includeUsage = false) =>
    getBridge().apiRequest('GET', '/api/providers', undefined, includeUsage ? { includeUsage: 'true' } : undefined),
  listProviderModels: (providerId) =>
    getBridge().apiRequest('GET', `/api/providers/${encodeURIComponent(providerId)}/models`),
  connectProvider: (providerId) =>
    getBridge().apiRequest('POST', `/api/providers/${encodeURIComponent(providerId)}/connect`),
  disconnectProvider: (providerId) =>
    getBridge().apiRequest('POST', `/api/providers/${encodeURIComponent(providerId)}/disconnect`),

  // Phase 5 Conversations & Streaming Discussion
  listConversations: (query) => getBridge().apiRequest('GET', '/api/conversations', undefined, query),
  createConversation: (payload) => getBridge().apiRequest('POST', '/api/conversations', payload),
  getConversation: (id) => getBridge().apiRequest('GET', `/api/conversations/${encodeURIComponent(id)}`),
  updateConversation: (id, patch) =>
    getBridge().apiRequest('PATCH', `/api/conversations/${encodeURIComponent(id)}`, patch),
  deleteConversation: (id) =>
    getBridge().apiRequest('DELETE', `/api/conversations/${encodeURIComponent(id)}`),
  sendChatMessage: (conversationId, payload) =>
    getBridge().apiRequest('POST', `/api/conversations/${encodeURIComponent(conversationId)}/messages`, payload),
  cancelChatRun: (runId) =>
    getBridge().apiRequest('POST', `/api/chat/runs/${encodeURIComponent(runId)}/cancel`),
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

  // Phase 6: Privileged task proposals, approvals, execution, verification, review & cancellation
  proposeTask: (payload) => getBridge().apiRequest('POST', '/api/tasks/propose', payload),
  getTask: (taskId) => getBridge().apiRequest('GET', `/api/tasks/${encodeURIComponent(taskId)}`),
  getRun: (runId) => getBridge().apiRequest('GET', `/api/runs/${encodeURIComponent(runId)}`),
  getRunEvidence: (runId) =>
    getBridge().apiRequest('GET', `/api/runs/${encodeURIComponent(runId)}/evidence`),
  listApprovals: (query) => getBridge().apiRequest('GET', '/api/approvals', undefined, query),
  resolveApproval: (approvalId, decision) => getBridge().resolveApproval(approvalId, decision),
  startAuthorizedTask: (taskId, approvalId, supervisorId) =>
    getBridge().startAuthorizedTask(taskId, approvalId, supervisorId),
  verifyRun: (runId, approvalId) => getBridge().verifyRun(runId, approvalId),
  reviewRun: (runId) => getBridge().reviewRun(runId),
  cancelTaskRun: (runId) => getBridge().cancelRun(runId),
  checkpointRun: (runId, approvalId) => getBridge().checkpointRun(runId, approvalId),

  // Phase 7: Projects, Plans, Dependencies, Memory & Exports
  getProjectPlan: (projectId) =>
    getBridge().apiRequest('GET', `/api/projects/${encodeURIComponent(projectId)}/plan`),
  proposeProjectPlan: (projectId, payload) =>
    getBridge().apiRequest('POST', `/api/projects/${encodeURIComponent(projectId)}/plans/propose`, payload),
  approvePlanRevision: (planId, revision) => getBridge().approvePlanRevision(planId, revision),
  getProjectMemory: (projectId, query) =>
    getBridge().apiRequest('GET', `/api/projects/${encodeURIComponent(projectId)}/memory`, undefined, query),
  exportProjectMemory: () => getBridge().exportProjectMemory(),

  // Phase 8: Autonomous Multi-Task Workflow & Queue
  getWorkflowState: (projectId) =>
    getBridge().apiRequest('GET', `/api/projects/${encodeURIComponent(projectId)}/workflow`),
  setWorkflowMode: (projectId, mode) =>
    getBridge().apiRequest('POST', `/api/projects/${encodeURIComponent(projectId)}/workflow/mode`, { mode }),
  stopWorkflowSafeBoundary: (projectId) =>
    getBridge().apiRequest('POST', `/api/projects/${encodeURIComponent(projectId)}/workflow/stop`, {}),
  acknowledgeWorkflowRecovery: (projectId, recoveryId) =>
    getBridge().apiRequest('POST', `/api/projects/${encodeURIComponent(projectId)}/workflow/acknowledge-recovery`, { recoveryId }),
  workflowStart: (projectId, supervisorProvider) =>
    getBridge().workflowStart(projectId, supervisorProvider),
  workflowDispatch: (projectId, taskId, approvalId, supervisorProvider) =>
    getBridge().workflowDispatch(projectId, taskId, approvalId, supervisorProvider),
  workflowVerifyAndReview: (projectId, runId, verificationApprovalId) =>
    getBridge().workflowVerifyAndReview(projectId, runId, verificationApprovalId),
  workflowCancel: (projectId, runId) =>
    getBridge().workflowCancel(projectId, runId),
  approvePhaseGate: (projectId, phaseId) =>
    getBridge().approvePhaseGate(projectId, phaseId),

  // Phase 9: Verification adapters, Gemini status, Supervisor safe-boundary switch
  getVerificationAdapters: () => getBridge().apiRequest('GET', '/api/verification/adapters'),
  getGeminiStatus: () => getBridge().apiRequest('GET', '/api/providers/gemini/status'),
  switchSupervisor: (projectId, supervisorId, secondaryReviewer) =>
    getBridge().apiRequest('POST', `/api/projects/${encodeURIComponent(projectId)}/supervisor/switch`, {
      supervisorId,
      secondaryReviewer,
    }),

  // Phase 10: Terminal, Process Manager, Local Git & Checkpoints
  getTerminalCapabilities: () => getBridge().apiRequest('GET', '/api/terminal/capabilities'),
  listTerminalSessions: (projectId) =>
    getBridge().apiRequest('GET', '/api/terminal/sessions', undefined, projectId ? { projectId } : undefined),
  getTerminalScrollback: (termId) =>
    getBridge().apiRequest('GET', `/api/terminal/sessions/${encodeURIComponent(termId)}/scrollback`),
  terminalCreate: (opts) => getBridge().terminalCreate(opts),
  terminalWrite: (termId, data) => getBridge().terminalWrite(termId, data),
  terminalResize: (termId, cols, rows) => getBridge().terminalResize(termId, cols, rows),
  terminalRename: (termId, name) => getBridge().terminalRename(termId, name),
  terminalClose: (termId) => getBridge().terminalClose(termId),
  listProcesses: (projectId) =>
    getBridge().apiRequest('GET', '/api/processes', undefined, projectId ? { projectId } : undefined),
  processStop: (processRecordId) => getBridge().processStop(processRecordId),
  getGitDetailedStatus: () => getBridge().apiRequest('GET', '/api/git/detailed-status'),
  getGitBranches: () => getBridge().apiRequest('GET', '/api/git/branches'),
  getGitHistory: (limit = 20) => getBridge().apiRequest('GET', '/api/git/history', undefined, { limit: String(limit) }),
  gitInit: () => getBridge().gitInit(),
  gitStage: (relPaths) => getBridge().gitStage(relPaths),
  gitUnstage: (relPaths) => getBridge().gitUnstage(relPaths),
  gitCommit: (message) => getBridge().gitCommit(message),
  gitCreateBranch: (branchName) => getBridge().gitCreateBranch(branchName),
  listCheckpoints: (projectId) =>
    getBridge().apiRequest('GET', '/api/checkpoints', undefined, projectId ? { projectId } : undefined),
  checkpointCreate: (opts) => getBridge().checkpointCreate(opts),
  checkpointPreviewRestore: (checkpointId, unsavedPaths = []) =>
    getBridge().apiRequest('POST', `/api/checkpoints/${encodeURIComponent(checkpointId)}/preview`, { unsavedPaths }),
  checkpointRestore: (opts) => getBridge().checkpointRestore(opts),

  // Phase 11: Execution Policy & Budgets
  getExecutionPolicy: (projectId) =>
    getBridge().apiRequest('GET', `/api/projects/${encodeURIComponent(projectId)}/policy`),
  getExecutionBudget: (projectId) =>
    getBridge().apiRequest('GET', `/api/projects/${encodeURIComponent(projectId)}/budgets`),
  approveExecutionPolicy: (opts) => getBridge().approveExecutionPolicy(opts),
};
