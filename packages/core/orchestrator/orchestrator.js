import crypto from 'node:crypto';
import {
  AuthError,
  EligibilityError,
  ProviderError,
  QuotaExceededError,
  ScopeNotAuthorizedError,
  WorkspaceBoundaryError,
} from '../../shared/errors.js';
import {
  AgentMessageSchema,
  RunEventSchema,
  TASK_CONTRACT_VERSION,
  TaskResultSchema,
  validateTaskSpecScope,
} from '../../shared/schemas/tasks.js';
import { redactObject } from '../../shared/security/redaction.js';
import { canonicalizeWorkspaceRoot } from '../../shared/security/workspace-guard.js';
import { runApprovedVerification } from '../verification/command-registry.js';
import {
  collectWorkspaceEvidence,
  createSafeLocalCheckpoint,
} from '../verification/evidence-collector.js';
import { RunJournal } from './run-journal.js';
import {
  assertValidTransition,
  globalWorkspaceWriterLock,
  RUN_STATES,
} from './state-machine.js';
import { requestNextTaskSpec, requestSupervisorReview } from './supervisor-protocol.js';

function isNonRetryableProviderError(err) {
  return (
    err instanceof QuotaExceededError ||
    err instanceof AuthError ||
    err instanceof EligibilityError ||
    err instanceof ScopeNotAuthorizedError ||
    err instanceof WorkspaceBoundaryError
  );
}

/**
 * Transport-independent, deterministic dual-agent orchestration engine.
 * Enforces state transitions, single active writer lock, idempotency keys,
 * bounded corrections/turns/time, authoritative local verification gates,
 * and durable JSONL run journaling.
 */
export class AutonomousOrchestrator {
  /**
   * @param {object} opts
   * @param {object} opts.supervisorAdapter
   * @param {object} opts.developerAdapter
   * @param {string} opts.workspaceRoot
   * @param {string} opts.stateDir
   * @param {string} [opts.projectId]
   * @param {string} [opts.supervisorModel]
   * @param {string} [opts.developerModel]
   * @param {string} [opts.developerAgentMode]
   * @param {number} [opts.maxCorrections]
   * @param {number} [opts.maxTurnsPerTask]
   * @param {number} [opts.maxTransientRetries]
   * @param {object} [opts.writerLock]
   * @param {Function} [opts.beforeVerifyHook]
   * @param {Function} [opts.onEvent]
   */
  constructor(opts) {
    this.supervisorAdapter = opts.supervisorAdapter;
    this.developerAdapter = opts.developerAdapter;
    this.workspaceRoot = canonicalizeWorkspaceRoot(opts.workspaceRoot);
    this.journal = new RunJournal(opts.stateDir);
    this.projectId = opts.projectId ?? 'poc-project';
    this.supervisorModel = opts.supervisorModel;
    this.developerModel = opts.developerModel;
    this.developerAgentMode = opts.developerAgentMode ?? 'accept-edits';
    this.defaultMaxCorrections = opts.maxCorrections ?? 3;
    this.maxTurnsPerTask = opts.maxTurnsPerTask ?? 10;
    this.maxTransientRetries = opts.maxTransientRetries ?? 2;
    this.writerLock = opts.writerLock ?? globalWorkspaceWriterLock;
    this.autoCheckpointOnVerify = Boolean(opts.autoCheckpointOnVerify);
    this.beforeVerifyHook = opts.beforeVerifyHook;
    this.onEvent = opts.onEvent;

    this.abortController = new AbortController();
    this.canceled = false;
    this.activeDeveloperRunId = null;
    this.activeSupervisorRunId = null;
    this.developerConversationId = null;

    /** @type {Set<string>} */
    this.executedIdempotencyKeys = new Set();

    const reconciled = this.journal.reconcileInterruptedState();
    this.state = reconciled ?? {
      schemaVersion: TASK_CONTRACT_VERSION,
      projectId: this.projectId,
      workspaceRoot: this.workspaceRoot,
      activeSupervisor: this.supervisorAdapter.capabilities().provider,
      developerProvider: this.developerAdapter.capabilities().provider,
      status: RUN_STATES.READY,
      currentTaskId: null,
      activeRunId: null,
      completedTaskIds: [],
      taskStates: {},
      recoveryRequired: false,
      updatedAt: new Date().toISOString(),
    };
    if (!reconciled) {
      this.journal.saveState(this.state);
    }
  }

  _transition(toState, patch = {}) {
    if (this.state.status !== toState) {
      assertValidTransition(this.state.status, toState);
    }
    this.state = this.journal.saveState({
      ...this.state,
      ...patch,
      status: toState,
    });
    this._recordEvent('orchestrator', 'state_changed', {
      status: toState,
      currentTaskId: this.state.currentTaskId,
    });
  }

  _recordEvent(source, type, payload = {}, taskId = this.state.currentTaskId ?? 'none', runId = this.state.activeRunId ?? 'none') {
    const evt = RunEventSchema.parse({
      schemaVersion: TASK_CONTRACT_VERSION,
      eventId: crypto.randomUUID(),
      projectId: this.projectId,
      taskId,
      runId,
      source,
      type,
      timestamp: new Date().toISOString(),
      payload: redactObject(payload),
    });
    this.journal.append('run_event', evt);
    this.onEvent?.(evt);
    return evt;
  }

  _recordMessage(from, to, kind, content, structuredPayload = null, taskId = this.state.currentTaskId ?? 'none', runId = this.state.activeRunId ?? 'none') {
    const msg = AgentMessageSchema.parse({
      schemaVersion: TASK_CONTRACT_VERSION,
      messageId: crypto.randomUUID(),
      projectId: this.projectId,
      taskId,
      runId,
      from,
      to,
      kind,
      content: String(content),
      structuredPayload: structuredPayload ? redactObject(structuredPayload) : null,
      timestamp: new Date().toISOString(),
    });
    this.journal.append('agent_message', msg);
    return msg;
  }

  /**
   * Cancel active execution and verify child process termination.
   */
  async cancel() {
    this.canceled = true;
    this.abortController.abort();

    if (
      this.state.status !== RUN_STATES.CANCELED &&
      this.state.status !== RUN_STATES.PROJECT_COMPLETE &&
      this.state.status !== RUN_STATES.BLOCKED
    ) {
      if (this.state.status === RUN_STATES.READY || this.state.status === RUN_STATES.TASK_VERIFIED) {
        this._transition(RUN_STATES.PAUSED);
      }
      if (this.state.status === RUN_STATES.PAUSED) {
        this._transition(RUN_STATES.CANCELED);
        return { canceled: true, terminationVerified: true };
      }
      this._transition(RUN_STATES.CANCELING);
    }

    let terminationVerified = true;
    if (this.activeDeveloperRunId) {
      const res = await this.developerAdapter.cancelRun(this.activeDeveloperRunId);
      if (res && res.terminationVerified === false) {
        terminationVerified = false;
      }
    }
    if (this.activeSupervisorRunId) {
      const res = await this.supervisorAdapter.cancelRun(this.activeSupervisorRunId);
      if (res && res.terminationVerified === false) {
        terminationVerified = false;
      }
    }

    if (terminationVerified) {
      if (this.state.status === RUN_STATES.CANCELING) {
        this._transition(RUN_STATES.CANCELED, { activeRunId: null });
      }
    } else if (this.state.status === RUN_STATES.CANCELING) {
      this._transition(RUN_STATES.BLOCKED, { recoveryRequired: true });
    }

    return { canceled: true, terminationVerified };
  }

  _buildDeveloperPrompt(taskSpec, attempt, correctionPrompt) {
    if (attempt === 1 || !correctionPrompt) {
      return [
        `Task ID: ${taskSpec.taskId}`,
        `Title: ${taskSpec.title}`,
        `Objective: ${taskSpec.objective}`,
        `Allowed paths: ${taskSpec.allowedPaths.join(', ')}`,
        `Forbidden paths: ${taskSpec.forbiddenPaths.join(', ')}`,
        'Acceptance criteria:',
        ...taskSpec.acceptanceCriteria.map((c) => `- ${c}`),
        'Stay strictly inside the allowed paths of this workspace. Do not run git push or modify outside files. Summarize what you changed and any blockers.',
      ].join('\n');
    }
    return [
      `CORRECTION REQUIRED for Task ID: ${taskSpec.taskId} (Attempt ${attempt})`,
      `Allowed paths: ${taskSpec.allowedPaths.join(', ')}`,
      `Forbidden paths: ${taskSpec.forbiddenPaths.join(', ')}`,
      'Instructions from Supervisor:',
      correctionPrompt,
      'Fix the root cause strictly inside the allowed paths. Do not run git push or modify outside files.',
    ].join('\n');
  }

  async _runDeveloperWithRetries({ taskSpec, prompt, attempt, runId }) {
    let lastErr;
    for (let retry = 0; retry <= this.maxTransientRetries; retry++) {
      if (this.canceled || this.abortController.signal.aborted) {
        return { status: 'canceled', text: '', softDenied: false, softDenyReasons: [], terminationVerified: true };
      }
      try {
        this.activeDeveloperRunId = `${runId}-dev-a${attempt}-r${retry}`;
        const result = await this.developerAdapter.sendTurn(
          {
            projectId: this.projectId,
            taskId: taskSpec.taskId,
            runId: this.activeDeveloperRunId,
            workspaceRoot: this.workspaceRoot,
            conversationId: this.developerConversationId ?? undefined,
            model: this.developerModel,
            agentMode: this.developerAgentMode,
            timeoutMs: taskSpec.timeoutMs,
            prompt,
          },
          (evt) => {
            this._recordEvent(evt.source ?? 'antigravity', evt.type, evt.payload ?? {}, taskSpec.taskId, runId);
          },
          this.abortController.signal,
        );
        this.activeDeveloperRunId = null;
        if (result.conversationId) {
          this.developerConversationId = result.conversationId;
        }
        return result;
      } catch (err) {
        this.activeDeveloperRunId = null;
        lastErr = err;
        if (isNonRetryableProviderError(err) || retry === this.maxTransientRetries) {
          throw err;
        }
        const delayMs = 200 * 2 ** retry;
        await new Promise((r) => setTimeout(r, delayMs));
      }
    }
    throw lastErr;
  }

  /**
   * Execute a single validated TaskSpec through the full autonomous loop:
   * PRECHECK -> IMPLEMENTING -> EVIDENCE_CAPTURE -> VERIFYING -> REVIEWING
   * -> (CORRECTION_REQUIRED -> TASK_QUEUED -> ... | TASK_VERIFIED | BLOCKED).
   * @param {object} rawTaskSpec
   */
  async executeTask(rawTaskSpec) {
    if (this.state.recoveryRequired) {
      throw new ProviderError(
        'Orchestrator requires recovery check after interrupted run before executing tasks.',
        { provider: 'orchestrator', code: 'recovery_required' },
      );
    }

    const taskSpec = validateTaskSpecScope(rawTaskSpec, this.workspaceRoot);

    // Prevent duplicate execution of an already-completed task.
    if (this.state.completedTaskIds.includes(taskSpec.taskId)) {
      throw new ProviderError(`Task "${taskSpec.taskId}" is already completed (duplicate dispatch blocked).`, {
        provider: 'orchestrator',
        code: 'duplicate_dispatch',
      });
    }

    // Check task dependencies.
    for (const dep of taskSpec.dependencies) {
      if (!this.state.completedTaskIds.includes(dep)) {
        throw new ProviderError(`Task "${taskSpec.taskId}" dependency "${dep}" is not yet verified.`, {
          provider: 'orchestrator',
          code: 'dependency_not_met',
        });
      }
    }

    const runId = `${taskSpec.taskId}-rev${taskSpec.planRevision}-${crypto.randomUUID().slice(0, 8)}`;
    const maxCorrections = Math.min(taskSpec.maxCorrections ?? this.defaultMaxCorrections, this.defaultMaxCorrections);
    const maxAttempts = maxCorrections + 1;
    let turnsUsed = 0;

    this.writerLock.acquire(this.workspaceRoot, runId);
    const supervisorProvider = this.supervisorAdapter.capabilities().provider;
    const developerProvider = this.developerAdapter.capabilities().provider;

    try {
      let correctionPrompt = null;
      const attemptHistory = [];

      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        if (this.canceled) {
          return { status: 'canceled', taskId: taskSpec.taskId, runId, attempts: attemptHistory };
        }

        const idempotencyKey = `${taskSpec.taskId}:rev${taskSpec.planRevision}:attempt${attempt}`;
        if (this.executedIdempotencyKeys.has(idempotencyKey)) {
          throw new ProviderError(`Duplicate dispatch blocked for idempotency key "${idempotencyKey}".`, {
            provider: 'orchestrator',
            code: 'duplicate_dispatch',
          });
        }
        this.executedIdempotencyKeys.add(idempotencyKey);

        turnsUsed += 1;
        if (turnsUsed > Math.min(taskSpec.maxTurns, this.maxTurnsPerTask)) {
          this._transition(RUN_STATES.BLOCKED, { activeRunId: null });
          return { status: 'blocked', reason: 'max_turns_exceeded', taskId: taskSpec.taskId, runId, attempts: attemptHistory };
        }

        this._transition(RUN_STATES.TASK_QUEUED, { currentTaskId: taskSpec.taskId, activeRunId: runId });
        this._transition(RUN_STATES.PRECHECK);
        this._transition(RUN_STATES.IMPLEMENTING);

        const devPrompt = this._buildDeveloperPrompt(taskSpec, attempt, correctionPrompt);
        this._recordMessage(
          supervisorProvider,
          developerProvider,
          attempt === 1 ? 'task_assignment' : 'correction_request',
          devPrompt,
          { attempt, idempotencyKey },
          taskSpec.taskId,
          runId,
        );

        const startedAt = new Date().toISOString();
        let devResult;
        try {
          devResult = await this._runDeveloperWithRetries({ taskSpec, prompt: devPrompt, attempt, runId });
        } catch (err) {
          const code = err instanceof ProviderError ? err.code : 'developer_error';
          this._recordMessage(developerProvider, supervisorProvider, 'blocker', err.message, { code }, taskSpec.taskId, runId);
          this._transition(RUN_STATES.BLOCKED, { activeRunId: null });
          return {
            status: 'blocked',
            reason: code,
            error: err instanceof ProviderError ? err.toSafeJSON() : { message: err.message },
            taskId: taskSpec.taskId,
            runId,
            attempts: attemptHistory,
          };
        }

        if (this.canceled || devResult.status === 'canceled') {
          if (this.state.status === RUN_STATES.IMPLEMENTING) {
            this._transition(RUN_STATES.CANCELING);
          }
          if (this.state.status === RUN_STATES.CANCELING) {
            this._transition(devResult.terminationVerified === false ? RUN_STATES.BLOCKED : RUN_STATES.CANCELED, {
              activeRunId: null,
              ...(devResult.terminationVerified === false ? { recoveryRequired: true } : {}),
            });
          }
          return {
            status: devResult.terminationVerified === false ? 'blocked' : 'canceled',
            terminationVerified: devResult.terminationVerified,
            taskId: taskSpec.taskId,
            runId,
            attempts: attemptHistory,
          };
        }

        if (devResult.softDenied) {
          this._recordMessage(
            developerProvider,
            supervisorProvider,
            'blocker',
            `Soft-denied in headless mode: ${(devResult.softDenyReasons ?? []).join('; ')}`,
            { reasons: devResult.softDenyReasons },
            taskSpec.taskId,
            runId,
          );
          this._transition(RUN_STATES.BLOCKED, { activeRunId: null });
          return {
            status: 'blocked',
            reason: 'soft_denied',
            softDenyReasons: devResult.softDenyReasons,
            taskId: taskSpec.taskId,
            runId,
            attempts: attemptHistory,
          };
        }

        if (devResult.status !== 'completed') {
          this._transition(RUN_STATES.BLOCKED, { activeRunId: null });
          return {
            status: 'blocked',
            reason: devResult.status,
            error: devResult.error ?? null,
            taskId: taskSpec.taskId,
            runId,
            attempts: attemptHistory,
          };
        }

        // Optional hook used by deterministic tests or Phase 2 controlled fixture injection.
        if (this.beforeVerifyHook) {
          await this.beforeVerifyHook({ taskSpec, attempt, workspaceRoot: this.workspaceRoot, runId });
        }

        this._transition(RUN_STATES.EVIDENCE_CAPTURE);
        let initialEvidence;
        try {
          initialEvidence = collectWorkspaceEvidence({
            workspaceRoot: this.workspaceRoot,
            taskSpec,
          });
        } catch (err) {
          const code = err instanceof ProviderError ? err.code : 'evidence_collection_failed';
          this._recordMessage('orchestrator', supervisorProvider, 'blocker', err.message, { code }, taskSpec.taskId, runId);
          this._transition(RUN_STATES.BLOCKED, { activeRunId: null });
          return {
            status: 'blocked',
            reason: code,
            error: err instanceof ProviderError ? err.toSafeJSON() : { message: err.message },
            taskId: taskSpec.taskId,
            runId,
            attempts: attemptHistory,
          };
        }

        const taskResult = TaskResultSchema.parse({
          schemaVersion: TASK_CONTRACT_VERSION,
          taskId: taskSpec.taskId,
          runId,
          attempt,
          status: devResult.status,
          summary: devResult.text.slice(0, 2000),
          claimedChangedFiles: [],
          actualChangedFiles: initialEvidence.actualChangedFiles,
          actualDiffRef: `${runId}-a${attempt}`,
          commandsExecuted: [],
          testEvidenceRefs: [],
          artifacts: initialEvidence.actualChangedFiles,
          blockers: initialEvidence.outOfScopeChangedFiles.map((f) => `Out-of-scope file modified: ${f}`),
          providerSessionId: devResult.conversationId ?? null,
          startedAt,
          completedAt: new Date().toISOString(),
          error: devResult.error ?? null,
        });

        this._recordMessage(
          developerProvider,
          supervisorProvider,
          'task_result',
          taskResult.summary,
          { actualChangedFiles: taskResult.actualChangedFiles, outOfScope: initialEvidence.outOfScopeChangedFiles },
          taskSpec.taskId,
          runId,
        );

        if (initialEvidence.outOfScopeChangedFiles.length > 0) {
          this._recordMessage(
            'orchestrator',
            supervisorProvider,
            'blocker',
            `Permission/scope violation: out-of-scope files modified: ${initialEvidence.outOfScopeChangedFiles.join(', ')}`,
            { outOfScopeChangedFiles: initialEvidence.outOfScopeChangedFiles },
            taskSpec.taskId,
            runId,
          );
          this._transition(RUN_STATES.BLOCKED, { activeRunId: null });
          return {
            status: 'blocked',
            reason: 'permission_violation',
            outOfScopeChangedFiles: initialEvidence.outOfScopeChangedFiles,
            taskId: taskSpec.taskId,
            runId,
            attempts: attemptHistory,
          };
        }

        // Independent deterministic verification.
        this._transition(RUN_STATES.VERIFYING);
        const verificationResults = [];
        let requiredChecksPassed = true;
        for (const vSpec of taskSpec.verification) {
          const vRes = await runApprovedVerification({
            commandId: vSpec.commandId,
            targetFile: vSpec.targetFile,
            workspaceRoot: this.workspaceRoot,
            taskId: taskSpec.taskId,
            runId,
          });
          verificationResults.push(vRes);
          this.journal.append('verification_result', vRes);
          if (vSpec.required && !vRes.passed) {
            requiredChecksPassed = false;
          }
        }

        const fullEvidence = {
          ...initialEvidence,
          verificationResults,
        };

        this._transition(RUN_STATES.REVIEWING);
        this.activeSupervisorRunId = `${runId}-review-${attempt}`;
        let review;
        try {
          const reviewOutcome = await requestSupervisorReview({
            supervisorAdapter: this.supervisorAdapter,
            taskSpec,
            evidenceBundle: fullEvidence,
            verificationResults,
            attempt,
            model: this.supervisorModel,
            projectId: this.projectId,
            runId,
            onEvent: (evt) => {
              this._recordEvent(evt.source ?? supervisorProvider, evt.type, evt.payload ?? {}, taskSpec.taskId, runId);
            },
            abortSignal: this.abortController.signal,
          });
          review = reviewOutcome.review;
          this.activeSupervisorRunId = null;
        } catch (err) {
          this.activeSupervisorRunId = null;
          const code = err instanceof ProviderError ? err.code : 'review_error';
          this._transition(this.canceled ? RUN_STATES.CANCELING : RUN_STATES.BLOCKED, {
            activeRunId: null,
          });
          if (this.state.status === RUN_STATES.CANCELING) {
            this._transition(RUN_STATES.CANCELED);
            return { status: 'canceled', taskId: taskSpec.taskId, runId, attempts: attemptHistory };
          }
          return {
            status: 'blocked',
            reason: code,
            error: err instanceof ProviderError ? err.toSafeJSON() : { message: err.message },
            taskId: taskSpec.taskId,
            runId,
            attempts: attemptHistory,
          };
        }

        // Authoritative deterministic gate: Supervisor cannot pass if required checks failed.
        let effectiveVerdict = review.verdict;
        let effectiveCorrection = review.correctionPrompt;
        if (effectiveVerdict === 'PASS' && !requiredChecksPassed) {
          effectiveVerdict = 'CHANGES_REQUIRED';
          effectiveCorrection =
            'Independent verification checks failed despite Supervisor PASS verdict. Inspect failing test output and fix all failing assertions.';
          this._recordEvent('orchestrator', 'verification_gate_override', {
            originalVerdict: 'PASS',
            effectiveVerdict: 'CHANGES_REQUIRED',
          }, taskSpec.taskId, runId);
        }

        this.journal.append('review_result', { ...review, effectiveVerdict, requiredChecksPassed });
        this._recordMessage(
          supervisorProvider,
          'orchestrator',
          'review_result',
          review.summary,
          { verdict: effectiveVerdict, findingsCount: review.findings.length, requiredChecksPassed },
          taskSpec.taskId,
          runId,
        );

        attemptHistory.push({
          attempt,
          taskResult,
          verificationResults,
          review,
          effectiveVerdict,
          requiredChecksPassed,
          evidenceSnapshot: {
            actualChangedFiles: fullEvidence.actualChangedFiles,
            outOfScopeChangedFiles: fullEvidence.outOfScopeChangedFiles,
            excludedSensitiveFiles: fullEvidence.excludedSensitiveFiles,
            gitDiff: fullEvidence.gitDiff,
          },
        });

        if (effectiveVerdict === 'PASS' && requiredChecksPassed) {
          let checkpoint = null;
          if (this.autoCheckpointOnVerify) {
            checkpoint = createSafeLocalCheckpoint({
              workspaceRoot: this.workspaceRoot,
              taskId: taskSpec.taskId,
              filesToStage: fullEvidence.actualChangedFiles,
            });
            this.journal.append('checkpoint_created', {
              taskId: taskSpec.taskId,
              runId,
              ...checkpoint,
            });
          }
          this._transition(RUN_STATES.TASK_VERIFIED, {
            completedTaskIds: [...this.state.completedTaskIds, taskSpec.taskId],
            activeRunId: null,
            taskStates: {
              ...this.state.taskStates,
              [taskSpec.taskId]: {
                status: 'verified',
                attempts: attempt,
                ...(checkpoint?.sha ? { checkpointSha: checkpoint.sha } : {}),
              },
            },
          });
          return {
            status: 'verified',
            taskId: taskSpec.taskId,
            runId,
            attempts: attemptHistory,
            summary: review.summary,
            checkpoint,
            evidence: fullEvidence,
          };
        }

        if (effectiveVerdict === 'BLOCKED') {
          this._transition(RUN_STATES.BLOCKED, { activeRunId: null });
          return {
            status: 'blocked',
            reason: 'supervisor_blocked',
            taskId: taskSpec.taskId,
            runId,
            attempts: attemptHistory,
          };
        }

        // CHANGES_REQUIRED
        if (attempt >= maxAttempts) {
          this._transition(RUN_STATES.CORRECTION_REQUIRED);
          this._transition(RUN_STATES.BLOCKED, { activeRunId: null });
          return {
            status: 'blocked',
            reason: 'retry_limit_exhausted',
            taskId: taskSpec.taskId,
            runId,
            attempts: attemptHistory,
          };
        }

        correctionPrompt =
          effectiveCorrection ||
          review.findings.map((f) => `- [${f.severity}] ${f.path}: ${f.suggestedFix}`).join('\n');
        this._transition(RUN_STATES.CORRECTION_REQUIRED);
      }

      this._transition(RUN_STATES.BLOCKED, { activeRunId: null });
      return { status: 'blocked', reason: 'retry_limit_exhausted', taskId: taskSpec.taskId, runId, attempts: attemptHistory };
    } finally {
      this.writerLock.release(this.workspaceRoot, runId);
    }
  }

  /**
   * Execute a sequence of tasks or ask the Supervisor to generate the next TaskSpec
   * dynamically after each verified task.
   * @param {Array<object|Function>} taskSequence
   */
  async executePlan(taskSequence) {
    const results = [];
    for (const entry of taskSequence) {
      let taskSpec;
      if (typeof entry === 'function') {
        const planned = await entry({
          completedResults: results,
          requestNextTaskSpec: (params) =>
            requestNextTaskSpec({
              supervisorAdapter: this.supervisorAdapter,
              workspaceRoot: this.workspaceRoot,
              projectId: this.projectId,
              model: this.supervisorModel,
              onEvent: (evt) =>
                this._recordEvent(
                  evt.source ?? this.supervisorAdapter.capabilities().provider,
                  evt.type,
                  evt.payload ?? {},
                  params.taskId,
                  'plan',
                ),
              abortSignal: this.abortController.signal,
              ...params,
            }),
        });
        taskSpec = planned.taskSpec ?? planned;
      } else {
        taskSpec = entry;
      }

      const outcome = await this.executeTask(taskSpec);
      results.push(outcome);
      if (outcome.status !== 'verified') {
        return {
          status: outcome.status,
          results,
          state: this.state,
          journalPath: this.journal.journalPath,
        };
      }
    }

    this._transition(RUN_STATES.PROJECT_COMPLETE, { currentTaskId: null, activeRunId: null });
    return {
      status: 'completed',
      results,
      state: this.state,
      journalPath: this.journal.journalPath,
    };
  }
}
