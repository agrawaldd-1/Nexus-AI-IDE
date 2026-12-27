import crypto from 'node:crypto';
import { PermissionDeniedError } from '../../shared/errors.js';

export const WORKFLOW_MODES = Object.freeze([
  'DISCUSSION',
  'MANUAL',
  'SEMI_AUTONOMOUS',
  'AUTONOMOUS',
  'PAUSED',
  'STOPPED',
  'RECOVERY_REQUIRED',
]);

/**
 * Phase 8 Autonomous Multi-Task Orchestration Engine.
 * Coordinates SQLite TaskQueue, AgentProtocolBus, PlanService, ProjectMemoryService,
 * and DesktopTaskService while preserving Phase 6.1 security gates and single-writer locks.
 */
export class AutonomousWorkflowEngine {
  /**
   * @param {object} opts
   * @param {import('../persistence/database.js').NexusDatabase} opts.db
   * @param {import('../planning/plan-service.js').PlanService} opts.planService
   * @param {import('../memory/project-memory-service.js').ProjectMemoryService} opts.memoryService
   * @param {import('./task-queue.js').TaskQueue} opts.taskQueue
   * @param {import('./agent-protocol.js').AgentProtocolBus} opts.protocolBus
   * @param {import('./desktop-task-service.js').DesktopTaskService} opts.desktopTaskService
   * @param {import('../permissions/approval-service.js').ApprovalService} opts.approvalService
   * @param {import('../../server/services/event-hub.js').SseEventHub} [opts.eventHub]
   */
  constructor({
    db,
    planService,
    memoryService,
    taskQueue,
    protocolBus,
    desktopTaskService,
    approvalService,
    eventHub = null,
    policyService = null,
    checkpointService = null,
  }) {
    this.db = db;
    this.planService = planService;
    this.memoryService = memoryService;
    this.taskQueue = taskQueue;
    this.protocolBus = protocolBus;
    this.desktopTaskService = desktopTaskService;
    this.approvalService = approvalService;
    this.eventHub = eventHub;
    this.policyService = policyService;
    this.checkpointService = checkpointService;
    /** @type {Set<string>} */
    this.stopRequestedProjects = new Set();

    this.reconcileOnStartup();
  }

  reconcileOnStartup() {
    const interrupted = this.taskQueue.reconcileInterruptedClaims();
    const now = new Date().toISOString();
    for (const item of interrupted) {
      const existing = this.db
        .prepare(
          `SELECT recovery_id FROM recovery_records
           WHERE workspace_id = ? AND resolved = 0 LIMIT 1`,
        )
        .get(item.workspace_id);
      if (!existing) {
        this.db
          .prepare(
            `INSERT INTO recovery_records (recovery_id, run_id, workspace_id, reason, resolved, created_at, resolved_at)
             VALUES (?, ?, ?, ?, 0, ?, NULL)`,
          )
          .run(
            `rec-${crypto.randomUUID()}`,
            `interrupted-${item.task_id}`,
            item.workspace_id,
            `Interrupted queue item "${item.task_id}" (${item.state}) detected on startup; inspect workspace before resuming.`,
            now,
          );
      }
    }
    return interrupted;
  }

  getMode(projectId) {
    const row = this.db
      .prepare("SELECT value_json FROM project_settings WHERE project_id = ? AND key = 'workflow_mode'")
      .get(projectId);
    if (!row) return 'SEMI_AUTONOMOUS';
    try {
      const parsed = JSON.parse(row.value_json);
      return WORKFLOW_MODES.includes(parsed) ? parsed : 'SEMI_AUTONOMOUS';
    } catch {
      return 'SEMI_AUTONOMOUS';
    }
  }

  setMode(projectId, mode) {
    if (!WORKFLOW_MODES.includes(mode)) {
      const err = new Error(`Unsupported workflow mode "${mode}".`);
      err.status = 400;
      err.code = 'invalid_workflow_mode';
      throw err;
    }
    if (mode === 'AUTONOMOUS' && this.policyService) {
      const activePlan = this.planService.getActivePlanForProject(projectId);
      this.policyService.assertValidAutonomousPolicy(
        projectId,
        activePlan?.plan?.current_revision ?? 1,
      );
    }
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO project_settings (project_id, key, value_json, updated_at)
         VALUES (?, 'workflow_mode', ?, ?)
         ON CONFLICT(project_id, key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      )
      .run(projectId, JSON.stringify(mode), now);

    if (mode === 'PAUSED' || mode === 'STOPPED') {
      this.stopRequestedProjects.add(projectId);
    } else {
      this.stopRequestedProjects.delete(projectId);
    }

    return this.getProjectWorkflowState(projectId);
  }

  requestSafeBoundaryStop(projectId) {
    this.stopRequestedProjects.add(projectId);
    return this.setMode(projectId, 'PAUSED');
  }

  getPendingRecovery(projectId) {
    const planData = this.planService.getActivePlanForProject(projectId);
    const wsId = planData?.plan?.workspace_id ?? planData?.plan?.project_id ?? projectId;
    return this.db
      .prepare('SELECT * FROM recovery_records WHERE workspace_id = ? AND resolved = 0 ORDER BY created_at DESC')
      .all(wsId);
  }

  _isPidAlive(pid) {
    if (!Number.isInteger(pid) || pid <= 0) return false;
    try {
      process.kill(pid, 0);
      return true;
    } catch (err) {
      return err?.code === 'EPERM';
    }
  }

  acknowledgeRecovery(projectId, recoveryId = null) {
    const planData = this.planService.getActivePlanForProject(projectId);
    const wsId = planData?.plan?.workspace_id ?? planData?.plan?.project_id ?? projectId;

    // Verify no owned processes are still alive before resolving recovery
    const lock = this.desktopTaskService.lockManager?.getLock(wsId);
    if (lock?.pids?.some((p) => this._isPidAlive(p))) {
      throw new PermissionDeniedError(
        'Cannot acknowledge recovery while owned execution processes are still running. Cancel/terminate processes first.',
        { provider: 'orchestrator', code: 'process_still_alive' },
      );
    }

    const activePids = this.db
      .prepare('SELECT pid FROM process_ownership WHERE ended_at IS NULL')
      .all()
      .map((r) => r.pid);
    if (activePids.some((p) => this._isPidAlive(p))) {
      throw new PermissionDeniedError(
        'Cannot acknowledge recovery while owned child processes are still alive.',
        { provider: 'orchestrator', code: 'process_still_alive' },
      );
    }

    const targetRecords = recoveryId
      ? this.db
          .prepare('SELECT * FROM recovery_records WHERE recovery_id = ? AND workspace_id = ? AND resolved = 0')
          .all(recoveryId, wsId)
      : this.db
          .prepare('SELECT * FROM recovery_records WHERE workspace_id = ? AND resolved = 0')
          .all(wsId);

    if (targetRecords.length === 0) {
      return { resolved: 0 };
    }

    const now = new Date().toISOString();
    const currentRev = planData?.plan?.current_revision ?? 1;

    this.db.transaction(() => {
      for (const rec of targetRecords) {
        this.db
          .prepare('UPDATE recovery_records SET resolved = 1, resolved_at = ? WHERE recovery_id = ?')
          .run(now, rec.recovery_id);

        // Only requeue the specific task associated with this recovery record if its plan revision is current
        const matchTaskId = rec.run_id?.startsWith('interrupted-')
          ? rec.run_id.slice('interrupted-'.length)
          : null;
        if (matchTaskId) {
          this.db
            .prepare(
              `UPDATE task_queue
               SET state = 'QUEUED', claim_owner = NULL, claim_expires_at = NULL, updated_at = ?
               WHERE project_id = ? AND task_id = ? AND plan_revision = ? AND state = 'BLOCKED'`,
            )
            .run(now, projectId, matchTaskId, currentRev);
        }
      }
    });

    return { resolved: targetRecords.length };
  }

  getProjectWorkflowState(projectId) {
    const mode = this.getMode(projectId);
    const activePlan = this.planService.getActivePlanForProject(projectId);
    const queue = this.taskQueue.getQueueStatus(projectId);
    const recoveryRecords = this.getPendingRecovery(projectId);
    const tasks = activePlan?.tasks ?? [];
    const phases = activePlan?.phases ?? [];
    const verifiedCount = tasks.filter((t) => t.status === 'TASK_VERIFIED').length;
    const allTasksVerified = tasks.length > 0 && verifiedCount === tasks.length;

    const activeTaskId = queue.activeItem?.task_id ?? null;
    const activeTask = activeTaskId ? this.desktopTaskService.getTask(activeTaskId) : null;
    const activeRun = activeTask?.latestRunId ? this.desktopTaskService.getRun(activeTask.latestRunId) : null;

    return {
      projectId,
      mode,
      stopRequested: this.stopRequestedProjects.has(projectId),
      hasActivePlan: Boolean(activePlan?.plan),
      plan: activePlan?.plan ?? null,
      phases,
      tasks,
      queue,
      activeTask,
      activeRun,
      recoveryPending: recoveryRecords.length > 0,
      recoveryRecords,
      verifiedCount,
      totalTasks: tasks.length,
      allTasksVerified,
      policy: this.policyService?.getActivePolicy(projectId) ?? null,
      budget: this.policyService?.getBudget(projectId) ?? null,
    };
  }

  _recordIntent(runId, taskId, operationType, payload = {}) {
    const intentId = `int-${crypto.randomUUID()}`;
    this.db
      .prepare(
        `INSERT INTO operation_intents (intent_id, run_id, task_id, operation_type, status, payload_json, created_at, completed_at)
         VALUES (?, ?, ?, ?, 'STARTED', ?, ?, NULL)`,
      )
      .run(intentId, runId ?? `pending-${taskId}`, taskId, operationType, JSON.stringify(payload), new Date().toISOString());
    return intentId;
  }

  _completeIntent(intentId, status = 'COMPLETED') {
    this.db
      .prepare('UPDATE operation_intents SET status = ?, completed_at = ? WHERE intent_id = ?')
      .run(status, new Date().toISOString(), intentId);
  }

  _syncRunToSqlite(projectId, task, run) {
    if (!run) return;
    this.db
      .prepare(
        `INSERT INTO runs (
          run_id, task_id, project_id, workspace_id, workspace_path,
          supervisor_id, developer_id, attempt, status, verified_evidence_digest,
          termination_verified, recovery_required, error, payload_json, started_at, ended_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(run_id) DO UPDATE SET
          attempt = excluded.attempt,
          status = excluded.status,
          verified_evidence_digest = excluded.verified_evidence_digest,
          termination_verified = excluded.termination_verified,
          recovery_required = excluded.recovery_required,
          error = excluded.error,
          payload_json = excluded.payload_json,
          ended_at = excluded.ended_at`,
      )
      .run(
        run.runId,
        run.taskId,
        projectId,
        run.workspaceId,
        run.workspacePath ?? '',
        run.supervisorProvider ?? 'chatgpt',
        run.developerProvider ?? 'antigravity',
        run.attempts ?? 1,
        run.status,
        run.evidence?.snapshotDigest ?? null,
        run.terminationVerified == null ? null : run.terminationVerified ? 1 : 0,
        run.recoveryRequired ? 1 : 0,
        run.error ?? null,
        JSON.stringify(run),
        run.startedAt ?? new Date().toISOString(),
        run.endedAt ?? null,
      );
  }

  _proposeClaimedTask(projectId, claimedItem, activePlan, workspacePath, supervisorProvider = 'chatgpt') {
    const planTask = activePlan.tasks.find((t) => t.task_id === claimedItem.task_id);
    if (!planTask) {
      throw new Error(`Queued task "${claimedItem.task_id}" not found in active plan.`);
    }

    const planRevision = activePlan.plan.current_revision ?? activePlan.plan.active_revision ?? 1;
    const workspaceId = activePlan.plan.workspace_id ?? activePlan.plan.project_id ?? projectId;

    const contextBundle = this.memoryService.buildTaskContextBundle({
      projectId,
      taskId: planTask.task_id,
      workspaceRoot: workspacePath,
    });
    const relevantContext = [
      `Plan: ${activePlan.plan.title} (rev ${planRevision})`,
      `Dependencies: ${(planTask.dependencies || []).join(', ') || 'none'}`,
      `Memory Entries: ${(contextBundle.memoryEntries || []).map((m) => `[${m.category}] ${m.title}: ${m.content}`).join(' | ')}`,
    ].join('\n');

    const { task, approval } = this.desktopTaskService.proposeTask({
      taskId: planTask.task_id,
      workspaceId,
      workspacePath,
      title: planTask.title,
      objective: planTask.objective,
      allowedPaths: planTask.allowedPaths?.length ? planTask.allowedPaths : ['.'],
      forbiddenPaths: planTask.forbiddenPaths?.length ? planTask.forbiddenPaths : ['.env', '.git/', 'outside workspace'],
      acceptanceCriteria: planTask.acceptanceCriteria?.length
        ? planTask.acceptanceCriteria
        : ['Implementation matches objective', 'Required checks pass'],
      verification: planTask.verificationSpecs?.length
        ? planTask.verificationSpecs
        : [{ type: 'test', commandId: 'node-test', required: true }],
      dependencies: planTask.dependencies ?? [],
      relevantContext,
      maxCorrections: planTask.max_corrections ?? 3,
      planRevision,
    });

    this.protocolBus.emit(
      {
        type: 'TASK_ASSIGNMENT',
        senderRole: 'supervisor',
        recipientRole: 'developer',
        projectId,
        workspaceId,
        planId: activePlan.plan.plan_id,
        planRevision,
        taskId: task.taskId,
        taskRevision: planTask.task_revision,
        payload: {
          title: task.title,
          queueItemId: claimedItem.queue_item_id,
          supervisorProvider,
        },
      },
      { expectedProjectId: projectId },
    );

    this.protocolBus.emit(
      {
        type: 'APPROVAL_REQUIRED',
        senderRole: 'orchestrator',
        recipientRole: 'user',
        projectId,
        workspaceId,
        planId: activePlan.plan.plan_id,
        planRevision,
        taskId: task.taskId,
        taskRevision: planTask.task_revision,
        payload: {
          approvalId: approval.approvalId,
          action: approval.action,
          reason: approval.reason,
        },
      },
      { expectedProjectId: projectId },
    );

    return { task, approval, queueItem: claimedItem };
  }

  /**
   * Start or resume the eligible workflow for a project.
   * Claims the next dependency-ready task and prepares its owner-confirmed dispatch approval.
   */
  startEligibleWorkflow(projectId, { supervisorProvider = 'chatgpt', workspacePath } = {}) {
    const mode = this.getMode(projectId);
    if (mode === 'DISCUSSION') {
      throw new PermissionDeniedError('Cannot start workflow while project is in read-only DISCUSSION mode.', {
        provider: 'orchestrator',
        code: 'discussion_mode_read_only',
      });
    }
    if (mode === 'PAUSED' || mode === 'STOPPED' || mode === 'RECOVERY_REQUIRED') {
      throw new PermissionDeniedError(`Workflow is currently ${mode}. Resume or set mode to SEMI_AUTONOMOUS first.`, {
        provider: 'orchestrator',
        code: 'workflow_paused',
      });
    }
    if (this.policyService) {
      this.policyService.assertWithinBudget(projectId);
      if (mode === 'AUTONOMOUS') {
        const activeP = this.planService.getActivePlanForProject(projectId);
        this.policyService.assertValidAutonomousPolicy(projectId, activeP?.plan?.current_revision ?? 1);
      }
    }

    const pendingRecovery = this.getPendingRecovery(projectId);
    if (pendingRecovery.length > 0) {
      throw new PermissionDeniedError(
        'Unresolved interrupted-run recovery exists. Inspect and acknowledge recovery before starting.',
        { provider: 'orchestrator', code: 'recovery_required' },
      );
    }

    const activePlan = this.planService.getActivePlanForProject(projectId);
    if (!activePlan?.plan) {
      const err = new Error('No active approved plan found for this project.');
      err.status = 400;
      err.code = 'no_active_plan';
      throw err;
    }

    const pendingPhaseGate = (activePlan.phases ?? []).find(
      (ph) => ph.status === 'AWAITING_PHASE_APPROVAL',
    );
    if (pendingPhaseGate) {
      throw new PermissionDeniedError(
        `Phase gate approval required for "${pendingPhaseGate.title}" before advancing to the next phase.`,
        { provider: 'orchestrator', code: 'phase_gate_approval_required' },
      );
    }

    const project = this.db.prepare('SELECT * FROM projects WHERE project_id = ?').get(projectId);
    const resolvedWorkspacePath = workspacePath ?? project?.workspace_path;

    this.taskQueue.enqueueEligibleTasks(projectId);
    let claimed = this.taskQueue.getQueueStatus(projectId).activeItem;
    if (!claimed) {
      claimed = this.taskQueue.claimNextEligibleTask(projectId, 'orchestrator');
    }

    if (!claimed) {
      const state = this.getProjectWorkflowState(projectId);
      return {
        started: false,
        reason: state.allTasksVerified ? 'ALL_TASKS_VERIFIED' : 'NO_ELIGIBLE_TASKS',
        state,
      };
    }

    const existingTask = this.desktopTaskService.getTask(claimed.task_id);
    if (existingTask && existingTask.dispatchApprovalId) {
      const existingApproval = this.approvalService.getApproval(existingTask.dispatchApprovalId);
      if (existingApproval && existingApproval.status === 'Pending') {
        return {
          started: true,
          queueItem: claimed,
          task: existingTask,
          approval: existingApproval,
          state: this.getProjectWorkflowState(projectId),
        };
      }
    }

    const proposed = this._proposeClaimedTask(
      projectId,
      claimed,
      activePlan,
      resolvedWorkspacePath,
      supervisorProvider,
    );

    return {
      started: true,
      ...proposed,
      state: this.getProjectWorkflowState(projectId),
    };
  }

  /**
   * Execute an authorized task dispatch (once owner-confirmed approval is granted)
   * and emit protocol events.
   */
  async executeApprovedTaskDispatch(projectId, { taskId, approvalId, supervisorProvider = 'chatgpt' }) {
    const mode = this.getMode(projectId);
    if (mode === 'DISCUSSION' || mode === 'PAUSED' || mode === 'STOPPED') {
      throw new PermissionDeniedError(`Cannot dispatch task while workflow mode is ${mode}.`, {
        provider: 'orchestrator',
        code: 'workflow_mode_blocked',
      });
    }

    const activePlan = this.planService.getActivePlanForProject(projectId);
    const planTask = activePlan?.tasks?.find((t) => t.task_id === taskId);
    if (!planTask || planTask.plan_revision !== activePlan?.plan?.current_revision) {
      throw new PermissionDeniedError(`Task "${taskId}" does not belong to the active approved plan revision.`, {
        provider: 'orchestrator',
        code: 'stale_plan_task',
      });
    }

    if (this.policyService) {
      this.policyService.assertWithinBudget(projectId);
      const allowedPaths = JSON.parse(planTask.allowed_paths_json || '[]');
      const verificationCommands = JSON.parse(planTask.verification_commands_json || '[]');
      this.policyService.assertTaskAndCommandsAllowed(projectId, activePlan?.plan?.current_revision ?? 1, {
        allowedPaths,
        verificationCommands,
      });
      if (mode === 'AUTONOMOUS') {
        this.policyService.assertValidAutonomousPolicy(projectId, activePlan?.plan?.current_revision ?? 1);
      }
    }

    // Re-verify dependency readiness and strict phase ordering at dispatch time
    const byId = new Map((activePlan.tasks ?? []).map((t) => [t.task_id, t]));
    for (const depId of planTask.dependencies ?? []) {
      if (byId.get(depId)?.status !== 'TASK_VERIFIED') {
        throw new PermissionDeniedError(
          `Cannot dispatch "${taskId}": dependency "${depId}" is not TASK_VERIFIED.`,
          { provider: 'orchestrator', code: 'dependency_not_verified' },
        );
      }
    }

    const phases = [...(activePlan.phases ?? [])].sort((a, b) => a.ordinal - b.ordinal);
    const taskPhase = phases.find(
      (ph) => ph.phase_id === planTask.phase_id || ph.phase_id.endsWith(`:${planTask.phase_id}`),
    );
    if (taskPhase) {
      for (const ph of phases) {
        if (ph.ordinal < taskPhase.ordinal) {
          const shortId = ph.phase_id.includes(':r') ? ph.phase_id.split(':').pop() : ph.phase_id;
          const prevTasks = (activePlan.tasks ?? []).filter(
            (t) => t.phase_id === shortId || t.phase_id === ph.phase_id,
          );
          if (prevTasks.some((t) => t.status !== 'TASK_VERIFIED') || (ph.status !== 'APPROVED' && ph.status !== 'COMPLETED')) {
            throw new PermissionDeniedError(
              `Cannot dispatch "${taskId}" in "${taskPhase.title}" before earlier phase "${ph.title}" is verified and approved.`,
              { provider: 'orchestrator', code: 'phase_gate_approval_required' },
            );
          }
        }
      }
    }

    const queueStatus = this.taskQueue.getQueueStatus(projectId);
    const claimed = queueStatus.items.find(
      (i) => i.task_id === taskId && (i.state === 'CLAIMED' || i.state === 'RUNNING'),
    );
    if (claimed && claimed.state === 'CLAIMED') {
      this.taskQueue.markRunning(claimed.queue_item_id, 'orchestrator');
    }

    const intentId = this._recordIntent(null, taskId, 'RUN_TASK_ATTEMPT', { approvalId, supervisorProvider });
    try {
      this.protocolBus.emit(
        {
          type: 'IMPLEMENTATION_STARTED',
          senderRole: 'developer',
          recipientRole: 'orchestrator',
          projectId,
          workspaceId: activePlan?.plan?.workspace_id ?? activePlan?.plan?.project_id ?? projectId,
          planId: activePlan?.plan?.plan_id ?? null,
          planRevision: activePlan?.plan?.current_revision ?? 1,
          taskId,
          payload: { approvalId, supervisorProvider },
        },
        { expectedProjectId: projectId },
      );

      let run = await this.desktopTaskService.startAuthorizedTask({
        taskId,
        workspaceId: activePlan?.plan?.workspace_id ?? activePlan?.plan?.project_id ?? projectId,
        approvalId,
        supervisorProvider,
      });

      // Wait until Antigravity actually finishes before recording IMPLEMENTATION_RESULT or completing intent!
      const dispatchStartedAt = Date.now();
      run = await this.desktopTaskService.waitForRunIdle(run.runId);
      const elapsedDeltaMs = Math.max(1, Date.now() - dispatchStartedAt);

      this._syncRunToSqlite(projectId, planTask, run);
      this.policyService?.recordUsage(projectId, { turnsDelta: 1, elapsedDeltaMs });
      if (run.status === 'FAILED' || run.status === 'BLOCKED' || run.status === 'CANCELED') {
        this._completeIntent(intentId, 'FAILED');
        if (claimed) {
          this.taskQueue.blockQueueItem(claimed.queue_item_id);
        }
        return run;
      }

      this._completeIntent(intentId, 'COMPLETED');

      this.protocolBus.emit(
        {
          type: 'IMPLEMENTATION_RESULT',
          senderRole: 'developer',
          recipientRole: 'orchestrator',
          projectId,
          workspaceId: run.workspaceId,
          planId: activePlan?.plan?.plan_id ?? null,
          planRevision: run.planRevision,
          taskId,
          runId: run.runId,
          attempt: run.attempts,
          payload: {
            status: run.status,
            changedFiles: run.evidence?.actualChangedFiles ?? [],
            snapshotDigest: run.evidence?.snapshotDigest ?? null,
          },
        },
        { expectedProjectId: projectId },
      );

      if (run.verificationApprovalId) {
        this.protocolBus.emit(
          {
            type: 'VERIFICATION_REQUEST',
            senderRole: 'orchestrator',
            recipientRole: 'verifier',
            projectId,
            workspaceId: run.workspaceId,
            taskId,
            runId: run.runId,
            attempt: run.attempts,
            payload: { approvalId: run.verificationApprovalId },
          },
          { expectedProjectId: projectId },
        );
      }

      return run;
    } catch (err) {
      this._completeIntent(intentId, 'FAILED');
      if (claimed) {
        this.taskQueue.failOrRetryQueueItem(claimed.queue_item_id, {
          transient: Boolean(err?.retryable),
          maxRetries: 2,
        });
      }
      throw err;
    }
  }

  /**
   * Execute approved verification + Supervisor review for a run, handle completion/corrections,
   * and in SEMI_AUTONOMOUS mode automatically enqueue & prepare the next eligible task.
   */
  async verifyAndReviewRun(projectId, { runId, verificationApprovalId, workspacePath }) {
    const activePlan = this.planService.getActivePlanForProject(projectId);
    const existingRun = this.desktopTaskService.getRun(runId);
    if (this.policyService && existingRun) {
      this.policyService.assertWithinBudget(projectId);
      const planTaskForPolicy = activePlan?.tasks?.find((t) => t.task_id === existingRun.taskId);
      const cmds = planTaskForPolicy ? JSON.parse(planTaskForPolicy.verification_commands_json || '[]') : [];
      this.policyService.assertTaskAndCommandsAllowed(projectId, activePlan?.plan?.current_revision ?? 1, {
        verificationCommands: cmds,
      });
    }
    let run = await this.desktopTaskService.executeVerification({
      runId,
      approvalId: verificationApprovalId,
    });

    const planTask = activePlan?.tasks?.find((t) => t.task_id === run.taskId);
    this._syncRunToSqlite(projectId, planTask, run);

    this.protocolBus.emit(
      {
        type: 'VERIFICATION_RESULT',
        senderRole: 'verifier',
        recipientRole: 'supervisor',
        projectId,
        workspaceId: run.workspaceId,
        taskId: run.taskId,
        runId: run.runId,
        attempt: run.attempts,
        payload: {
          passed: run.verificationResults?.every((v) => v.passed) ?? false,
          results: (run.verificationResults ?? []).map((v) => ({
            commandId: v.commandId,
            passed: v.passed,
            exitCode: v.exitCode,
          })),
        },
      },
      { expectedProjectId: projectId },
    );

    if (run.status !== 'AWAITING_REVIEW') {
      return { run, review: null, nextTaskProposal: null };
    }

    this.protocolBus.emit(
      {
        type: 'REVIEW_REQUEST',
        senderRole: 'orchestrator',
        recipientRole: 'supervisor',
        projectId,
        workspaceId: run.workspaceId,
        taskId: run.taskId,
        runId: run.runId,
        attempt: run.attempts,
        payload: { snapshotDigest: run.evidence?.snapshotDigest ?? null },
      },
      { expectedProjectId: projectId },
    );

    const reviewed = await this.desktopTaskService.runSupervisorReview({ runId });
    run = reviewed.run;
    this._syncRunToSqlite(projectId, planTask, run);

    this.protocolBus.emit(
      {
        type: 'REVIEW_RESULT',
        senderRole: 'supervisor',
        recipientRole: 'orchestrator',
        projectId,
        workspaceId: run.workspaceId,
        taskId: run.taskId,
        runId: run.runId,
        attempt: run.attempts,
        payload: {
          verdict: reviewed.review?.verdict,
          summary: reviewed.review?.summary,
          status: run.status,
        },
      },
      { expectedProjectId: projectId },
    );

    let nextTaskProposal = null;
    let phaseGateReached = false;

    if (run.status === 'TASK_VERIFIED') {
      const now = new Date().toISOString();
      this.db
        .prepare("UPDATE tasks SET status = 'TASK_VERIFIED', updated_at = ? WHERE task_id = ?")
        .run(now, run.taskId);

      const queueItem = this.db
        .prepare("SELECT queue_item_id FROM task_queue WHERE project_id = ? AND task_id = ? AND state IN ('CLAIMED', 'RUNNING')")
        .get(projectId, run.taskId);
      if (queueItem) {
        this.taskQueue.completeQueueItem(queueItem.queue_item_id);
      }

      this.memoryService.addEntry({
        projectId,
        category: 'decision',
        title: `Verified task: ${planTask?.title ?? run.taskId}`,
        content: reviewed.run?.reviewResult?.summary ?? 'Task passed independent verification and Supervisor review.',
        provenance: 'supervisor_review',
        planRevision: run.planRevision ?? 1,
        sourceRunId: run.runId,
        approvedFact: true,
      });

      this.policyService?.recordUsage(projectId, { tasksDelta: 1 });
      const activePol = this.policyService?.getActivePolicy(projectId);
      if (this.checkpointService && (!activePol || activePol.checkpointOnVerify)) {
        try {
          this.checkpointService.createCheckpoint({
            projectId,
            workspaceRoot: workspacePath ?? run.workspacePath,
            type: 'task_verified',
            label: `Verified: ${planTask?.title ?? run.taskId}`,
            planRevision: run.planRevision ?? 1,
            taskId: run.taskId,
            runId: run.runId,
          });
        } catch {
          // Non-fatal if workspace snapshot skipped
        }
      }

      this.protocolBus.emit(
        {
          type: 'TASK_COMPLETED',
          senderRole: 'orchestrator',
          recipientRole: 'broadcast',
          projectId,
          workspaceId: run.workspaceId,
          taskId: run.taskId,
          runId: run.runId,
          attempt: run.attempts,
          payload: { snapshotDigest: run.evidence?.snapshotDigest ?? null },
        },
        { expectedProjectId: projectId },
      );

      // Check if current phase is completely verified -> persist PHASE_GATE if more phases exist
      const refreshedPlan = this.planService.getActivePlanForProject(projectId);
      const currentPhaseTasks = (refreshedPlan?.tasks ?? []).filter(
        (t) => t.phase_id === planTask?.phase_id,
      );
      if (
        currentPhaseTasks.length > 0 &&
        currentPhaseTasks.every((t) => t.status === 'TASK_VERIFIED')
      ) {
        phaseGateReached = true;
        const scopedPhase = (refreshedPlan?.phases ?? []).find(
          (ph) => ph.phase_id === planTask?.phase_id || ph.phase_id.endsWith(`:${planTask?.phase_id}`),
        );
        const hasLaterPhase = (refreshedPlan?.phases ?? []).some(
          (ph) => scopedPhase && ph.ordinal > scopedPhase.ordinal,
        );
        const modeNow = this.getMode(projectId);
        const canAutoAdvancePhase =
          hasLaterPhase &&
          modeNow === 'AUTONOMOUS' &&
          activePol?.phaseTransitionPolicy === 'auto_low_risk' &&
          currentPhaseTasks.every((t) => (t.risk || 'low') === 'low');

        if (scopedPhase) {
          this.db
            .prepare('UPDATE phases SET status = ? WHERE phase_id = ?')
            .run(
              !hasLaterPhase ? 'COMPLETED' : canAutoAdvancePhase ? 'APPROVED' : 'AWAITING_PHASE_APPROVAL',
              scopedPhase.phase_id,
            );
        }
        if (canAutoAdvancePhase && !this.stopRequestedProjects.has(projectId)) {
          const nextResult = this.startEligibleWorkflow(projectId, {
            supervisorProvider: run.supervisorProvider,
            workspacePath: workspacePath ?? run.workspacePath,
          });
          if (nextResult?.started) {
            nextTaskProposal = {
              taskId: nextResult.task.taskId,
              title: nextResult.task.title,
              approvalId: nextResult.approval?.approvalId ?? null,
            };
          }
        }
        this.protocolBus.emit(
          {
            type: 'PHASE_GATE',
            senderRole: 'orchestrator',
            recipientRole: 'user',
            projectId,
            workspaceId: run.workspaceId,
            planId: refreshedPlan?.plan?.plan_id ?? null,
            planRevision: refreshedPlan?.plan?.current_revision ?? 1,
            payload: {
              phaseId: planTask?.phase_id,
              scopedPhaseId: scopedPhase?.phase_id ?? null,
              requiresPhaseApproval: hasLaterPhase && !canAutoAdvancePhase,
              autoAdvanced: canAutoAdvancePhase,
              reason: 'All tasks in phase verified.',
            },
          },
          { expectedProjectId: projectId },
        );
      } else if ((this.getMode(projectId) === 'SEMI_AUTONOMOUS' || this.getMode(projectId) === 'AUTONOMOUS') && !this.stopRequestedProjects.has(projectId)) {
        const nextResult = this.startEligibleWorkflow(projectId, {
          supervisorProvider: run.supervisorProvider,
          workspacePath: workspacePath ?? run.workspacePath,
        });
        if (nextResult?.started) {
          nextTaskProposal = {
            taskId: nextResult.task.taskId,
            title: nextResult.task.title,
            approvalId: nextResult.approval?.approvalId ?? null,
          };
          this.protocolBus.emit(
            {
              type: 'NEXT_TASK_PROPOSAL',
              senderRole: 'orchestrator',
              recipientRole: 'user',
              projectId,
              workspaceId: run.workspaceId,
              taskId: nextResult.task.taskId,
              payload: nextTaskProposal,
            },
            { expectedProjectId: projectId },
          );
        }
      }
    } else if (run.status === 'CORRECTION_REQUIRED') {
      this.policyService?.recordUsage(projectId, { correctionsDelta: 1 });
      this.protocolBus.emit(
        {
          type: 'CORRECTION_REQUEST',
          senderRole: 'supervisor',
          recipientRole: 'developer',
          projectId,
          workspaceId: run.workspaceId,
          taskId: run.taskId,
          runId: run.runId,
          attempt: run.attempts,
          payload: {
            nextAction: reviewed.run.reviewResult?.nextAction ?? 'Address review findings',
            correctionApprovalId: reviewed.correctionApproval?.approvalId ?? null,
          },
        },
        { expectedProjectId: projectId },
      );
    }

    return {
      run,
      review: reviewed.run?.reviewResult ?? null,
      correctionApproval: reviewed.correctionApproval ?? null,
      phaseGateReached,
      nextTaskProposal,
      state: this.getProjectWorkflowState(projectId),
    };
  }

  async cancelWorkflow(projectId, runId = null) {
    let cancelResult = null;
    if (runId) {
      cancelResult = await this.desktopTaskService.cancelRun(runId);
      const run = this.desktopTaskService.getRun(runId);
      if (run) {
        this._syncRunToSqlite(projectId, null, run);
      }
    }
    const queueCanceled = this.taskQueue.cancelQueueForProject(projectId);
    const activePlan = this.planService.getActivePlanForProject(projectId);
    this.protocolBus.emit(
      {
        type: 'RUN_CANCELED',
        senderRole: 'orchestrator',
        recipientRole: 'broadcast',
        projectId,
        workspaceId: activePlan?.plan?.workspace_id ?? projectId,
        runId: runId ?? null,
        payload: { canceledQueueItems: queueCanceled.canceledCount },
      },
      { expectedProjectId: projectId },
    );
    return { cancelResult, queueCanceled, state: this.getProjectWorkflowState(projectId) };
  }
}
