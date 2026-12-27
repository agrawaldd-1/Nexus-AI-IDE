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
  cancelVerificationForRun,
  getActiveVerificationPids,
  runApprovedVerification,
} from '../verification/command-registry.js';
import { DurableLockManager } from '../workspace/lock-manager.js';
import { extractJsonObject } from './supervisor-protocol.js';
import { RunJournal } from './run-journal.js';

export const ALLOWED_RUN_TRANSITIONS = Object.freeze({
  IMPLEMENTING: new Set(['AWAITING_VERIFICATION_APPROVAL', 'CANCELING', 'CANCELED', 'BLOCKED', 'FAILED']),
  AWAITING_VERIFICATION_APPROVAL: new Set(['VERIFYING', 'CANCELING', 'CANCELED', 'BLOCKED']),
  VERIFYING: new Set(['AWAITING_REVIEW', 'CANCELING', 'CANCELED', 'BLOCKED', 'FAILED']),
  AWAITING_REVIEW: new Set(['REVIEWING', 'CANCELING', 'CANCELED', 'BLOCKED']),
  REVIEWING: new Set(['TASK_VERIFIED', 'CORRECTION_REQUIRED', 'CANCELING', 'CANCELED', 'BLOCKED', 'FAILED']),
  CORRECTION_REQUIRED: new Set(['IMPLEMENTING', 'CANCELING', 'CANCELED', 'BLOCKED']),
  CANCELING: new Set(['CANCELED', 'BLOCKED']),
  TASK_VERIFIED: new Set([]),
  CANCELED: new Set([]),
  BLOCKED: new Set([]),
  FAILED: new Set([]),
});

function computeEvidenceDigest(evidence) {
  if (evidence?.snapshotDigest) {
    return evidence.snapshotDigest;
  }
  const canonical = {
    gitStatus: evidence?.gitStatus ?? '',
    gitDiff: evidence?.gitDiff ?? '',
    actualChangedFiles: [...(evidence?.actualChangedFiles ?? [])].sort(),
    fileHashes: evidence?.fileHashes ?? {},
  };
  return crypto.createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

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
  const s = String(sev ?? '').trim().toLowerCase();
  if (s === 'error' || s === 'warning' || s === 'suggestion') return s;
  if (s === 'critical' || s === 'high' || s === 'blocker') return 'error';
  if (s === 'medium') return 'warning';
  if (s === 'low' || s === 'info') return 'suggestion';
  throw new ProviderError(`Malformed or unknown review severity: "${sev}".`, {
    provider: 'supervisor',
    code: 'malformed_review_severity',
  });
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
    lockManager,
    db = null,
    reviewEngine = null,
    adapterRegistry = null,
  }) {
    this.providerManager = providerManager;
    this.approvalService = approvalService;
    this.eventHub = eventHub;
    this.workspaceService = workspaceService;
    this.db = db;
    this.reviewEngine = reviewEngine;
    this.adapterRegistry = adapterRegistry;
    this.runsDir = path.resolve(runsDir);
    fs.mkdirSync(this.runsDir, { recursive: true });
    this.stateFile = path.join(this.runsDir, 'desktop-runs.json');

    /** @type {Map<string, object>} */
    this.tasks = new Map();
    /** @type {Map<string, object>} */
    this.runs = new Map();
    /** @type {DurableLockManager} */
    this.lockManager =
      lockManager ?? new DurableLockManager(path.join(this.runsDir, 'workspace-locks.json'), { db: this.db });
    /** @type {Map<string, string>} */
    this.runLockTokens = new Map();
    /** @type {Map<string, AbortController>} */
    this.activeControllers = new Map();
    /** @type {Map<string, Promise<void>>} */
    this.activeRunPromises = new Map();
    /** @type {Set<string>} */
    this.inFlightRunOps = new Set();

    this._loadAndReconcile();
  }

  async waitForRunIdle(runId) {
    const p = this.activeRunPromises.get(runId);
    if (p) await p;
    return this.getRun(runId);
  }

  _persistToSqlite() {
    if (!this.db) return;
    const now = new Date().toISOString();
    this.db.transaction(() => {
      const taskStmt = this.db.prepare(
        `INSERT INTO desktop_tasks (task_id, project_id, plan_revision, status, attempts, payload_json, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(task_id) DO UPDATE SET
           plan_revision = excluded.plan_revision,
           status = excluded.status,
           attempts = excluded.attempts,
           payload_json = excluded.payload_json,
           updated_at = excluded.updated_at`,
      );
      for (const t of this.tasks.values()) {
        taskStmt.run(
          t.taskId,
          t.workspaceId,
          t.planRevision ?? 1,
          t.status,
          t.attempts ?? 0,
          JSON.stringify(t),
          now,
        );
      }

      const runStmt = this.db.prepare(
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
      );
      for (const r of this.runs.values()) {
        runStmt.run(
          r.runId,
          r.taskId,
          r.workspaceId,
          r.workspaceId,
          r.workspacePath ?? '',
          r.supervisorId ?? 'chatgpt',
          r.developerId ?? 'antigravity',
          r.attempt ?? 1,
          r.status,
          r.verifiedEvidenceDigest ?? null,
          r.terminationVerified == null ? null : r.terminationVerified ? 1 : 0,
          r.recoveryRequired ? 1 : 0,
          r.error ?? null,
          JSON.stringify(r),
          r.startedAt,
          r.endedAt ?? null,
        );
      }
    });
  }

  _persist() {
    this._persistToSqlite();
    if (this.db) return; // SQLite is authoritative when db is configured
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
    if (this.db) {
      try {
        const taskRows = this.db.prepare('SELECT payload_json FROM desktop_tasks').all();
        for (const row of taskRows) {
          try {
            const t = JSON.parse(row.payload_json);
            if (t?.taskId) this.tasks.set(t.taskId, t);
          } catch {
            // Skip corrupted row
          }
        }
      } catch {
        // desktop_tasks table may not exist in older mocked DBs
      }

      const runRows = this.db.prepare('SELECT payload_json FROM runs').all();
      let dirty = false;
      for (const row of runRows) {
        try {
          const r = JSON.parse(row.payload_json);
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
            const linkedTask = this.tasks.get(r.taskId);
            if (linkedTask) {
              linkedTask.status = 'BLOCKED';
            }
            dirty = true;
          }
          this.runs.set(r.runId, r);
        } catch {
          // Skip corrupted row
        }
      }
      if (dirty) this._persistToSqlite();
      return;
    }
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

  _transitionRun(runRecord, nextStatus) {
    const allowed = ALLOWED_RUN_TRANSITIONS[runRecord.status];
    if (!allowed || !allowed.has(nextStatus)) {
      const err = new PermissionDeniedError(
        `Invalid run state transition: "${runRecord.status}" -> "${nextStatus}".`,
        { provider: 'orchestrator', code: 'invalid_state_transition' },
      );
      err.status = 409;
      throw err;
    }
    runRecord.status = nextStatus;
  }

  _isCanceledOrStopped(runRecord, abortController) {
    return (
      abortController?.signal?.aborted ||
      runRecord.status === 'CANCELED' ||
      runRecord.status === 'CANCELING' ||
      runRecord.status === 'BLOCKED'
    );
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
      attempts: 0,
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
      commandArgs: ['antigravity', taskSpec.taskId, `attempt:1`],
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

    if (task.status !== 'PROPOSED' && task.status !== 'CORRECTION_REQUIRED') {
      const err = new PermissionDeniedError(
        `Task "${taskId}" cannot be started from state "${task.status}".`,
        { provider: 'orchestrator', code: 'invalid_state_transition' },
      );
      err.status = 409;
      throw err;
    }

    if ((task.attempts ?? 0) >= (task.maxCorrections ?? 3) + 1) {
      const err = new PermissionDeniedError(
        `Correction limit (${task.maxCorrections}) exhausted for task "${taskId}".`,
        { provider: 'orchestrator', code: 'correction_limit_exhausted' },
      );
      err.status = 409;
      throw err;
    }

    if (this.lockManager.hasLock(workspaceId)) {
      const existing = this.lockManager.getLock(workspaceId);
      const err = new PermissionDeniedError(
        `Another developer run (${existing?.runId}) holds the durable workspace lock (status=${existing?.status}).`,
        { provider: 'task', code: 'single_writer_conflict' },
      );
      err.status = 409;
      throw err;
    }

    const nextAttempt = (task.attempts ?? 0) + 1;
    const expectedRunIdForApproval = task.status === 'CORRECTION_REQUIRED' ? task.latestRunId : null;

    // Consume the one-time, digest-verified developer_task_dispatch approval
    this.approvalService.consumeApproval(approvalId, {
      expectedTaskId: task.taskId,
      expectedRunId: expectedRunIdForApproval,
      expectedPlanRevision: task.planRevision,
      expectedWorkspaceId: task.workspaceId,
      expectedAction: 'developer_task_dispatch',
      expectedCommandOrOperation:
        task.status === 'CORRECTION_REQUIRED'
          ? `Correction attempt ${nextAttempt}: ${task.title}`
          : `Antigravity: ${task.title}`,
      expectedCommandArgs: ['antigravity', task.taskId, `attempt:${nextAttempt}`],
      expectedAffectedPaths: task.allowedPaths,
    });

    const devAdapter = this.providerManager.getAdapter('antigravity');
    if (!devAdapter) {
      throw new UnsupportedCapabilityError('Antigravity developer adapter is unavailable.', {
        provider: 'antigravity',
        code: 'provider_unavailable',
      });
    }

    const runId = `run-${crypto.randomUUID().slice(0, 8)}`;
    task.attempts = nextAttempt;
    task.status = 'IMPLEMENTING';
    task.latestRunId = runId;

    const runRecord = {
      runId,
      taskId: task.taskId,
      workspaceId: task.workspaceId,
      workspacePath: task.workspacePath,
      supervisorId,
      developerId: 'antigravity',
      attempt: nextAttempt,
      status: 'IMPLEMENTING',
      startedAt: new Date().toISOString(),
      endedAt: null,
      events: [],
      agentResult: null,
      evidence: null,
      evidenceDigest: null,
      verifiedEvidenceDigest: null,
      verificationResults: [],
      reviewResult: null,
      verificationApprovalId: null,
      error: null,
      recoveryRequired: false,
      terminationVerified: null,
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
    const lock = this.lockManager.acquireLock({
      workspaceId,
      workspacePath: task.workspacePath,
      runId,
      taskId: task.taskId,
    });
    this.runLockTokens.set(runId, lock.ownerToken);
    const abortController = new AbortController();
    this.activeControllers.set(runId, abortController);
    this._persist();

    recordEvent('TASK_QUEUED', { attempt: nextAttempt, title: task.title });
    recordEvent('DEVELOPER_STARTED', { provider: 'antigravity', workspacePath: task.workspacePath });

    // Capture pre-execution dirty files and their hashes to detect modifications to already-dirty files
    let preExistingDirtyHashes = {};
    try {
      const preEvidence = collectWorkspaceEvidence({
        workspaceRoot: task.workspacePath,
        taskSpec: task,
      });
      preExistingDirtyHashes = preEvidence?.fileHashes ?? {};
    } catch {
      preExistingDirtyHashes = {};
    }
    runRecord.preExistingDirtyHashes = preExistingDirtyHashes;

    // Execute Antigravity asynchronously so HTTP/IPC returns 202 immediately
    const devPromise = (async () => {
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
            if (this._isCanceledOrStopped(runRecord, abortController)) return;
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

        // Guard against delayed async provider resolution overwriting CANCELED/CANCELING/BLOCKED
        if (this._isCanceledOrStopped(runRecord, abortController) || turn.status === 'canceled') {
          if (runRecord.status === 'IMPLEMENTING') {
            this._transitionRun(runRecord, 'CANCELED');
            runRecord.endedAt = new Date().toISOString();
            task.status = 'CANCELED';
            this._persist();
            recordEvent('CANCELLATION_VERIFIED', { reason: 'Run canceled' });
          }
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
        runRecord.evidenceDigest = computeEvidenceDigest(evidence);
        recordEvent('FILE_CHANGE_OBSERVED', {
          changedFiles: evidence.actualChangedFiles,
          outOfScopeChangedFiles: evidence.outOfScopeChangedFiles,
        });

        if (evidence.outOfScopeChangedFiles?.length > 0) {
          this._transitionRun(runRecord, 'BLOCKED');
          runRecord.error = `Out-of-scope file changes detected: ${evidence.outOfScopeChangedFiles.join(', ')}`;
          runRecord.endedAt = new Date().toISOString();
          task.status = 'BLOCKED';
          this._persist();
          recordEvent('RUN_BLOCKED', { error: runRecord.error });
          return;
        }

        // Transition BEFORE publishing APPROVAL_REQUIRED so SSE subscribers see AWAITING_VERIFICATION_APPROVAL
        const verifyCmd = task.verification?.[0]?.commandId ?? 'node-test';
        const verifyArgs = (task.verification ?? []).map((v) => v.commandId);
        this._transitionRun(runRecord, 'AWAITING_VERIFICATION_APPROVAL');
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
          commandArgs: verifyArgs,
          reason: `Run isolated verification "${verifyCmd}" on workspace changes.`,
          risk: 'medium',
        });

        runRecord.verificationApprovalId = verifyApproval.approvalId;
        this._persist();
      } catch (err) {
        if (this._isCanceledOrStopped(runRecord, abortController)) return;
        const safeErr = redactSensitiveText(err?.message ?? 'Developer run failed.');
        if (ALLOWED_RUN_TRANSITIONS[runRecord.status]?.has(err?.code === 'soft_denied' ? 'BLOCKED' : 'FAILED')) {
          this._transitionRun(runRecord, err?.code === 'soft_denied' ? 'BLOCKED' : 'FAILED');
        }
        runRecord.error = safeErr;
        runRecord.endedAt = new Date().toISOString();
        task.status = runRecord.status;
        this._persist();
        recordEvent(runRecord.status === 'BLOCKED' ? 'RUN_BLOCKED' : 'RUN_FAILED', {
          error: safeErr,
          code: err?.code ?? 'run_failed',
        });
      } finally {
        // Release durable workspace lock ONLY if run is NOT mid-cancel and termination was NOT unverified
        if (runRecord.status !== 'CANCELING' && runRecord.terminationVerified !== false) {
          const token = this.runLockTokens.get(runId);
          if (token && this.lockManager.getLock(workspaceId)?.runId === runId) {
            this.lockManager.releaseLock({ workspaceId, runId, ownerToken: token });
            this.runLockTokens.delete(runId);
          }
        }
        this.activeControllers.delete(runId);
        this.activeRunPromises.delete(runId);
      }
    })();
    this.activeRunPromises.set(runId, devPromise);

    return structuredClone(runRecord);
  }

  async executeVerification({ runId, approvalId }) {
    const runRecord = this.runs.get(runId);
    if (!runRecord) {
      const err = new Error('Run not found.');
      err.status = 404;
      throw err;
    }
    if (this.inFlightRunOps.has(runId)) {
      const err = new PermissionDeniedError('Another operation is already in progress for this run.', {
        provider: 'orchestrator',
        code: 'operation_in_progress',
      });
      err.status = 409;
      throw err;
    }
    if (runRecord.status !== 'AWAITING_VERIFICATION_APPROVAL') {
      const err = new PermissionDeniedError(
        `Cannot execute verification in run state "${runRecord.status}".`,
        { provider: 'orchestrator', code: 'invalid_state_transition' },
      );
      err.status = 409;
      throw err;
    }

    const task = this.tasks.get(runRecord.taskId);
    this._assertWorkspace(runRecord.workspaceId);

    const evidenceNow = collectWorkspaceEvidence({
      workspaceRoot: task.workspacePath,
      taskSpec: task,
    });
    const verifyCmd = task.verification?.[0]?.commandId ?? 'node-test';
    const verifyArgs = (task.verification ?? []).map((v) => v.commandId);

    this.approvalService.consumeApproval(approvalId, {
      expectedTaskId: task.taskId,
      expectedRunId: runId,
      expectedPlanRevision: task.planRevision,
      expectedWorkspaceId: task.workspaceId,
      expectedAction: 'verification_command_execution',
      expectedCommandOrOperation: verifyCmd,
      expectedCommandArgs: verifyArgs,
      expectedAffectedPaths: runRecord.evidence?.actualChangedFiles ?? evidenceNow.actualChangedFiles,
    });

    this.inFlightRunOps.add(runId);
    this._transitionRun(runRecord, 'VERIFYING');
    task.status = 'VERIFYING';
    this._persist();
    this._emit('VERIFICATION_STARTED', { taskId: task.taskId, runId });

    const abortController = new AbortController();
    this.activeControllers.set(runId, abortController);
    const results = [];

    try {
      const preVerifySnapshot = collectWorkspaceEvidence({
        workspaceRoot: task.workspacePath,
        taskSpec: task,
      });
      for (const spec of task.verification ?? []) {
        if (this._isCanceledOrStopped(runRecord, abortController)) break;
        const specId = spec.verificationSpecId ?? `${spec.commandId}:${spec.targetFile ?? '*'}`;
        const res = await runApprovedVerification({
          verificationSpecId: specId,
          commandId: spec.commandId,
          targetFile: spec.targetFile,
          required: spec.required !== false,
          workspaceRoot: task.workspacePath,
          workspaceId: task.workspaceId,
          planRevision: task.planRevision,
          taskRevision: task.taskRevision ?? 1,
          taskId: task.taskId,
          runId,
          attempt: runRecord.attempt,
          snapshotDigest: preVerifySnapshot.snapshotDigest,
          abortSignal: abortController.signal,
        });
        results.push(res);
      }

      if (this._isCanceledOrStopped(runRecord, abortController)) {
        return structuredClone(runRecord);
      }

      // Bind verification results to the exact workspace evidence snapshot
      const postVerifyEvidence = collectWorkspaceEvidence({
        workspaceRoot: task.workspacePath,
        taskSpec: task,
        verificationResults: results,
      });
      runRecord.evidence = postVerifyEvidence;
      runRecord.verifiedEvidenceDigest = computeEvidenceDigest(postVerifyEvidence);
      runRecord.verificationResults = results;

      this._transitionRun(runRecord, 'AWAITING_REVIEW');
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
      if (this._isCanceledOrStopped(runRecord, abortController)) {
        return structuredClone(runRecord);
      }
      const next = err?.code === 'termination_unverified' || err?.code === 'verification_isolation_insufficient'
        ? 'BLOCKED'
        : 'FAILED';
      if (ALLOWED_RUN_TRANSITIONS[runRecord.status]?.has(next)) {
        this._transitionRun(runRecord, next);
      }
      runRecord.error = redactSensitiveText(err?.message ?? 'Verification failed.');
      runRecord.endedAt = new Date().toISOString();
      task.status = runRecord.status;
      this._persist();
      this._emit(next === 'BLOCKED' ? 'RUN_BLOCKED' : 'RUN_FAILED', {
        taskId: task.taskId,
        runId,
        error: runRecord.error,
      });
      throw err;
    } finally {
      this.inFlightRunOps.delete(runId);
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
    if (this.inFlightRunOps.has(runId)) {
      const err = new PermissionDeniedError('Another operation is already in progress for this run.', {
        provider: 'orchestrator',
        code: 'operation_in_progress',
      });
      err.status = 409;
      throw err;
    }
    if (runRecord.status !== 'AWAITING_REVIEW') {
      const err = new PermissionDeniedError(
        `Cannot run Supervisor review in run state "${runRecord.status}".`,
        { provider: 'orchestrator', code: 'invalid_state_transition' },
      );
      err.status = 409;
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

    this.inFlightRunOps.add(runId);
    this._transitionRun(runRecord, 'REVIEWING');
    task.status = 'REVIEWING';
    this._persist();
    this._emit('SUPERVISOR_REVIEW_STARTED', {
      taskId: task.taskId,
      runId,
      supervisor: runRecord.supervisorId,
    });

    const abortController = new AbortController();
    this.activeControllers.set(runId, abortController);

    try {
      // Refresh local evidence and check whether files changed since verification (stale verification check)
      const evidence = collectWorkspaceEvidence({
        workspaceRoot: task.workspacePath,
        taskSpec: task,
        verificationResults: runRecord.verificationResults ?? [],
      });
      const currentDigest = computeEvidenceDigest(evidence);
      const verificationStale =
        !runRecord.verifiedEvidenceDigest || currentDigest !== runRecord.verifiedEvidenceDigest;
      runRecord.evidence = evidence;

      const requiredSpecs = (task.verification ?? []).filter((v) => v.required !== false);
      const executedBySpecId = new Map(
        (runRecord.verificationResults ?? []).map((v) => [
          v.verificationSpecId ?? `${v.commandId}:${v.targetFile ?? '*'}`,
          v,
        ]),
      );
      const missingOrFailedRequired =
        requiredSpecs.length === 0 ||
        requiredSpecs.some((spec) => {
          const specId = spec.verificationSpecId ?? `${spec.commandId}:${spec.targetFile ?? '*'}`;
          const res = executedBySpecId.get(specId);
          return !res || !res.passed || res.exitCode !== 0 || res.timedOut;
        });

      const reviewPrompt = [
        'Review the following task implementation strictly from the independent local evidence.',
        'Return ONLY valid JSON matching ReviewResultSchema: { schemaVersion: 1, taskId, runId, attempt, reviewerProvider, verdict ("PASS"|"CHANGES_REQUIRED"|"BLOCKED"), summary, findings: [{ severity ("error"|"warning"|"suggestion"), criterion, path, evidence, suggestedFix }], missingEvidence: [], correctionPrompt: null|string, nextAction ("advance"|"correct"|"block"), reviewedAt }.',
        `Task: ${JSON.stringify({ taskId: task.taskId, title: task.title, objective: task.objective, acceptanceCriteria: task.acceptanceCriteria })}`,
        `Changed Files: ${JSON.stringify(evidence.actualChangedFiles)}`,
        `Git Diff:\n${(evidence.gitDiff || '').slice(0, 8000)}`,
        `File Snippets:\n${JSON.stringify(evidence.fileSnippets || [], null, 2).slice(0, 8000)}`,
        `Verification Results: ${JSON.stringify(runRecord.verificationResults)}`,
      ].join('\n\n');

      const turn = await supAdapter.sendTurn(
        {
          projectId: task.workspaceId,
          taskId: task.taskId,
          runId,
          instructions:
            'You are the Supervisor reviewer. Output only valid JSON for ReviewResult. Never issue PASS if tests failed.',
          prompt: reviewPrompt,
          input: [{ role: 'user', content: reviewPrompt }],
        },
        undefined,
        abortController.signal,
      );

      if (this._isCanceledOrStopped(runRecord, abortController)) {
        return { run: structuredClone(runRecord), correctionApproval: null };
      }

      let review = parseSupervisorReview(turn.text, {
        taskId: task.taskId,
        runId,
        attempt: runRecord.attempt,
        reviewerProvider: runRecord.supervisorId || 'chatgpt',
      });

      // Compare pre-existing dirty file hashes vs post-execution hashes
      const preHashes = runRecord.preExistingDirtyHashes ?? {};
      const postHashes = evidence.fileHashes ?? {};
      const preExistingUnchanged = [];
      for (const [f, h] of Object.entries(preHashes)) {
        if (postHashes[f] === h) {
          preExistingUnchanged.push(f);
        }
      }

      let gateResult = null;
      if (this.reviewEngine) {
        const manifest = this.reviewEngine.buildEvidenceManifest({
          runId,
          taskId: task.taskId,
          workspaceRoot: task.workspacePath,
          evidence,
          preExistingDirtyFiles: preExistingUnchanged,
          verificationResults: runRecord.verificationResults ?? [],
        });
        gateResult = this.reviewEngine.evaluateCompletionGates({
          manifest,
          verificationResults: runRecord.verificationResults ?? [],
          reviewResult: review,
        });
        this.reviewEngine.recordReview({
          runId,
          taskId: task.taskId,
          projectId: task.workspaceId,
          reviewerProvider: runRecord.supervisorId || 'chatgpt',
          evidenceDigest: runRecord.verifiedEvidenceDigest ?? evidence.snapshotDigest,
          reviewResult: review,
          gateResult,
        });
      }

      // Authoritative deterministic gate: never allow PASS if verification is missing, failed, stale, out-of-scope, or ReviewEngine blocked!
      if (
        review.verdict === 'PASS' &&
        (missingOrFailedRequired ||
          verificationStale ||
          evidence.outOfScopeChangedFiles?.length > 0 ||
          (gateResult && !gateResult.passed))
      ) {
        review = {
          ...review,
          verdict: verificationStale ? 'BLOCKED' : 'CHANGES_REQUIRED',
          findings: [
            ...review.findings,
            ...(gateResult?.blockingReasons ?? []).map((reason) => ({
              severity: 'error',
              criterion: 'Deterministic completion gate',
              path: evidence.actualChangedFiles[0] ?? '.',
              evidence: reason,
              suggestedFix: 'Address blocking review/verification gate findings.',
            })),
            ...(missingOrFailedRequired || verificationStale || evidence.outOfScopeChangedFiles?.length > 0
              ? [
                  {
                    severity: 'error',
                    criterion: 'Deterministic verification gate',
                    path: evidence.actualChangedFiles[0] ?? '.',
                    evidence: verificationStale
                      ? 'Workspace files changed after verification (stale verification evidence).'
                      : missingOrFailedRequired
                        ? 'Required deterministic verification command was missing or failed.'
                        : 'Out-of-scope files modified.',
                    suggestedFix: verificationStale
                      ? 'Re-run isolated verification on the current workspace state.'
                      : 'Fix failing tests/implementation within allowedPaths.',
                  },
                ]
              : []),
          ],
          correctionPrompt: verificationStale
            ? null
            : 'Fix failing tests/implementation within allowedPaths.',
          nextAction: verificationStale ? 'block' : 'correct',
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
        // Re-check current workspace digest immediately before marking TASK_VERIFIED
        const finalEvidence = collectWorkspaceEvidence({
          workspaceRoot: task.workspacePath,
          taskSpec: task,
          verificationResults: runRecord.verificationResults ?? [],
        });
        const finalDigest = computeEvidenceDigest(finalEvidence);
        const stillFresh = Boolean(runRecord.verifiedEvidenceDigest) && finalDigest === runRecord.verifiedEvidenceDigest;

        if (missingOrFailedRequired || verificationStale || !stillFresh) {
          runRecord.reviewResult = {
            ...review,
            verdict: 'BLOCKED',
            nextAction: 'block',
          };
          this._transitionRun(runRecord, 'BLOCKED');
          runRecord.error = 'Missing or stale verification blocks TASK_VERIFIED.';
          runRecord.endedAt = new Date().toISOString();
          task.status = 'BLOCKED';
          this._persist();
          this._emit('RUN_BLOCKED', { taskId: task.taskId, runId, error: runRecord.error });
          return { run: structuredClone(runRecord), correctionApproval: null };
        }
        this._transitionRun(runRecord, 'TASK_VERIFIED');
        runRecord.endedAt = new Date().toISOString();
        task.status = 'TASK_VERIFIED';
        this._persist();
        this._emit('TASK_VERIFIED', { taskId: task.taskId, runId });
        this._emit('PROJECT_RUN_COMPLETED', { taskId: task.taskId, runId });
        return { run: structuredClone(runRecord), correctionApproval: null };
      }

      if (review.verdict === 'BLOCKED' || task.attempts >= task.maxCorrections + 1) {
        this._transitionRun(runRecord, 'BLOCKED');
        runRecord.error =
          review.verdict === 'BLOCKED'
            ? 'Supervisor returned BLOCKED or verification evidence is stale.'
            : `Correction limit (${task.maxCorrections}) exhausted.`;
        runRecord.endedAt = new Date().toISOString();
        task.status = 'BLOCKED';
        this._persist();
        this._emit('RUN_BLOCKED', { taskId: task.taskId, runId, error: runRecord.error });
        return { run: structuredClone(runRecord), correctionApproval: null };
      }

      // Bounded correction requested -> bound approval to taskId + runId + nextAttempt + allowedPaths
      task.lastCorrection = {
        findings: review.findings,
        nextAction: review.nextAction,
      };
      const nextAttempt = task.attempts + 1;
      const correctionApproval = this.approvalService.requestApproval({
        taskId: task.taskId,
        runId,
        planRevision: task.planRevision,
        requestingAgent: runRecord.supervisorId,
        workspaceId: task.workspaceId,
        workspacePath: task.workspacePath,
        action: 'developer_task_dispatch',
        affectedPaths: task.allowedPaths,
        commandOrOperation: `Correction attempt ${nextAttempt}: ${task.title}`,
        commandArgs: ['antigravity', task.taskId, `attempt:${nextAttempt}`],
        reason: review.correctionPrompt || review.nextAction || 'Apply Supervisor-requested bounded correction.',
        risk: 'medium',
      });

      task.dispatchApprovalId = correctionApproval.approvalId;
      this._transitionRun(runRecord, 'CORRECTION_REQUIRED');
      task.status = 'CORRECTION_REQUIRED';
      this._persist();
      this._emit('CORRECTION_REQUESTED', {
        taskId: task.taskId,
        runId,
        approvalId: correctionApproval.approvalId,
        nextAction: review.nextAction,
      });

      return { run: structuredClone(runRecord), correctionApproval };
    } finally {
      this.inFlightRunOps.delete(runId);
      this.activeControllers.delete(runId);
    }
  }

  async createTaskCheckpoint({ runId, approvalId }) {
    const runRecord = this.runs.get(runId);
    if (!runRecord) {
      const err = new Error('Run not found.');
      err.status = 404;
      throw err;
    }
    if (runRecord.status !== 'TASK_VERIFIED') {
      const err = new PermissionDeniedError(
        `Cannot create checkpoint in run state "${runRecord.status}"; TASK_VERIFIED required.`,
        { provider: 'orchestrator', code: 'invalid_state_transition' },
      );
      err.status = 409;
      throw err;
    }
    const task = this.tasks.get(runRecord.taskId);
    this._assertWorkspace(runRecord.workspaceId);

    const checkpointEvidence = collectWorkspaceEvidence({
      workspaceRoot: task.workspacePath,
      taskSpec: task,
    });
    if (
      !runRecord.verifiedEvidenceDigest ||
      computeEvidenceDigest(checkpointEvidence) !== runRecord.verifiedEvidenceDigest
    ) {
      const err = new PermissionDeniedError(
        'Cannot create checkpoint: workspace evidence changed since last verification.',
        { provider: 'orchestrator', code: 'stale_verification_evidence' },
      );
      err.status = 409;
      throw err;
    }

    this.approvalService.consumeApproval(approvalId, {
      expectedTaskId: task.taskId,
      expectedRunId: runId,
      expectedPlanRevision: task.planRevision,
      expectedWorkspaceId: task.workspaceId,
      expectedAction: 'local_checkpoint_creation',
      expectedCommandOrOperation: `nexus(checkpoint): ${task.taskId} (${runId})`,
      expectedCommandArgs: ['git-checkpoint', task.taskId, runId],
      expectedAffectedPaths: task.allowedPaths,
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
    if (runRecord.status === 'CANCELED' || runRecord.status === 'TASK_VERIFIED') {
      return {
        runId,
        status: runRecord.status,
        terminationVerified: runRecord.terminationVerified ?? true,
      };
    }

    const task = this.tasks.get(runRecord.taskId);
    if (ALLOWED_RUN_TRANSITIONS[runRecord.status]?.has('CANCELING')) {
      this._transitionRun(runRecord, 'CANCELING');
    }
    this._persist();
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

    // Target ONLY verification processes owned by this runId
    const verifyCancels = await cancelVerificationForRun(runId);
    const remainingRunPids = getActiveVerificationPids(runId);
    const allVerified =
      (devCancel?.terminationVerified ?? true) &&
      verifyCancels.every((v) => v.terminationVerified) &&
      remainingRunPids.length === 0;

    runRecord.terminationVerified = allVerified;
    this.approvalService.cancelForTask(runRecord.taskId);
    this.activeControllers.delete(runId);

    if (allVerified) {
      const token = this.runLockTokens.get(runId);
      if (token && this.lockManager.getLock(runRecord.workspaceId)?.runId === runId) {
        this.lockManager.releaseLock({
          workspaceId: runRecord.workspaceId,
          runId,
          ownerToken: token,
        });
        this.runLockTokens.delete(runId);
      }
      if (ALLOWED_RUN_TRANSITIONS[runRecord.status]?.has('CANCELED')) {
        this._transitionRun(runRecord, 'CANCELED');
      } else {
        runRecord.status = 'CANCELED';
      }
    } else {
      // Keep durable workspace lock blocked when termination is uncertain!
      const token = this.runLockTokens.get(runId);
      if (token && this.lockManager.getLock(runRecord.workspaceId)?.runId === runId) {
        this.lockManager.markBlocked(
          runRecord.workspaceId,
          runId,
          token,
          'Process-tree termination could not be verified.',
        );
      }
      if (ALLOWED_RUN_TRANSITIONS[runRecord.status]?.has('BLOCKED')) {
        this._transitionRun(runRecord, 'BLOCKED');
      } else {
        runRecord.status = 'BLOCKED';
      }
      runRecord.error =
        'Process-tree termination could not be verified; workspace lock retained and further writes blocked.';
    }

    runRecord.endedAt = new Date().toISOString();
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
