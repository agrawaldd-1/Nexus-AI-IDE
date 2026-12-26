import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  PermissionDeniedError,
  ProviderError,
  UnsupportedCapabilityError,
} from '../../shared/errors.js';
import {
  ReviewResultSchema,
  TASK_CONTRACT_VERSION,
  TaskResultSchema,
  TaskSpecSchema,
} from '../../shared/schemas/tasks.js';
import { redactSensitiveText } from '../../shared/security/redaction.js';
import { canonicalizeWorkspaceRoot } from '../../shared/security/workspace-guard.js';
import {
  collectWorkspaceEvidence,
  createSafeLocalCheckpoint,
} from '../verification/evidence-collector.js';
import {
  cancelAllVerifications,
  runApprovedVerification,
} from '../verification/command-registry.js';
import { extractJsonObject } from './supervisor-protocol.js';
import { RunJournal } from './run-journal.js';

function buildDeveloperPrompt(task, correction) {
  const base = [
    `Task ID: ${task.taskId}`,
    `Title: ${task.title}`,
    `Objective: ${task.objective}`,
    `Allowed Paths: ${(task.allowedPaths || ['.']).join(', ')}`,
    `Forbidden Paths: ${(task.forbiddenPaths || []).join(', ')}`,
    `Acceptance Criteria:\n${(task.acceptanceCriteria || []).map((c) => `- ${c}`).join('\n')}`,
  ];
  if (correction) {
    base.push(
      `CORRECTION REQUIRED:\nNext Action: ${correction.nextAction}\nFindings:\n${JSON.stringify(correction.findings ?? [], null, 2)}`,
    );
  }
  return base.join('\n\n');
}

function normalizeSeverity(sev) {
  const s = String(sev || 'error').toLowerCase();
  if (s === 'error' || s === 'warning' || s === 'suggestion') return s;
  if (s === 'critical' || s === 'high' || s === 'blocker') return 'error';
  if (s === 'medium') return 'warning';
  return 'suggestion';
}

function parseSupervisorReview(text, { taskId, runId, attempt, reviewerProvider }) {
  const raw = extractJsonObject(text);
  const findings = Array.isArray(raw.findings)
    ? raw.findings.map((f) => ({
        ...f,
        severity: normalizeSeverity(f?.severity),
      }))
    : [];
  return ReviewResultSchema.parse({
    schemaVersion: TASK_CONTRACT_VERSION,
    taskId,
    runId,
    attempt,
    reviewerProvider,
    reviewedAt: new Date().toISOString(),
    summary: raw.summary || 'Supervisor review completed.',
    ...raw,
    findings,
  });
}

function getDefaultRunsDir() {
  const base = process.env.LOCALAPPDATA || os.homedir();
  return path.join(base, 'NexusAIIDE', 'desktop-runs');
}

function normalizeAllowedPaths(allowedPaths, workspaceRoot) {
  const root = canonicalizeWorkspaceRoot(workspaceRoot);
  for (const rel of allowedPaths) {
    if (path.isAbsolute(rel) || rel.includes('..')) {
      throw new PermissionDeniedError(`Out-of-scope allowedPath "${rel}" rejected.`, {
        provider: 'task',
        code: 'invalid_allowed_path',
      });
    }
    const resolved = path.resolve(root, rel);
    if (!resolved.startsWith(root)) {
      throw new PermissionDeniedError(`Path "${rel}" escapes workspace root.`, {
        provider: 'task',
        code: 'workspace_escape',
      });
    }
  }
}

/**
 * Authoritative privileged control plane for desktop task proposals, approvals,
 * bounded Antigravity execution, isolated verification, Supervisor review, and run recovery.
 */
export class DesktopTaskService {
  /**
   * @param {object} opts
   * @param {import('../../providers/manager.js').ProviderManager} opts.providerManager
   * @param {import('../permissions/approval-service.js').ApprovalService} opts.approvalService
   * @param {import('../../server/services/event-hub.js').SseEventHub} opts.eventHub
   * @param {import('../workspace/workspace-service.js').WorkspaceService} [opts.workspaceService]
   * @param {string} [opts.runsDir]
   */
  constructor({
    providerManager,
    approvalService,
    eventHub,
    workspaceService,
    runsDir = getDefaultRunsDir(),
  }) {
    this.providerManager = providerManager;
    this.approvalService = approvalService;
    this.eventHub = eventHub;
    this.workspaceService = workspaceService;
    this.runsDir = path.resolve(runsDir);
    fs.mkdirSync(this.runsDir, { recursive: true });
    this.stateFile = path.join(this.runsDir, 'desktop-runs.json');

    /** @type {Map<string, object>} */
    this.tasks = new Map();
    /** @type {Map<string, object>} */
    this.runs = new Map();
    /** @type {Map<string, string>} */
    this.activeWorkspaceRuns = new Map();
    /** @type {Map<string, AbortController>} */
    this.activeControllers = new Map();

    this._loadAndReconcile();
  }

  _persist() {
    const payload = {
      schemaVersion: 1,
      tasks: [...this.tasks.values()],
      runs: [...this.runs.values()],
    };
    const tmp = `${this.stateFile}.${crypto.randomUUID()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf8');
    fs.renameSync(tmp, this.stateFile);
  }

  _loadAndReconcile() {
    if (!fs.existsSync(this.stateFile)) return;
    try {
      const raw = JSON.parse(fs.readFileSync(this.stateFile, 'utf8'));
      for (const t of raw.tasks ?? []) {
        this.tasks.set(t.taskId, t);
      }
      let dirty = false;
      for (const r of raw.runs ?? []) {
        if (
          r.status === 'IMPLEMENTING' ||
          r.status === 'VERIFYING' ||
          r.status === 'REVIEWING' ||
          r.status === 'CANCELING'
        ) {
          r.status = 'BLOCKED';
          r.recoveryRequired = true;
          r.error = 'Interrupted by prior application shutdown; inspect workspace before retrying.';
          r.endedAt = new Date().toISOString();
          dirty = true;
        }
        this.runs.set(r.runId, r);
      }
      if (dirty) this._persist();
    } catch {
      // Preserve clean startup if snapshot was corrupted.
    }
  }

  _emit(type, payload) {
    this.eventHub?.publish(type, payload);
  }

  _assertWorkspace(workspaceId) {
    if (!this.workspaceService) return null;
    const active = this.workspaceService.activeWorkspace;
    if (!active || active.id !== workspaceId) {
      throw new PermissionDeniedError(
        `Workspace "${workspaceId}" is not the currently approved active workspace.`,
        { provider: 'task', code: 'workspace_mismatch' },
      );
    }
    return active;
  }

  proposeTask({
    workspaceId,
    workspacePath,
    title,
    objective,
    allowedPaths = ['.'],
    forbiddenPaths = ['.env', '.git/', 'outside workspace'],
    acceptanceCriteria = ['Implementation matches objective', 'Required checks pass'],
    verification = [{ type: 'test', commandId: 'node-test', required: true }],
    dependencies = [],
    relevantContext = '',
    maxCorrections = 3,
    taskId = `task-${crypto.randomUUID().slice(0, 8)}`,
    planRevision = 1,
  }) {
    const activeWs = this._assertWorkspace(workspaceId);
    const resolvedRoot = canonicalizeWorkspaceRoot(activeWs?.path ?? workspacePath);
    normalizeAllowedPaths(allowedPaths, resolvedRoot);

    const taskSpec = TaskSpecSchema.parse({
      schemaVersion: TASK_CONTRACT_VERSION,
      taskId,
      projectId: workspaceId,
      planRevision,
      phaseId: 'phase-06',
      title,
      objective,
      allowedPaths,
      forbiddenPaths,
      dependencies,
      acceptanceCriteria,
      verification,
      requiresApproval: true,
      maxCorrections,
    });

    const taskRecord = {
      ...taskSpec,
      workspaceId,
      workspacePath: resolvedRoot,
      relevantContext: redactSensitiveText(String(relevantContext || '')).slice(0, 8000),
      status: 'PROPOSED',
      createdAt: new Date().toISOString(),
      latestRunId: null,
    };

    const approval = this.approvalService.requestApproval({
      taskId: taskSpec.taskId,
      runId: null,
      planRevision: taskSpec.planRevision,
      requestingAgent: 'supervisor',
      workspaceId,
      workspacePath: resolvedRoot,
      action: 'developer_task_dispatch',
      affectedPaths: taskSpec.allowedPaths,
      commandOrOperation: `Antigravity: ${taskSpec.title}`,
      reason: `Dispatch bounded implementation task "${taskSpec.title}" to Antigravity.`,
      risk: 'medium',
    });

    taskRecord.dispatchApprovalId = approval.approvalId;
    this.tasks.set(taskSpec.taskId, taskRecord);
    this._persist();

    this._emit('TASK_PROPOSED', {
      taskId: taskSpec.taskId,
      workspaceId,
      title: taskSpec.title,
      approvalId: approval.approvalId,
    });

    return {
      task: structuredClone(taskRecord),
      approval,
    };
  }

  getTask(taskId) {
    const t = this.tasks.get(taskId);
    return t ? structuredClone(t) : null;
  }

  listRuns({ workspaceId } = {}) {
    const list = [...this.runs.values()].filter((r) =>
      workspaceId ? r.workspaceId === workspaceId : true,
    );
    return structuredClone(list.sort((a, b) => b.startedAt.localeCompare(a.startedAt)));
  }

  getRun(runId) {
    const r = this.runs.get(runId);
    return r ? structuredClone(r) : null;
  }

  getRunEvidence(runId) {
    const r = this.runs.get(runId);
    if (!r) return null;
    return {
      runId: r.runId,
      taskId: r.taskId,
      status: r.status,
      agentResult: r.agentResult ?? null,
      evidence: r.evidence ?? null,
      verificationResults: r.verificationResults ?? [],
      reviewResult: r.reviewResult ?? null,
    };
  }

  async startAuthorizedTask({ taskId, approvalId, workspaceId, supervisorId = 'chatgpt' }) {
    const task = this.tasks.get(taskId);
    if (!task) {
      const err = new Error(`Task "${taskId}" not found.`);
      err.status = 404;
      err.code = 'task_not_found';
      throw err;
    }
    if (task.workspaceId !== workspaceId) {
      throw new PermissionDeniedError('Workspace mismatch for task start.', {
        provider: 'task',
        code: 'workspace_mismatch',
      });
    }
    this._assertWorkspace(workspaceId);

    if (this.activeWorkspaceRuns.has(workspaceId)) {
      const err = new PermissionDeniedError(
        'Another developer run is already active in this workspace (single-writer lock).',
        { provider: 'task', code: 'single_writer_conflict' },
      );
      err.status = 409;
      throw err;
    }

    if (
      task.status === 'IMPLEMENTING' ||
      task.status === 'VERIFYING' ||
      task.status === 'REVIEWING'
    ) {
      const err = new Error('Task is already in progress.');
      err.status = 409;
      err.code = 'duplicate_run_start';
      throw err;
    }

    // Consume the one-time developer_task_dispatch approval
    this.approvalService.consumeApproval(approvalId, {
      expectedTaskId: task.taskId,
      expectedPlanRevision: task.planRevision,
      expectedWorkspaceId: task.workspaceId,
      expectedAction: 'developer_task_dispatch',
    });

    const devAdapter = this.providerManager.getAdapter('antigravity');
    if (!devAdapter) {
      throw new UnsupportedCapabilityError('Antigravity developer adapter is unavailable.', {
        provider: 'antigravity',
        code: 'provider_unavailable',
      });
    }

    const runId = `run-${crypto.randomUUID().slice(0, 8)}`;
    const attempt = (task.attempts ?? 0) + 1;
    task.attempts = attempt;
    task.status = 'IMPLEMENTING';
    task.latestRunId = runId;

    const runRecord = {
      runId,
      taskId: task.taskId,
      workspaceId: task.workspaceId,
      workspacePath: task.workspacePath,
      supervisorId,
      developerId: 'antigravity',
      attempt,
      status: 'IMPLEMENTING',
      startedAt: new Date().toISOString(),
      endedAt: null,
      events: [],
      agentResult: null,
      evidence: null,
      verificationResults: [],
      reviewResult: null,
      verificationApprovalId: null,
      error: null,
      recoveryRequired: false,
    };

    const journal = new RunJournal(path.join(this.runsDir, `${runId}.jsonl`));
    const recordEvent = (type, payload) => {
      const entry = {
        eventId: crypto.randomUUID(),
        type,
        taskId: task.taskId,
        runId,
        timestamp: new Date().toISOString(),
        payload,
      };
      runRecord.events.push(entry);
      if (runRecord.events.length > 100) runRecord.events.shift();
      journal.append(type, payload);
      this._emit(type, { taskId: task.taskId, runId, ...payload });
    };

    this.runs.set(runId, runRecord);
    this.activeWorkspaceRuns.set(workspaceId, runId);
    const abortController = new AbortController();
    this.activeControllers.set(runId, abortController);
    this._persist();

    recordEvent('TASK_QUEUED', { attempt, title: task.title });
    recordEvent('DEVELOPER_STARTED', { provider: 'antigravity', workspacePath: task.workspacePath });

    // Execute Antigravity asynchronously so HTTP/IPC returns 202 immediately
    (async () => {
      try {
        const prompt = buildDeveloperPrompt(task, task.lastCorrection ?? null);
        const turn = await devAdapter.sendTurn(
          {
            projectId: task.workspaceId,
            taskId: task.taskId,
            runId,
            workspaceRoot: task.workspacePath,
            prompt,
            input: [{ role: 'user', content: prompt }],
          },
          (evt) => {
            if (evt.type === 'message_delta' && evt.payload?.delta) {
              recordEvent('PROVIDER_TEXT_DELTA', { delta: redactSensitiveText(evt.payload.delta) });
            } else if (evt.type === 'tool_started' || evt.type === 'tool_completed') {
              recordEvent('TOOL_ACTIVITY_SUMMARY', {
                toolType: evt.type,
                tool: evt.payload?.toolName || evt.payload?.name || 'tool',
                summary: redactSensitiveText(JSON.stringify(evt.payload ?? {})).slice(0, 240),
              });
            } else if (evt.type === 'warning') {
              recordEvent('PROVIDER_WARNING', {
                message: redactSensitiveText(String(evt.payload?.message ?? 'Warning')),
              });
            }
          },
          abortController.signal,
        );

        if (abortController.signal.aborted || turn.status === 'canceled') {
          runRecord.status = 'CANCELED';
          runRecord.endedAt = new Date().toISOString();
          task.status = 'CANCELED';
          this._persist();
          recordEvent('CANCELLATION_VERIFIED', { reason: 'User canceled run' });
          return;
        }

        if (turn.softDenied) {
          throw new PermissionDeniedError('Antigravity reported a soft-denial on tool execution.', {
            provider: 'antigravity',
            code: 'soft_denied',
          });
        }

        runRecord.agentResult = TaskResultSchema.parse({
          schemaVersion: TASK_CONTRACT_VERSION,
          taskId: task.taskId,
          runId,
          attempt: runRecord.attempt,
          status: 'completed',
          summary: redactSensitiveText(turn.text || 'Developer turn completed.'),
          claimedChangedFiles: turn.claimedChangedFiles ?? [],
          commandsExecuted: turn.commandsExecuted ?? [],
          providerSessionId: turn.providerSessionId ?? null,
          startedAt: runRecord.startedAt,
          completedAt: new Date().toISOString(),
        });

        recordEvent('DEVELOPER_COMPLETED', {
          summary: runRecord.agentResult.summary.slice(0, 300),
          usage: turn.usage ?? null,
        });

        // Independently collect local workspace evidence (fail-closed)
        const evidence = collectWorkspaceEvidence({
          workspaceRoot: task.workspacePath,
          taskSpec: task,
        });
        runRecord.evidence = evidence;
        recordEvent('FILE_CHANGE_OBSERVED', {
          changedFiles: evidence.actualChangedFiles,
          outOfScopeChangedFiles: evidence.outOfScopeChangedFiles,
        });

        if (evidence.outOfScopeChangedFiles?.length > 0) {
          runRecord.status = 'BLOCKED';
          runRecord.error = `Out-of-scope file changes detected: ${evidence.outOfScopeChangedFiles.join(', ')}`;
          runRecord.endedAt = new Date().toISOString();
          task.status = 'BLOCKED';
          this._persist();
          recordEvent('RUN_BLOCKED', { error: runRecord.error });
          return;
        }

        // Set status before requesting approval so SSE refresh sees AWAITING_VERIFICATION_APPROVAL
        const verifyCmd = task.verification?.[0]?.commandId ?? 'node-test';
        runRecord.status = 'AWAITING_VERIFICATION_APPROVAL';
        task.status = 'AWAITING_VERIFICATION_APPROVAL';
        this._persist();

        const verifyApproval = this.approvalService.requestApproval({
          taskId: task.taskId,
          runId,
          planRevision: task.planRevision,
          requestingAgent: 'orchestrator',
          workspaceId: task.workspaceId,
          workspacePath: task.workspacePath,
          action: 'verification_command_execution',
          affectedPaths: evidence.actualChangedFiles,
          commandOrOperation: verifyCmd,
          reason: `Run isolated verification "${verifyCmd}" on workspace changes.`,
          risk: 'medium',
        });

        runRecord.verificationApprovalId = verifyApproval.approvalId;
        this._persist();
      } catch (err) {
        const safeErr = redactSensitiveText(err?.message ?? 'Developer run failed.');
        runRecord.status = err?.code === 'soft_denied' ? 'BLOCKED' : 'FAILED';
        runRecord.error = safeErr;
        runRecord.endedAt = new Date().toISOString();
        task.status = runRecord.status;
        this._persist();
        recordEvent(runRecord.status === 'BLOCKED' ? 'RUN_BLOCKED' : 'RUN_FAILED', {
          error: safeErr,
          code: err?.code ?? 'run_failed',
        });
      } finally {
        this.activeWorkspaceRuns.delete(workspaceId);
        this.activeControllers.delete(runId);
      }
    })();

    return structuredClone(runRecord);
  }

  async executeVerification({ runId, approvalId }) {
    const runRecord = this.runs.get(runId);
    if (!runRecord) {
      const err = new Error('Run not found.');
      err.status = 404;
      throw err;
    }
    const task = this.tasks.get(runRecord.taskId);
    this._assertWorkspace(runRecord.workspaceId);

    this.approvalService.consumeApproval(approvalId, {
      expectedTaskId: task.taskId,
      expectedPlanRevision: task.planRevision,
      expectedWorkspaceId: task.workspaceId,
      expectedAction: 'verification_command_execution',
    });

    runRecord.status = 'VERIFYING';
    task.status = 'VERIFYING';
    this._persist();
    this._emit('VERIFICATION_STARTED', { taskId: task.taskId, runId });

    const abortController = new AbortController();
    this.activeControllers.set(runId, abortController);
    const results = [];

    try {
      for (const spec of task.verification ?? []) {
        const res = await runApprovedVerification({
          commandId: spec.commandId,
          targetFile: spec.targetFile,
          workspaceRoot: task.workspacePath,
          taskId: task.taskId,
          runId,
          abortSignal: abortController.signal,
        });
        results.push(res);
      }
      runRecord.verificationResults = results;
      runRecord.status = 'AWAITING_REVIEW';
      task.status = 'AWAITING_REVIEW';
      this._persist();

      this._emit('VERIFICATION_COMPLETED', {
        taskId: task.taskId,
        runId,
        allPassed: results.every((r) => r.passed),
        results,
      });

      return structuredClone(runRecord);
    } catch (err) {
      runRecord.status = err?.code === 'termination_unverified' ? 'BLOCKED' : 'FAILED';
      runRecord.error = redactSensitiveText(err?.message ?? 'Verification failed.');
      runRecord.endedAt = new Date().toISOString();
      task.status = runRecord.status;
      this._persist();
      this._emit('RUN_FAILED', { taskId: task.taskId, runId, error: runRecord.error });
      throw err;
    } finally {
      this.activeControllers.delete(runId);
    }
  }

  async runSupervisorReview({ runId }) {
    const runRecord = this.runs.get(runId);
    if (!runRecord) {
      const err = new Error('Run not found.');
      err.status = 404;
      throw err;
    }
    const task = this.tasks.get(runRecord.taskId);
    const supAdapter = this.providerManager.getAdapter(runRecord.supervisorId || 'chatgpt');
    if (!supAdapter) {
      throw new UnsupportedCapabilityError('Selected Supervisor adapter is unavailable.', {
        provider: runRecord.supervisorId,
        code: 'provider_unavailable',
      });
    }

    runRecord.status = 'REVIEWING';
    task.status = 'REVIEWING';
    this._persist();
    this._emit('SUPERVISOR_REVIEW_STARTED', {
      taskId: task.taskId,
      runId,
      supervisor: runRecord.supervisorId,
    });

    // Refresh local evidence right before review
    const evidence = collectWorkspaceEvidence({
      workspaceRoot: task.workspacePath,
      taskSpec: task,
      verificationResults: runRecord.verificationResults ?? [],
    });
    runRecord.evidence = evidence;

    const requiredFailed = (runRecord.verificationResults ?? []).some((v) => !v.passed);
    const reviewPrompt = [
      'Review the following task implementation strictly from the independent local evidence.',
      'Return ONLY valid JSON matching ReviewResultSchema: { schemaVersion: 1, taskId, runId, attempt, reviewerProvider, verdict ("PASS"|"CHANGES_REQUIRED"|"BLOCKED"), summary, findings: [{ severity ("error"|"warning"|"suggestion"), criterion, path, evidence, suggestedFix }], missingEvidence: [], correctionPrompt: null|string, nextAction ("advance"|"correct"|"block"), reviewedAt }.',
      `Task: ${JSON.stringify({ taskId: task.taskId, title: task.title, objective: task.objective, acceptanceCriteria: task.acceptanceCriteria })}`,
      `Changed Files: ${JSON.stringify(evidence.actualChangedFiles)}`,
      `Git Diff:\n${(evidence.gitDiff || '').slice(0, 8000)}`,
      `File Snippets:\n${JSON.stringify(evidence.fileSnippets || [], null, 2).slice(0, 8000)}`,
      `Verification Results: ${JSON.stringify(runRecord.verificationResults)}`,
    ].join('\n\n');

    const turn = await supAdapter.sendTurn({
      projectId: task.workspaceId,
      taskId: task.taskId,
      runId,
      instructions:
        'You are the Supervisor reviewer. Output only valid JSON for ReviewResult. Never issue PASS if tests failed.',
      prompt: reviewPrompt,
      input: [{ role: 'user', content: reviewPrompt }],
    });

    let review = parseSupervisorReview(turn.text, {
      taskId: task.taskId,
      runId,
      attempt: runRecord.attempt,
      reviewerProvider: runRecord.supervisorId || 'chatgpt',
    });

    // Authoritative deterministic gate: Supervisor PASS cannot override failed tests or out-of-scope edits!
    if (review.verdict === 'PASS' && (requiredFailed || evidence.outOfScopeChangedFiles?.length > 0)) {
      review = {
        ...review,
        verdict: 'CHANGES_REQUIRED',
        findings: [
          ...review.findings,
          {
            severity: 'error',
            criterion: 'Deterministic verification gate',
            path: evidence.actualChangedFiles[0] ?? '.',
            evidence: requiredFailed
              ? 'Required deterministic verification command failed.'
              : 'Out-of-scope files modified.',
            suggestedFix: 'Fix failing tests/implementation within allowedPaths.',
          },
        ],
        correctionPrompt: 'Fix failing tests/implementation within allowedPaths.',
        nextAction: 'correct',
      };
    }

    runRecord.reviewResult = review;
    this._emit('SUPERVISOR_REVIEW_COMPLETED', {
      taskId: task.taskId,
      runId,
      verdict: review.verdict,
      findingsCount: review.findings.length,
    });

    if (review.verdict === 'PASS') {
      runRecord.status = 'TASK_VERIFIED';
      runRecord.endedAt = new Date().toISOString();
      task.status = 'TASK_VERIFIED';
      this._persist();
      this._emit('TASK_VERIFIED', { taskId: task.taskId, runId });
      this._emit('PROJECT_RUN_COMPLETED', { taskId: task.taskId, runId });
      return { run: structuredClone(runRecord), correctionApproval: null };
    }

    if (review.verdict === 'BLOCKED' || task.attempts >= task.maxCorrections + 1) {
      runRecord.status = 'BLOCKED';
      runRecord.error =
        review.verdict === 'BLOCKED'
          ? 'Supervisor returned BLOCKED.'
          : `Correction limit (${task.maxCorrections}) exhausted.`;
      runRecord.endedAt = new Date().toISOString();
      task.status = 'BLOCKED';
      this._persist();
      this._emit('RUN_BLOCKED', { taskId: task.taskId, runId, error: runRecord.error });
      return { run: structuredClone(runRecord), correctionApproval: null };
    }

    // Bounded correction requested -> requires fresh explicit approval!
    task.lastCorrection = {
      findings: review.findings,
      nextAction: review.nextAction,
    };
    const correctionApproval = this.approvalService.requestApproval({
      taskId: task.taskId,
      runId,
      planRevision: task.planRevision,
      requestingAgent: runRecord.supervisorId,
      workspaceId: task.workspaceId,
      workspacePath: task.workspacePath,
      action: 'developer_task_dispatch',
      affectedPaths: task.allowedPaths,
      commandOrOperation: `Correction attempt ${task.attempts + 1}: ${task.title}`,
      reason: review.nextAction || 'Apply Supervisor-requested bounded correction.',
      risk: 'medium',
    });

    task.dispatchApprovalId = correctionApproval.approvalId;
    runRecord.status = 'CORRECTION_REQUIRED';
    task.status = 'CORRECTION_REQUIRED';
    this._persist();
    this._emit('CORRECTION_REQUESTED', {
      taskId: task.taskId,
      runId,
      approvalId: correctionApproval.approvalId,
      nextAction: review.nextAction,
    });

    return { run: structuredClone(runRecord), correctionApproval };
  }

  async createTaskCheckpoint({ runId, approvalId }) {
    const runRecord = this.runs.get(runId);
    if (!runRecord) {
      const err = new Error('Run not found.');
      err.status = 404;
      throw err;
    }
    const task = this.tasks.get(runRecord.taskId);
    this._assertWorkspace(runRecord.workspaceId);

    this.approvalService.consumeApproval(approvalId, {
      expectedTaskId: task.taskId,
      expectedPlanRevision: task.planRevision,
      expectedWorkspaceId: task.workspaceId,
      expectedAction: 'local_checkpoint_creation',
    });

    return createSafeLocalCheckpoint({
      workspaceRoot: task.workspacePath,
      allowedPaths: task.allowedPaths,
      message: `nexus(checkpoint): ${task.taskId} (${runId})`,
    });
  }

  async cancelRun(runId) {
    const runRecord = this.runs.get(runId);
    if (!runRecord) {
      const err = new Error('Run not found.');
      err.status = 404;
      throw err;
    }
    const task = this.tasks.get(runRecord.taskId);
    this._emit('CANCELLATION_REQUESTED', { taskId: runRecord.taskId, runId });

    const controller = this.activeControllers.get(runId);
    if (controller) {
      controller.abort();
    }

    const devAdapter = this.providerManager.getAdapter('antigravity');
    let devCancel = { terminationVerified: true };
    if (devAdapter && typeof devAdapter.cancelRun === 'function') {
      devCancel = await devAdapter.cancelRun(runId).catch(() => ({ terminationVerified: false }));
    }
    const verifyCancels = await cancelAllVerifications();
    const allVerified =
      (devCancel?.terminationVerified ?? true) && verifyCancels.every((v) => v.terminationVerified);

    this.approvalService.cancelForTask(runRecord.taskId);
    this.activeWorkspaceRuns.delete(runRecord.workspaceId);
    this.activeControllers.delete(runId);

    runRecord.status = allVerified ? 'CANCELED' : 'BLOCKED';
    runRecord.endedAt = new Date().toISOString();
    if (!allVerified) {
      runRecord.error = 'Process-tree termination could not be verified; further writes blocked.';
    }
    if (task) task.status = runRecord.status;
    this._persist();

    this._emit(allVerified ? 'CANCELLATION_VERIFIED' : 'RUN_BLOCKED', {
      taskId: runRecord.taskId,
      runId,
      terminationVerified: allVerified,
    });

    return {
      runId,
      status: runRecord.status,
      terminationVerified: allVerified,
    };
  }

  async cancelAll() {
    for (const runId of [...this.activeControllers.keys()]) {
      await this.cancelRun(runId).catch(() => {});
    }
  }
}
