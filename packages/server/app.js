import express from 'express';
import { getSecurityAuditStatus } from '../core/security/security-audit-service.js';
import {
  CreateConversationSchema,
  ProposeTaskSchema,
  SendMessageSchema,
  StartTaskSchema,
  UpdateConversationSchema,
  VerifyRunSchema,
} from './schemas/api-schemas.js';
import {
  createAuthMiddleware,
  createHostGuard,
  createOriginGuard,
  sanitizedErrorHandler,
} from './middleware/security.js';
import { SseEventHub } from './services/event-hub.js';
import { createBackendServices } from './services/backend-services.js';

/**
 * Create the modular Express.js application without binding a port
 * so integration tests can mount or test it deterministically.
 * @param {object} opts
 * @param {string} opts.authToken
 * @param {string[]} [opts.allowedOrigins]
 * @param {string[]} [opts.allowedHosts]
 * @param {object} [opts.providerDeps]
 * @param {string} [opts.appVersion]
 */
export function createApp(opts) {
  if (!opts?.authToken || typeof opts.authToken !== 'string' || opts.authToken.length < 16) {
    throw new Error('Express backend requires a strong per-launch authToken.');
  }

  const app = express();
  const eventHub = new SseEventHub();
  const services = createBackendServices({
    eventHub,
    providerDeps: opts.providerDeps,
    stateStore: opts.stateStore,
    workspaceService: opts.workspaceService,
    conversationStore: opts.conversationStore,
    db: opts.db,
    dbPath: opts.dbPath,
    skipLegacyMigration: opts.skipLegacyMigration,
    runsDir: opts.runsDir,
  });

  app.disable('x-powered-by');
  app.use(createHostGuard(opts.allowedHosts ?? ['127.0.0.1']));
  app.use(createOriginGuard(opts.allowedOrigins ?? []));
  app.use(express.json({ limit: '64kb' }));

  // Unauthenticated health probe (returns minimal liveness only).
  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, service: 'nexus-backend', loopbackOnly: true });
  });

  // All remaining /api routes require per-launch cryptographic local auth.
  const requireAuth = createAuthMiddleware(opts.authToken);
  app.use('/api', requireAuth);

  app.get('/api/app/info', (_req, res) => {
    res.json({
      name: 'Nexus AI IDE',
      version: opts.appVersion ?? '0.2.0-beta.1',
      phase: 'phase-14',
      capabilities: {
        mockRuns: true,
        liveWorkspaceEditor: true,
        liveChat: true,
        liveDeveloperExecution: false,
      },
    });
  });

  app.get('/api/providers/status', async (req, res, next) => {
    try {
      const includeAgyUsage = req.query?.includeUsage === 'true';
      res.json(await services.getProvidersStatus({ includeAgyUsage }));
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/providers', async (req, res, next) => {
    try {
      const includeAgyUsage = req.query?.includeUsage === 'true';
      res.json(await services.getProvidersStatus({ includeAgyUsage }));
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/providers/:providerId/models', async (req, res, next) => {
    try {
      const models = await services.providerManager.listModels(req.params.providerId);
      res.json({ providerId: req.params.providerId, models });
    } catch (err) {
      if (err?.code === 'provider_unavailable' || err?.code === 'model_discovery_unsupported') {
        err.status = 400;
      } else if (err?.httpStatus) {
        err.status = err.httpStatus;
      }
      next(err);
    }
  });

  app.post('/api/providers/:providerId/connect', async (req, res, next) => {
    try {
      const result = await services.providerManager.connectProvider(req.params.providerId);
      const updated = await services.getProvidersStatus();
      eventHub.publish('PROVIDER_STATUS_CHANGED', { providerId: req.params.providerId });
      res.json({ result, ...updated });
    } catch (err) {
      if (err?.code === 'provider_unavailable') err.status = 400;
      next(err);
    }
  });

  app.post('/api/providers/:providerId/disconnect', async (req, res, next) => {
    try {
      const result = await services.providerManager.disconnectProvider(req.params.providerId);
      const updated = await services.getProvidersStatus();
      eventHub.publish('PROVIDER_STATUS_CHANGED', { providerId: req.params.providerId });
      res.json({ result, ...updated });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/conversations', (req, res) => {
    const workspaceId = typeof req.query?.workspaceId === 'string' ? req.query.workspaceId : undefined;
    const search = typeof req.query?.search === 'string' ? req.query.search : undefined;
    res.json({
      conversations: services.conversationStore.listConversations({ workspaceId, search }),
    });
  });

  app.post('/api/conversations', (req, res, next) => {
    try {
      const data = CreateConversationSchema.parse(req.body ?? {});
      const created = services.conversationStore.createConversation(data);
      res.status(201).json({ conversation: created });
    } catch (err) {
      if (err?.name === 'ZodError') {
        err.status = 400;
        err.code = 'invalid_conversation_payload';
      }
      next(err);
    }
  });

  app.get('/api/conversations/:id', (req, res) => {
    const conv = services.conversationStore.getConversation(req.params.id);
    if (!conv) {
      res.status(404).json({ error: { code: 'not_found', message: 'Conversation not found.' } });
      return;
    }
    res.json({ conversation: conv });
  });

  app.patch('/api/conversations/:id', (req, res, next) => {
    try {
      const patch = UpdateConversationSchema.parse(req.body ?? {});
      if (patch.providerId && patch.providerId !== 'chatgpt' && patch.providerId !== 'mock') {
        const err = new Error(`Provider "${patch.providerId}" is unavailable.`);
        err.status = 400;
        err.code = 'provider_unavailable';
        throw err;
      }
      const updated = services.conversationStore.updateConversation(req.params.id, patch);
      if (!updated) {
        res.status(404).json({ error: { code: 'not_found', message: 'Conversation not found.' } });
        return;
      }
      res.json({ conversation: updated });
    } catch (err) {
      if (err?.name === 'ZodError') {
        err.status = 400;
        err.code = 'invalid_conversation_patch';
      }
      next(err);
    }
  });

  app.delete('/api/conversations/:id', (req, res) => {
    const deleted = services.conversationStore.deleteConversation(req.params.id);
    if (!deleted) {
      res.status(404).json({ error: { code: 'not_found', message: 'Conversation not found.' } });
      return;
    }
    res.json({ deleted: true });
  });

  app.post('/api/conversations/:id/messages', async (req, res, next) => {
    try {
      const body = SendMessageSchema.parse(req.body ?? {});
      const out = await services.chatService.sendMessage({
        conversationId: req.params.id,
        ...body,
      });
      res.status(202).json(out);
    } catch (err) {
      if (err?.name === 'ZodError') {
        err.status = 400;
        err.code = 'invalid_message_payload';
      } else if (err?.code === 'context_too_large' || err?.code === 'attachment_unsupported' || err?.code === 'attachment_too_large' || err?.code === 'provider_unavailable') {
        err.status = 400;
      } else if (err?.code === 'workspace_boundary_violation') {
        err.status = 403;
      }
      next(err);
    }
  });

  app.post('/api/chat/runs/:runId/cancel', async (req, res, next) => {
    try {
      const out = await services.chatService.cancelRun(req.params.runId);
      res.json(out);
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/architecture', (_req, res) => {
    res.json(services.getArchitecture());
  });

  app.get('/api/runs', (_req, res) => {
    res.json(services.getRuns());
  });

  app.post('/api/runs/mock', (_req, res) => {
    res.status(201).json(services.triggerMockRun());
  });

  // Phase 6: Task proposals, authorized execution, verification, review, evidence, cancellation & approvals
  app.post('/api/tasks/propose', (req, res, next) => {
    try {
      const body = ProposeTaskSchema.parse(req.body ?? {});
      const out = services.desktopTaskService.proposeTask(body);
      res.status(201).json(out);
    } catch (err) {
      if (err?.name === 'ZodError') {
        err.status = 400;
        err.code = 'invalid_task_proposal';
      } else if (err?.code === 'workspace_mismatch' || err?.code === 'invalid_allowed_path' || err?.code === 'workspace_escape') {
        err.status = 403;
      }
      next(err);
    }
  });

  app.get('/api/tasks/:taskId', (req, res) => {
    const task = services.desktopTaskService.getTask(req.params.taskId);
    if (!task) {
      res.status(404).json({ error: { code: 'not_found', message: 'Task not found.' } });
      return;
    }
    res.json({ task });
  });

  app.post('/api/tasks/:taskId/start', async (req, res, next) => {
    try {
      const body = StartTaskSchema.parse(req.body ?? {});
      const run = await services.desktopTaskService.startAuthorizedTask({
        taskId: req.params.taskId,
        ...body,
      });
      res.status(202).json({ run });
    } catch (err) {
      if (err?.name === 'ZodError') {
        err.status = 400;
        err.code = 'invalid_start_payload';
      } else if (err?.name === 'PermissionDeniedError' || err?.code?.startsWith('approval_') || err?.code === 'missing_approval' || err?.code === 'workspace_mismatch') {
        err.status = err.status || 403;
      }
      next(err);
    }
  });

  app.get('/api/runs/:runId', (req, res) => {
    const run = services.desktopTaskService.getRun(req.params.runId);
    if (!run) {
      res.status(404).json({ error: { code: 'not_found', message: 'Run not found.' } });
      return;
    }
    res.json({ run });
  });

  app.post('/api/runs/:runId/verify', async (req, res, next) => {
    try {
      const body = VerifyRunSchema.parse(req.body ?? {});
      const run = await services.desktopTaskService.executeVerification({
        runId: req.params.runId,
        approvalId: body.approvalId,
      });
      res.json({ run });
    } catch (err) {
      if (err?.name === 'ZodError') {
        err.status = 400;
      } else if (err?.name === 'PermissionDeniedError' || err?.code?.startsWith('approval_') || err?.code === 'missing_approval') {
        err.status = 403;
      }
      next(err);
    }
  });

  app.post('/api/runs/:runId/review', async (req, res, next) => {
    try {
      const out = await services.desktopTaskService.runSupervisorReview({
        runId: req.params.runId,
      });
      res.json(out);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/runs/:runId/cancel', async (req, res, next) => {
    try {
      const out = await services.desktopTaskService.cancelRun(req.params.runId);
      res.json(out);
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/runs/:runId/evidence', (req, res) => {
    const evidence = services.desktopTaskService.getRunEvidence(req.params.runId);
    if (!evidence) {
      res.status(404).json({ error: { code: 'not_found', message: 'Run evidence not found.' } });
      return;
    }
    res.json(evidence);
  });

  app.get('/api/approvals', (req, res) => {
    const workspaceId = typeof req.query?.workspaceId === 'string' ? req.query.workspaceId : undefined;
    const status = typeof req.query?.status === 'string' ? req.query.status : undefined;
    res.json({
      approvals: services.approvalService.listApprovals({ workspaceId, status }),
    });
  });

  // Phase 7: Projects, Plans, Revisions, Dependencies, Memory & Context Preview
  app.get('/api/projects', (_req, res) => {
    res.json({ projects: services.planService.listProjects() });
  });

  app.get('/api/projects/:projectId', (req, res) => {
    const project = services.planService.getProject(req.params.projectId);
    if (!project) {
      res.status(404).json({ error: { code: 'not_found', message: 'Project not found.' } });
      return;
    }
    res.json({ project });
  });

  app.get('/api/projects/:projectId/plan', (req, res) => {
    const details = services.planService.getActivePlanForProject(req.params.projectId);
    res.json(details ?? { plan: null, revisions: [], phases: [], tasks: [] });
  });

  app.post('/api/projects/:projectId/plans/propose', async (req, res, next) => {
    try {
      const { goalPrompt, projectName, workspacePath, supervisorId = 'chatgpt', model, proposal } =
        req.body ?? {};
      const activeWs = services.desktopTaskService.workspaceService?.activeWorkspace;
      const wsPath = activeWs?.path ?? workspacePath;
      if (!wsPath) {
        res.status(403).json({
          error: { code: 'workspace_required', message: 'Open an approved workspace first.' },
        });
        return;
      }
      if (proposal) {
        const draft = services.planService.saveDraftPlan({
          projectId: req.params.projectId,
          projectName: projectName || activeWs?.name || 'Nexus Project',
          workspacePath: wsPath,
          proposal,
        });
        res.status(201).json(draft);
        return;
      }
      const supAdapter = services.providerManager.getAdapter(supervisorId);
      if (!supAdapter) {
        res.status(400).json({
          error: { code: 'provider_unavailable', message: `Supervisor "${supervisorId}" unavailable.` },
        });
        return;
      }
      const draft = await services.planService.proposePlanWithSupervisor({
        projectId: req.params.projectId,
        projectName: projectName || activeWs?.name || 'Nexus Project',
        workspacePath: wsPath,
        goalPrompt: String(goalPrompt || '').trim(),
        supervisorAdapter: supAdapter,
        model,
      });
      res.status(201).json(draft);
    } catch (err) {
      if (err?.name === 'ZodError' || err?.code?.includes('dependency') || err?.code === 'duplicate_task_id') {
        err.status = 400;
      }
      next(err);
    }
  });

  app.get('/api/projects/:projectId/plan-revisions', (req, res) => {
    res.json({ revisions: services.planService.listPlanRevisions(req.params.projectId) });
  });

  app.get('/api/plans/:planId/tasks', (req, res) => {
    const details = services.planService.getPlanDetails(req.params.planId);
    if (!details) {
      res.status(404).json({ error: { code: 'not_found', message: 'Plan not found.' } });
      return;
    }
    res.json({ tasks: details.tasks, phases: details.phases });
  });

  app.get('/api/tasks/:taskId/dependencies', (req, res) => {
    res.json({ dependencies: services.planService.getTaskDependencies(req.params.taskId) });
  });

  app.get('/api/projects/:projectId/memory', (req, res) => {
    const category = typeof req.query?.category === 'string' ? req.query.category : undefined;
    const search = typeof req.query?.search === 'string' ? req.query.search : undefined;
    res.json({
      entries: services.memoryService.listMemory(req.params.projectId, { category, search }),
    });
  });

  app.get('/api/projects/:projectId/history', (req, res) => {
    const runs = services.db
      .prepare('SELECT * FROM runs WHERE project_id = ? ORDER BY started_at DESC LIMIT 50')
      .all(req.params.projectId);
    res.json({ runs });
  });

  app.get('/api/projects/:projectId/context-preview', (req, res, next) => {
    try {
      const taskId = typeof req.query?.taskId === 'string' ? req.query.taskId : null;
      const activeWs = services.desktopTaskService.workspaceService?.activeWorkspace;
      const bundle = services.memoryService.buildTaskContextBundle({
        projectId: req.params.projectId,
        taskId,
        workspaceRoot: activeWs?.id === req.params.projectId ? activeWs.path : null,
      });
      res.json(bundle);
    } catch (err) {
      next(err);
    }
  });

  // Phase 8: Autonomous workflow, SQLite task queue, and incremental event replay
  app.get('/api/projects/:projectId/workflow', (req, res) => {
    res.json(services.workflowEngine.getProjectWorkflowState(req.params.projectId));
  });

  app.post('/api/projects/:projectId/workflow/mode', (req, res, next) => {
    try {
      const mode = String(req.body?.mode || '');
      res.json(services.workflowEngine.setMode(req.params.projectId, mode));
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/projects/:projectId/workflow/start', (req, res, next) => {
    try {
      const result = services.workflowEngine.startEligibleWorkflow(req.params.projectId, {
        supervisorProvider: req.body?.supervisorProvider || 'chatgpt',
        workspacePath: req.body?.workspacePath,
      });
      res.status(200).json(result);
    } catch (err) {
      if (err?.name === 'PermissionDeniedError') {
        err.status = err.status || 403;
      }
      next(err);
    }
  });

  app.post('/api/projects/:projectId/workflow/stop', (req, res) => {
    res.json(services.workflowEngine.requestSafeBoundaryStop(req.params.projectId));
  });

  app.post('/api/projects/:projectId/workflow/cancel', async (req, res, next) => {
    try {
      const out = await services.workflowEngine.cancelWorkflow(
        req.params.projectId,
        req.body?.runId || null,
      );
      res.json(out);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/projects/:projectId/workflow/acknowledge-recovery', (req, res) => {
    res.json(
      services.workflowEngine.acknowledgeRecovery(
        req.params.projectId,
        req.body?.recoveryId || null,
      ),
    );
  });

  app.get('/api/projects/:projectId/queue', (req, res) => {
    res.json(services.taskQueue.getQueueStatus(req.params.projectId));
  });

  // Phase 11: Read-only Execution Policy & Durable Budget inspection
  app.get('/api/projects/:projectId/policy', (req, res) => {
    res.json({ policy: services.policyService.getActivePolicy(req.params.projectId) });
  });

  app.get('/api/projects/:projectId/budgets', (req, res) => {
    res.json({ budget: services.policyService.getBudget(req.params.projectId) });
  });

  app.get('/api/events/replay', (req, res) => {
    const afterSeq = Number(req.query?.afterSeq ?? 0) || 0;
    const projectId = typeof req.query?.projectId === 'string' ? req.query.projectId : null;
    const limit = Number(req.query?.limit ?? 100) || 100;
    res.json({ events: services.protocolBus.listAfterSeq(afterSeq, { projectId, limit }) });
  });

  // Phase 9: Verification adapters, Gemini runtime discovery, and safe-boundary Supervisor switch
  app.get('/api/verification/adapters', (_req, res) => {
    res.json({ adapters: services.verificationAdapterRegistry.listAdapters() });
  });

  app.get('/api/security/audit', (_req, res) => {
    res.json(getSecurityAuditStatus());
  });

  // Phase 13: Asset Studio read routes
  app.get('/api/assets', (_req, res) => {
    const active = services.desktopTaskService.workspaceService?.activeWorkspace;
    res.json({
      generation: services.assetStudioService.getGenerationStatus(),
      assets: active ? services.assetStudioService.listAssets(active.path) : [],
    });
  });

  app.get('/api/providers/gemini/status', async (_req, res, next) => {
    try {
      const gemini = services.providerManager.getAdapter('gemini');
      const connectionStatus = await gemini.getConnectionStatus();
      const cli = await gemini.detectCli();
      res.json({
        provider: 'gemini',
        connectionStatus,
        available: connectionStatus === 'connected',
        cli,
        capabilities: gemini.capabilities(),
      });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/projects/:projectId/supervisor/switch', async (req, res, next) => {
    try {
      const targetSupervisor = String(req.body?.supervisorId || '');
      const secondaryReviewer = req.body?.secondaryReviewer;
      const out = await services.supervisorSwitchService.switchSupervisor(
        req.params.projectId,
        targetSupervisor,
        { secondaryReviewer },
      );
      res.json(out);
    } catch (err) {
      if (err?.name === 'PermissionDeniedError') err.status = 409;
      if (err?.name === 'UnsupportedCapabilityError') err.status = 400;
      next(err);
    }
  });

  // Phase 10: Read-only Terminal, Process, Git & Checkpoint inspection routes (mutations via privileged IPC)
  app.get('/api/terminal/capabilities', (_req, res) => {
    res.json(services.terminalService.getCapabilities());
  });

  app.get('/api/terminal/sessions', (req, res) => {
    const projectId = typeof req.query?.projectId === 'string' ? req.query.projectId : null;
    res.json({ sessions: services.terminalService.listSessions(projectId) });
  });

  app.get('/api/terminal/sessions/:termId/scrollback', (req, res) => {
    const out = services.terminalService.getScrollback(req.params.termId);
    if (!out) {
      res.status(404).json({ error: { code: 'not_found', message: 'Terminal session not found.' } });
      return;
    }
    res.json(out);
  });

  app.get('/api/processes', (req, res) => {
    const projectId = typeof req.query?.projectId === 'string' ? req.query.projectId : null;
    res.json({ processes: services.processManager.listProcesses(projectId) });
  });

  app.get('/api/processes/:processRecordId/output', (req, res) => {
    const out = services.processManager.getOutput(req.params.processRecordId);
    if (!out) {
      res.status(404).json({ error: { code: 'not_found', message: 'Process not found.' } });
      return;
    }
    res.json(out);
  });

  app.get('/api/git/detailed-status', (_req, res, next) => {
    try {
      const active = services.desktopTaskService.workspaceService?.activeWorkspace;
      if (!active) {
        res.json({ isGitRepo: false, branch: null, staged: [], unstaged: [], untracked: [] });
        return;
      }
      res.json(services.gitControlService.getDetailedStatus(active.path));
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/git/branches', (_req, res) => {
    const active = services.desktopTaskService.workspaceService?.activeWorkspace;
    res.json({ branches: active ? services.gitControlService.getBranches(active.path) : [] });
  });

  app.get('/api/git/history', (req, res) => {
    const active = services.desktopTaskService.workspaceService?.activeWorkspace;
    const limit = Number(req.query?.limit ?? 20) || 20;
    res.json({ commits: active ? services.gitControlService.getCommitHistory(active.path, limit) : [] });
  });

  app.get('/api/checkpoints', (req, res) => {
    const active = services.desktopTaskService.workspaceService?.activeWorkspace;
    const projectId = typeof req.query?.projectId === 'string' ? req.query.projectId : active?.id;
    res.json({ checkpoints: projectId ? services.checkpointService.listCheckpoints(projectId) : [] });
  });

  app.post('/api/checkpoints/:checkpointId/preview', (req, res, next) => {
    try {
      const active = services.desktopTaskService.workspaceService?.activeWorkspace;
      const unsavedPaths = Array.isArray(req.body?.unsavedPaths) ? req.body.unsavedPaths : [];
      res.json(
        services.checkpointService.previewRestore(req.params.checkpointId, {
          projectId: active?.id,
          workspaceRoot: active?.path,
          unsavedPaths,
        }),
      );
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/settings', (_req, res) => {
    res.json({ settings: services.getSettings() });
  });

  app.patch('/api/settings', (req, res, next) => {
    try {
      const updated = services.updateSettings(req.body);
      res.json({ settings: updated });
    } catch (err) {
      if (err?.name === 'ZodError') {
        err.status = 400;
        err.code = 'invalid_settings_payload';
      }
      next(err);
    }
  });

  app.get('/api/events', (req, res) => {
    eventHub.subscribe(req, res);
  });

  app.use((_req, res) => {
    res.status(404).json({
      error: { code: 'not_found', message: 'Route not found.' },
    });
  });

  app.use(sanitizedErrorHandler);

  return { app, eventHub, services };
}
