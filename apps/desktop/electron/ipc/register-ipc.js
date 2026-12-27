import http from 'node:http';
import { z } from 'zod';
import { assertTrustedIpcSender } from '../security/window-security.js';
import {
  createDirectory,
  createTextFile,
  deleteEntry,
  listDirectory,
  readTextFile,
  renameEntry,
  saveTextFile,
  searchWorkspace,
} from '../../../../packages/core/workspace/file-ops.js';
import {
  getReadOnlyFileDiff,
  getReadOnlyGitStatus,
} from '../../../../packages/core/workspace/git-read-service.js';

const ApiRequestSchema = z.object({
  method: z.enum(['GET', 'POST', 'PATCH', 'DELETE']),
  path: z.string().regex(/^\/api\/[a-zA-Z0-9/_-]+$/),
  body: z.unknown().optional(),
  query: z.record(z.string(), z.string().max(200)).optional(),
});

const WindowControlSchema = z.object({
  action: z.enum(['minimize', 'maximize', 'unmaximize', 'toggle-maximize', 'close']),
});

const OpenPathSchema = z.object({ dirPath: z.string().min(1) });
const CreateProjectSchema = z.object({ folderName: z.string().min(1).max(120) });
const SaveTabsSchema = z.object({
  openTabs: z.array(z.string()).max(30),
  activeTab: z.string().nullable(),
});
const ListDirSchema = z.object({ relDir: z.string().default('.') });
const ReadFileSchema = z.object({
  relPath: z.string().min(1),
  allowRestrictedHumanRead: z.boolean().optional(),
});
const CreateFileSchema = z.object({
  relPath: z.string().min(1),
  content: z.string().default(''),
});
const CreateDirSchema = z.object({ relPath: z.string().min(1) });
const SaveFileSchema = z.object({
  relPath: z.string().min(1),
  content: z.string(),
  expectedMtimeMs: z.number().optional(),
  force: z.boolean().optional(),
});
const RenameSchema = z.object({
  oldRelPath: z.string().min(1),
  newRelPath: z.string().min(1),
});
const DeleteSchema = z.object({
  relPath: z.string().min(1),
  confirmed: z.boolean(),
});
const SearchSchema = z.object({
  query: z.string().max(200),
  mode: z.enum(['files', 'content']).default('content'),
});
const GitDiffSchema = z.object({ relPath: z.string().min(1) });

async function callBackend({ baseUrl, authToken, method, reqPath, body }) {
  const res = await fetch(`${baseUrl}${reqPath}`, {
    method,
    headers: {
      'x-nexus-auth': authToken,
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { raw: text };
  }
  if (!res.ok) {
    const err = new Error(json?.error?.message ?? `Backend request failed (${res.status})`);
    err.code = json?.error?.code ?? `http_${res.status}`;
    throw err;
  }
  return json;
}

export function startSseBridge({ baseUrl, authToken, getWindow }) {
  let destroyed = false;
  let activeReq = null;
  let reconnectTimer = null;

  const connect = () => {
    if (destroyed) return;
    const url = new URL(`${baseUrl}/api/events`);
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: url.port,
        path: url.pathname,
        method: 'GET',
        headers: { 'x-nexus-auth': authToken, Accept: 'text/event-stream' },
      },
      (res) => {
        let buffer = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          buffer += chunk;
          const blocks = buffer.split(/\r?\n\r?\n/);
          buffer = blocks.pop() ?? '';
          for (const block of blocks) {
            const dataLines = block
              .split(/\r?\n/)
              .filter((l) => l.startsWith('data:'))
              .map((l) => l.slice(5).trimStart());
            if (dataLines.length === 0) continue;
            try {
              const evt = JSON.parse(dataLines.join('\n'));
              const win = getWindow();
              if (win && !win.isDestroyed()) {
                win.webContents.send('nexus:event', evt);
              }
            } catch {
              // Ignore malformed SSE frame.
            }
          }
        });
        res.on('end', () => {
          if (!destroyed) {
            reconnectTimer = setTimeout(connect, 1500);
            reconnectTimer.unref?.();
          }
        });
      },
    );
    req.on('error', () => {
      if (!destroyed) {
        reconnectTimer = setTimeout(connect, 2000);
        reconnectTimer.unref?.();
      }
    });
    req.end();
    activeReq = req;
  };

  connect();

  return () => {
    destroyed = true;
    clearTimeout(reconnectTimer);
    try {
      activeReq?.destroy();
    } catch {
      // Ignore.
    }
  };
}

export function registerIpcHandlers({
  ipcMain,
  dialog,
  shell,
  getWindow,
  backend,
  workspaceService,
  fileWatcher,
  senderPolicy,
}) {
  const verify = (event) => assertTrustedIpcSender(event, senderPolicy);

  ipcMain.handle('nexus:app-info', async (event) => {
    verify(event);
    return callBackend({
      baseUrl: backend.baseUrl,
      authToken: backend.authToken,
      method: 'GET',
      reqPath: '/api/app/info',
    });
  });

  ipcMain.handle('nexus:backend-status', async (event) => {
    verify(event);
    return {
      connected: true,
      loopbackOnly: true,
      host: backend.host,
      port: backend.port,
    };
  });

  ipcMain.handle('nexus:api-request', async (event, rawInput) => {
    verify(event);
    const parsed = ApiRequestSchema.parse(rawInput);
    // Block sensitive execution, verification, cancellation, and approval resolution via generic bridge.
    if (
      /^\/api\/(tasks\/[^/]+\/start|runs\/[^/]+\/(verify|review|cancel|checkpoint)|approvals\/[^/]+\/resolve)/.test(
        parsed.path,
      )
    ) {
      const err = new Error(
        'Sensitive execution and approval operations require dedicated privileged IPC channels.',
      );
      err.code = 'privileged_ipc_required';
      throw err;
    }
    let reqPath = parsed.path;
    if (parsed.query && Object.keys(parsed.query).length > 0) {
      const qs = new URLSearchParams(parsed.query).toString();
      reqPath = `${reqPath}?${qs}`;
    }
    return callBackend({
      baseUrl: backend.baseUrl,
      authToken: backend.authToken,
      method: parsed.method,
      reqPath,
      body: parsed.body,
    });
  });

  ipcMain.handle('nexus:settings-get', async (event) => {
    verify(event);
    return callBackend({
      baseUrl: backend.baseUrl,
      authToken: backend.authToken,
      method: 'GET',
      reqPath: '/api/settings',
    });
  });

  ipcMain.handle('nexus:settings-patch', async (event, patch) => {
    verify(event);
    return callBackend({
      baseUrl: backend.baseUrl,
      authToken: backend.authToken,
      method: 'PATCH',
      reqPath: '/api/settings',
      body: patch,
    });
  });

  ipcMain.handle('nexus:dialog-open-dir', async (event) => {
    verify(event);
    const win = getWindow();
    const res = await dialog.showOpenDialog(win ?? undefined, {
      title: 'Select Approved Project Workspace',
      properties: ['openDirectory'],
    });
    if (res.canceled || res.filePaths.length === 0) {
      return { canceled: true, path: null };
    }
    return { canceled: false, path: res.filePaths[0] };
  });

  ipcMain.handle('nexus:window-control', async (event, rawInput) => {
    verify(event);
    const { action } = WindowControlSchema.parse(rawInput);
    const win = getWindow();
    if (!win || win.isDestroyed()) return { ok: false };
    switch (action) {
      case 'minimize':
        win.minimize();
        break;
      case 'maximize':
        win.maximize();
        break;
      case 'unmaximize':
        win.unmaximize();
        break;
      case 'toggle-maximize':
        if (win.isMaximized()) win.unmaximize();
        else win.maximize();
        break;
      case 'close':
        win.close();
        break;
    }
    return { ok: true, isMaximized: win.isMaximized() };
  });

  // --- Phase 4: Workspace & Safe File Operations ---

  const getWsState = () => {
    const active = workspaceService.getActiveWorkspace();
    const tabLayout = active ? workspaceService.getTabLayout(active.id) : { openTabs: [], activeTab: null };
    return {
      activeWorkspace: active,
      recentWorkspaces: workspaceService.getRecentWorkspaces(),
      tabLayout,
    };
  };

  ipcMain.handle('nexus:ws-get-state', async (event) => {
    verify(event);
    return getWsState();
  });

  ipcMain.handle('nexus:ws-open-dialog', async (event) => {
    verify(event);
    const win = getWindow();
    const res = await dialog.showOpenDialog(win ?? undefined, {
      title: 'Open Project Folder',
      properties: ['openDirectory'],
    });
    if (res.canceled || res.filePaths.length === 0) {
      return { canceled: true, ...getWsState() };
    }
    const ws = workspaceService.openWorkspace(res.filePaths[0]);
    await fileWatcher.start(ws.path);
    return { canceled: false, ...getWsState() };
  });

  ipcMain.handle('nexus:ws-open-path', async (event, rawInput) => {
    verify(event);
    const { dirPath } = OpenPathSchema.parse(rawInput);
    const ws = workspaceService.openWorkspace(dirPath);
    await fileWatcher.start(ws.path);
    return getWsState();
  });

  ipcMain.handle('nexus:ws-create-project', async (event, rawInput) => {
    verify(event);
    const { folderName } = CreateProjectSchema.parse(rawInput);
    const win = getWindow();
    const res = await dialog.showOpenDialog(win ?? undefined, {
      title: 'Select Parent Folder for New Empty Project',
      properties: ['openDirectory'],
    });
    if (res.canceled || res.filePaths.length === 0) {
      return { canceled: true, ...getWsState() };
    }
    const ws = workspaceService.createEmptyProject(res.filePaths[0], folderName);
    await fileWatcher.start(ws.path);
    return { canceled: false, ...getWsState() };
  });

  ipcMain.handle('nexus:ws-close', async (event) => {
    verify(event);
    await fileWatcher.stop();
    workspaceService.closeWorkspace();
    return getWsState();
  });

  ipcMain.handle('nexus:ws-save-tabs', async (event, rawInput) => {
    verify(event);
    const layout = SaveTabsSchema.parse(rawInput);
    const active = workspaceService.getActiveWorkspace();
    if (active) {
      workspaceService.saveTabLayout(active.id, layout);
    }
    return { ok: true };
  });

  ipcMain.handle('nexus:fs-list-dir', async (event, rawInput) => {
    verify(event);
    const { relDir } = ListDirSchema.parse(rawInput ?? {});
    const root = workspaceService.requireActiveRoot();
    return listDirectory(root, relDir);
  });

  ipcMain.handle('nexus:fs-read-file', async (event, rawInput) => {
    verify(event);
    const { relPath, allowRestrictedHumanRead } = ReadFileSchema.parse(rawInput);
    const root = workspaceService.requireActiveRoot();
    return readTextFile(root, relPath, { allowRestrictedHumanRead });
  });

  ipcMain.handle('nexus:fs-create-file', async (event, rawInput) => {
    verify(event);
    const { relPath, content } = CreateFileSchema.parse(rawInput);
    const root = workspaceService.requireActiveRoot();
    fileWatcher.suppressPath(relPath);
    return createTextFile(root, relPath, content);
  });

  ipcMain.handle('nexus:fs-create-dir', async (event, rawInput) => {
    verify(event);
    const { relPath } = CreateDirSchema.parse(rawInput);
    const root = workspaceService.requireActiveRoot();
    return createDirectory(root, relPath);
  });

  ipcMain.handle('nexus:fs-save-file', async (event, rawInput) => {
    verify(event);
    const { relPath, content, expectedMtimeMs, force } = SaveFileSchema.parse(rawInput);
    const root = workspaceService.requireActiveRoot();
    fileWatcher.suppressPath(relPath);
    return saveTextFile(root, relPath, content, { expectedMtimeMs, force });
  });

  ipcMain.handle('nexus:fs-rename', async (event, rawInput) => {
    verify(event);
    const { oldRelPath, newRelPath } = RenameSchema.parse(rawInput);
    const root = workspaceService.requireActiveRoot();
    fileWatcher.suppressPath(oldRelPath);
    fileWatcher.suppressPath(newRelPath);
    return renameEntry(root, oldRelPath, newRelPath);
  });

  ipcMain.handle('nexus:fs-delete', async (event, rawInput) => {
    verify(event);
    const { relPath, confirmed } = DeleteSchema.parse(rawInput);
    const root = workspaceService.requireActiveRoot();
    fileWatcher.suppressPath(relPath);
    return deleteEntry(root, relPath, {
      confirmed,
      trashFn: shell?.trashItem ? (abs) => shell.trashItem(abs) : undefined,
    });
  });

  ipcMain.handle('nexus:fs-search', async (event, rawInput) => {
    verify(event);
    const { query, mode } = SearchSchema.parse(rawInput);
    const root = workspaceService.requireActiveRoot();
    return searchWorkspace(root, query, { mode });
  });

  ipcMain.handle('nexus:git-status', async (event) => {
    verify(event);
    const root = workspaceService.requireActiveRoot();
    return getReadOnlyGitStatus(root);
  });

  ipcMain.handle('nexus:git-diff', async (event, rawInput) => {
    verify(event);
    const { relPath } = GitDiffSchema.parse(rawInput);
    const root = workspaceService.requireActiveRoot();
    return getReadOnlyFileDiff(root, relPath);
  });

  // Phase 6: Privileged task, approval, verification, review & cancellation channels
  const ResolveApprovalSchema = z.object({
    approvalId: z.string().min(1),
    decision: z.enum(['approve', 'deny']),
  });
  const TaskStartIpcSchema = z.object({
    taskId: z.string().min(1),
    approvalId: z.string().min(1),
    supervisorId: z.enum(['chatgpt', 'gemini', 'claude']).default('chatgpt'),
  });
  const RunVerifyIpcSchema = z.object({
    runId: z.string().min(1),
    approvalId: z.string().min(1),
  });
  const RunIdIpcSchema = z.object({ runId: z.string().min(1) });

  ipcMain.handle('nexus:approval-resolve', async (event, rawInput) => {
    verify(event);
    const { approvalId, decision } = ResolveApprovalSchema.parse(rawInput);
    let ownerConfirmed = false;
    let confirmationMethod = 'none';

    if (decision === 'approve') {
      const pending = backend.services.approvalService.getApproval(approvalId);
      if (!pending) {
        throw new Error(`Approval "${approvalId}" not found.`);
      }
      const win = getWindow?.();
      const res = await dialog.showMessageBox(win ?? undefined, {
        type: 'question',
        buttons: ['Deny', 'Approve'],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
        title: 'Nexus AI IDE — Owner Authorization Required',
        message: `Approve ${pending.action}?`,
        detail: [
          `Operation: ${pending.commandOrOperation}`,
          `Task: ${pending.taskId} (rev ${pending.planRevision})`,
          `Run: ${pending.runId ?? 'initial dispatch'}`,
          `Paths: ${(pending.affectedPaths || []).join(', ') || '.'}`,
          `Digest: ${pending.actionDigest.slice(0, 16)}...`,
        ].join('\n'),
      });
      if (res.response !== 1) {
        return backend.services.approvalService.resolveApproval(approvalId, {
          decision: 'deny',
          privilegedCaller: true,
          ownerConfirmed: false,
          confirmationMethod: 'native_dialog_denied',
        });
      }
      ownerConfirmed = true;
      confirmationMethod = 'native_dialog';
    }

    return backend.services.approvalService.resolveApproval(approvalId, {
      decision,
      privilegedCaller: true,
      ownerConfirmed,
      confirmationMethod,
    });
  });

  ipcMain.handle('nexus:task-start', async (event, rawInput) => {
    verify(event);
    const { taskId, approvalId, supervisorId } = TaskStartIpcSchema.parse(rawInput);
    const active = workspaceService.activeWorkspace;
    if (!active) {
      throw new Error('No active workspace open.');
    }
    const mode = backend.services.workflowEngine.getMode(active.id);
    if (mode === 'DISCUSSION' || mode === 'PAUSED' || mode === 'STOPPED') {
      throw new Error(`Cannot start task while workflow mode is ${mode}.`);
    }
    return backend.services.desktopTaskService.startAuthorizedTask({
      taskId,
      approvalId,
      workspaceId: active.id,
      supervisorId,
    });
  });

  ipcMain.handle('nexus:run-verify', async (event, rawInput) => {
    verify(event);
    const { runId, approvalId } = RunVerifyIpcSchema.parse(rawInput);
    const active = workspaceService.activeWorkspace;
    if (active) {
      const mode = backend.services.workflowEngine.getMode(active.id);
      if (mode === 'DISCUSSION' || mode === 'PAUSED' || mode === 'STOPPED') {
        throw new Error(`Cannot verify run while workflow mode is ${mode}.`);
      }
    }
    return backend.services.desktopTaskService.executeVerification({ runId, approvalId });
  });

  ipcMain.handle('nexus:run-review', async (event, rawInput) => {
    verify(event);
    const { runId } = RunIdIpcSchema.parse(rawInput);
    return backend.services.desktopTaskService.runSupervisorReview({ runId });
  });

  ipcMain.handle('nexus:run-cancel', async (event, rawInput) => {
    verify(event);
    const { runId } = RunIdIpcSchema.parse(rawInput);
    return backend.services.desktopTaskService.cancelRun(runId);
  });

  ipcMain.handle('nexus:run-checkpoint', async (event, rawInput) => {
    verify(event);
    const { runId, approvalId } = RunVerifyIpcSchema.parse(rawInput);
    return backend.services.desktopTaskService.createTaskCheckpoint({ runId, approvalId });
  });

  // Phase 7: Privileged Plan Activation & .nexus/ Project Memory Export
  const PlanApproveIpcSchema = z.object({
    planId: z.string().min(1),
    revision: z.number().int().min(1),
  });

  ipcMain.handle('nexus:plan-approve', async (event, rawInput) => {
    verify(event);
    const { planId, revision } = PlanApproveIpcSchema.parse(rawInput);
    const win = getWindow?.();
    const res = await dialog.showMessageBox(win ?? undefined, {
      type: 'question',
      buttons: ['Cancel', 'Approve Plan'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
      title: 'Nexus AI IDE — Approve Project Plan',
      message: `Approve and activate plan ${planId} (Revision ${revision})?`,
      detail: 'Approved revisions become immutable and materialize project tasks and dependencies.',
    });
    if (res.response !== 1) {
      throw new Error('Plan approval canceled by owner.');
    }
    return backend.services.planService.approvePlanRevision({
      planId,
      revision,
      privilegedCaller: true,
      ownerConfirmed: true,
    });
  });

  ipcMain.handle('nexus:memory-export', async (event) => {
    verify(event);
    const active = workspaceService.activeWorkspace;
    if (!active) {
      throw new Error('No active workspace open.');
    }
    const win = getWindow?.();
    const res = await dialog.showMessageBox(win ?? undefined, {
      type: 'question',
      buttons: ['Cancel', 'Export .nexus/'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
      title: 'Nexus AI IDE — Export Project Memory',
      message: `Export non-secret project memory into ${active.name}/.nexus/?`,
      detail: 'Credentials and private tokens are never exported.',
    });
    if (res.response !== 1) {
      throw new Error('Project memory export canceled by owner.');
    }
    return backend.services.memoryExportService.exportProjectMemory({
      projectId: active.id,
      workspaceRoot: active.path,
      privilegedCaller: true,
      ownerConfirmed: true,
    });
  });

  // Phase 8: Autonomous Multi-Task Workflow IPCs
  const WorkflowProjectSchema = z.object({
    projectId: z.string().min(1),
    supervisorProvider: z.string().optional(),
  });
  const WorkflowDispatchSchema = z.object({
    projectId: z.string().min(1),
    taskId: z.string().min(1),
    approvalId: z.string().min(1),
    supervisorProvider: z.string().optional(),
  });
  const WorkflowVerifyReviewSchema = z.object({
    projectId: z.string().min(1),
    runId: z.string().min(1),
    verificationApprovalId: z.string().min(1),
  });
  const WorkflowCancelSchema = z.object({
    projectId: z.string().min(1),
    runId: z.string().nullable().optional(),
  });

  ipcMain.handle('nexus:workflow-start', async (event, rawInput) => {
    verify(event);
    const { projectId, supervisorProvider } = WorkflowProjectSchema.parse(rawInput);
    const active = workspaceService.activeWorkspace;
    return backend.services.workflowEngine.startEligibleWorkflow(projectId, {
      supervisorProvider: supervisorProvider || 'chatgpt',
      workspacePath: active?.id === projectId ? active.path : undefined,
    });
  });

  ipcMain.handle('nexus:workflow-dispatch', async (event, rawInput) => {
    verify(event);
    const { projectId, taskId, approvalId, supervisorProvider } = WorkflowDispatchSchema.parse(rawInput);
    return backend.services.workflowEngine.executeApprovedTaskDispatch(projectId, {
      taskId,
      approvalId,
      supervisorProvider: supervisorProvider || 'chatgpt',
    });
  });

  ipcMain.handle('nexus:workflow-verify-review', async (event, rawInput) => {
    verify(event);
    const { projectId, runId, verificationApprovalId } = WorkflowVerifyReviewSchema.parse(rawInput);
    const active = workspaceService.activeWorkspace;
    return backend.services.workflowEngine.verifyAndReviewRun(projectId, {
      runId,
      verificationApprovalId,
      workspacePath: active?.id === projectId ? active.path : undefined,
    });
  });

  ipcMain.handle('nexus:workflow-cancel', async (event, rawInput) => {
    verify(event);
    const { projectId, runId } = WorkflowCancelSchema.parse(rawInput);
    return backend.services.workflowEngine.cancelWorkflow(projectId, runId ?? null);
  });

  const PhaseApproveSchema = z.object({
    projectId: z.string().min(1),
    phaseId: z.string().min(1),
  });

  ipcMain.handle('nexus:phase-approve', async (event, rawInput) => {
    verify(event);
    const { projectId, phaseId } = PhaseApproveSchema.parse(rawInput);
    const win = getWindow?.();
    const res = await dialog.showMessageBox(win ?? undefined, {
      type: 'question',
      buttons: ['Cancel', 'Approve Phase Gate'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
      title: 'Nexus AI IDE — Approve Phase Gate',
      message: `Approve phase gate "${phaseId}" and unlock the next phase?`,
      detail: 'Only approve after reviewing all verified tasks in this phase.',
    });
    if (res.response !== 1) {
      throw new Error('Phase gate approval canceled by owner.');
    }
    return backend.services.planService.approvePhaseGate({
      projectId,
      phaseId,
      privilegedCaller: true,
      ownerConfirmed: true,
    });
  });

  // Phase 10: Manual Terminal, Process Stop, Controlled Local Git & Safe Checkpoint Restore
  const TermCreateSchema = z.object({
    shell: z.enum(['powershell', 'cmd']).default('powershell'),
    name: z.string().max(60).optional(),
    cols: z.number().int().min(20).max(400).optional(),
    rows: z.number().int().min(5).max(200).optional(),
  });
  const TermWriteSchema = z.object({ termId: z.string().min(1), data: z.string().max(16384) });
  const TermResizeSchema = z.object({ termId: z.string().min(1), cols: z.number().int().min(20).max(400), rows: z.number().int().min(5).max(200) });
  const TermRenameSchema = z.object({ termId: z.string().min(1), name: z.string().min(1).max(60) });
  const TermIdSchema = z.object({ termId: z.string().min(1) });
  const ProcessStopSchema = z.object({ processRecordId: z.string().min(1) });
  const GitPathsSchema = z.object({ relPaths: z.array(z.string().min(1)).max(200) });
  const GitCommitSchema = z.object({ message: z.string().min(1).max(500) });
  const GitBranchSchema = z.object({ branchName: z.string().min(1).max(120) });
  const CheckpointCreateSchema = z.object({ type: z.string().optional(), label: z.string().max(120).optional() });
  const CheckpointRestoreSchema = z.object({
    checkpointId: z.string().min(1),
    selectedFiles: z.array(z.string()).nullable().optional(),
    unsavedPaths: z.array(z.string()).optional(),
  });

  ipcMain.handle('nexus:term-create', async (event, rawInput) => {
    verify(event);
    const active = workspaceService.activeWorkspace;
    if (!active) throw new Error('No active workspace open.');
    const input = TermCreateSchema.parse(rawInput ?? {});
    return backend.services.terminalService.createSession({
      workspaceRoot: active.path,
      projectId: active.id,
      workspaceId: active.id,
      ...input,
    });
  });

  ipcMain.handle('nexus:term-write', async (event, rawInput) => {
    verify(event);
    const { termId, data } = TermWriteSchema.parse(rawInput);
    return backend.services.terminalService.writeInput(termId, data);
  });

  ipcMain.handle('nexus:term-resize', async (event, rawInput) => {
    verify(event);
    const { termId, cols, rows } = TermResizeSchema.parse(rawInput);
    return backend.services.terminalService.resize(termId, cols, rows);
  });

  ipcMain.handle('nexus:term-rename', async (event, rawInput) => {
    verify(event);
    const { termId, name } = TermRenameSchema.parse(rawInput);
    return backend.services.terminalService.renameSession(termId, name);
  });

  ipcMain.handle('nexus:term-close', async (event, rawInput) => {
    verify(event);
    const { termId } = TermIdSchema.parse(rawInput);
    return backend.services.terminalService.closeSession(termId);
  });

  ipcMain.handle('nexus:process-stop', async (event, rawInput) => {
    verify(event);
    const { processRecordId } = ProcessStopSchema.parse(rawInput);
    return backend.services.processManager.stopProcess(processRecordId);
  });

  ipcMain.handle('nexus:git-init', async (event) => {
    verify(event);
    const active = workspaceService.activeWorkspace;
    if (!active) throw new Error('No active workspace open.');
    const win = getWindow?.();
    const res = await dialog.showMessageBox(win ?? undefined, {
      type: 'question',
      buttons: ['Cancel', 'Initialize Git'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
      title: 'Nexus AI IDE — Initialize Git Repository',
      message: `Initialize a local Git repository in ${active.name}?`,
    });
    if (res.response !== 1) throw new Error('Git init canceled by owner.');
    return backend.services.gitControlService.initRepo(active.path, { privilegedCaller: true, ownerConfirmed: true });
  });

  ipcMain.handle('nexus:git-stage', async (event, rawInput) => {
    verify(event);
    const active = workspaceService.activeWorkspace;
    if (!active) throw new Error('No active workspace open.');
    const { relPaths } = GitPathsSchema.parse(rawInput);
    return backend.services.gitControlService.stageFiles(active.path, relPaths);
  });

  ipcMain.handle('nexus:git-unstage', async (event, rawInput) => {
    verify(event);
    const active = workspaceService.activeWorkspace;
    if (!active) throw new Error('No active workspace open.');
    const { relPaths } = GitPathsSchema.parse(rawInput);
    return backend.services.gitControlService.unstageFiles(active.path, relPaths);
  });

  ipcMain.handle('nexus:git-commit', async (event, rawInput) => {
    verify(event);
    const active = workspaceService.activeWorkspace;
    if (!active) throw new Error('No active workspace open.');
    const { message } = GitCommitSchema.parse(rawInput);
    const win = getWindow?.();
    const res = await dialog.showMessageBox(win ?? undefined, {
      type: 'question',
      buttons: ['Cancel', 'Create Local Commit'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
      title: 'Nexus AI IDE — Create Local Git Commit',
      message: `Commit staged changes in ${active.name}?`,
      detail: `Message: ${message}`,
    });
    if (res.response !== 1) throw new Error('Git commit canceled by owner.');
    return backend.services.gitControlService.createLocalCommit(active.path, message, {
      privilegedCaller: true,
      ownerConfirmed: true,
    });
  });

  ipcMain.handle('nexus:git-branch', async (event, rawInput) => {
    verify(event);
    const active = workspaceService.activeWorkspace;
    if (!active) throw new Error('No active workspace open.');
    const { branchName } = GitBranchSchema.parse(rawInput);
    const win = getWindow?.();
    const res = await dialog.showMessageBox(win ?? undefined, {
      type: 'question',
      buttons: ['Cancel', 'Create Branch'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
      title: 'Nexus AI IDE — Create Local Branch',
      message: `Create and switch to local branch "${branchName}"?`,
    });
    if (res.response !== 1) throw new Error('Branch creation canceled by owner.');
    return backend.services.gitControlService.createLocalBranch(active.path, branchName, {
      privilegedCaller: true,
      ownerConfirmed: true,
    });
  });

  ipcMain.handle('nexus:checkpoint-create', async (event, rawInput) => {
    verify(event);
    const active = workspaceService.activeWorkspace;
    if (!active) throw new Error('No active workspace open.');
    const input = CheckpointCreateSchema.parse(rawInput ?? {});
    return backend.services.checkpointService.createCheckpoint({
      projectId: active.id,
      workspaceRoot: active.path,
      type: input.type || 'manual',
      label: input.label || null,
      ownerApproved: true,
    });
  });

  ipcMain.handle('nexus:checkpoint-restore', async (event, rawInput) => {
    verify(event);
    const active = workspaceService.activeWorkspace;
    if (!active) throw new Error('No active workspace open.');
    const { checkpointId, selectedFiles, unsavedPaths } = CheckpointRestoreSchema.parse(rawInput);
    const preview = backend.services.checkpointService.previewRestore(checkpointId, {
      projectId: active.id,
      workspaceRoot: active.path,
      unsavedPaths: unsavedPaths ?? [],
    });
    const win = getWindow?.();
    const res = await dialog.showMessageBox(win ?? undefined, {
      type: 'warning',
      buttons: ['Cancel', 'Restore Selected Files'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
      title: 'Nexus AI IDE — Restore Local Checkpoint',
      message: `Restore ${selectedFiles ? selectedFiles.length : preview.filesToChange.length} file(s) from "${preview.label}"?`,
      detail: `A safety backup will be created automatically. Unrelated new files (${preview.unrelatedUserChanges.length}) will be preserved.`,
    });
    if (res.response !== 1) throw new Error('Checkpoint restore canceled by owner.');
    return backend.services.checkpointService.applyRestore(checkpointId, {
      projectId: active.id,
      workspaceRoot: active.path,
      selectedFiles: selectedFiles ?? null,
      unsavedPaths: unsavedPaths ?? [],
      privilegedCaller: true,
      ownerConfirmed: true,
    });
  });

  // Phase 11: Immutable Execution Policy Approval (required for opt-in AUTONOMOUS mode)
  const PolicyApproveSchema = z.object({
    projectId: z.string().min(1),
    planRevision: z.number().int().min(1).default(1),
    maxTotalTasks: z.number().int().min(1).max(100).default(20),
    maxCorrections: z.number().int().min(1).max(3).default(3),
    phaseTransitionPolicy: z.enum(['require_owner_approval', 'auto_low_risk']).default('require_owner_approval'),
  });

  ipcMain.handle('nexus:policy-approve', async (event, rawInput) => {
    verify(event);
    const input = PolicyApproveSchema.parse(rawInput);
    const win = getWindow?.();
    const res = await dialog.showMessageBox(win ?? undefined, {
      type: 'question',
      buttons: ['Cancel', 'Approve Execution Policy'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
      title: 'Nexus AI IDE — Approve Autonomous Execution Policy',
      message: `Approve bounded Execution Policy for ${input.projectId} (Plan rev ${input.planRevision})?`,
      detail: `Max tasks: ${input.maxTotalTasks}, Max corrections/task: ${input.maxCorrections}, Phase policy: ${input.phaseTransitionPolicy}. Sensitive actions still require approval.`,
    });
    if (res.response !== 1) {
      throw new Error('Execution policy approval canceled by owner.');
    }
    return backend.services.policyService.approvePolicy({
      ...input,
      privilegedCaller: true,
      ownerConfirmed: true,
    });
  });
}
