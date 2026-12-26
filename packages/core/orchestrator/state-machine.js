import { ProviderError } from '../../shared/errors.js';
import { canonicalizeWorkspaceRoot } from '../../shared/security/workspace-guard.js';

export const RUN_STATES = Object.freeze({
  DRAFT: 'DRAFT',
  READY: 'READY',
  TASK_QUEUED: 'TASK_QUEUED',
  PRECHECK: 'PRECHECK',
  IMPLEMENTING: 'IMPLEMENTING',
  EVIDENCE_CAPTURE: 'EVIDENCE_CAPTURE',
  VERIFYING: 'VERIFYING',
  REVIEWING: 'REVIEWING',
  CORRECTION_REQUIRED: 'CORRECTION_REQUIRED',
  TASK_VERIFIED: 'TASK_VERIFIED',
  PROJECT_COMPLETE: 'PROJECT_COMPLETE',
  PAUSED: 'PAUSED',
  BLOCKED: 'BLOCKED',
  FAILED: 'FAILED',
  CANCELING: 'CANCELING',
  CANCELED: 'CANCELED',
});

export const ACTIVE_IN_FLIGHT_STATES = new Set([
  RUN_STATES.PRECHECK,
  RUN_STATES.IMPLEMENTING,
  RUN_STATES.EVIDENCE_CAPTURE,
  RUN_STATES.VERIFYING,
  RUN_STATES.REVIEWING,
  RUN_STATES.CANCELING,
]);

export const SAFE_SUPERVISOR_SWITCH_STATES = new Set([
  RUN_STATES.DRAFT,
  RUN_STATES.READY,
  RUN_STATES.PAUSED,
  RUN_STATES.TASK_VERIFIED,
  RUN_STATES.PROJECT_COMPLETE,
]);

export const VALID_TRANSITIONS = Object.freeze({
  [RUN_STATES.DRAFT]: [RUN_STATES.READY, RUN_STATES.BLOCKED, RUN_STATES.CANCELED],
  [RUN_STATES.READY]: [RUN_STATES.TASK_QUEUED, RUN_STATES.PAUSED, RUN_STATES.BLOCKED, RUN_STATES.PROJECT_COMPLETE],
  [RUN_STATES.TASK_QUEUED]: [RUN_STATES.PRECHECK, RUN_STATES.CANCELING, RUN_STATES.BLOCKED, RUN_STATES.PAUSED],
  [RUN_STATES.PRECHECK]: [RUN_STATES.IMPLEMENTING, RUN_STATES.BLOCKED, RUN_STATES.FAILED, RUN_STATES.CANCELING],
  [RUN_STATES.IMPLEMENTING]: [RUN_STATES.EVIDENCE_CAPTURE, RUN_STATES.BLOCKED, RUN_STATES.FAILED, RUN_STATES.CANCELING],
  [RUN_STATES.EVIDENCE_CAPTURE]: [RUN_STATES.VERIFYING, RUN_STATES.BLOCKED, RUN_STATES.FAILED, RUN_STATES.CANCELING],
  [RUN_STATES.VERIFYING]: [RUN_STATES.REVIEWING, RUN_STATES.CORRECTION_REQUIRED, RUN_STATES.BLOCKED, RUN_STATES.FAILED, RUN_STATES.CANCELING],
  [RUN_STATES.REVIEWING]: [RUN_STATES.TASK_VERIFIED, RUN_STATES.CORRECTION_REQUIRED, RUN_STATES.BLOCKED, RUN_STATES.FAILED, RUN_STATES.CANCELING],
  [RUN_STATES.CORRECTION_REQUIRED]: [RUN_STATES.TASK_QUEUED, RUN_STATES.BLOCKED, RUN_STATES.CANCELING, RUN_STATES.PAUSED],
  [RUN_STATES.TASK_VERIFIED]: [RUN_STATES.TASK_QUEUED, RUN_STATES.PROJECT_COMPLETE, RUN_STATES.PAUSED, RUN_STATES.READY],
  [RUN_STATES.PROJECT_COMPLETE]: [],
  [RUN_STATES.PAUSED]: [RUN_STATES.READY, RUN_STATES.TASK_QUEUED, RUN_STATES.CANCELED],
  [RUN_STATES.BLOCKED]: [RUN_STATES.READY, RUN_STATES.PAUSED, RUN_STATES.CANCELED],
  [RUN_STATES.FAILED]: [RUN_STATES.READY, RUN_STATES.CANCELED],
  [RUN_STATES.CANCELING]: [RUN_STATES.CANCELED, RUN_STATES.BLOCKED],
  [RUN_STATES.CANCELED]: [RUN_STATES.READY],
});

/**
 * Validate and enforce legal orchestrator state transitions.
 * @param {string} fromState
 * @param {string} toState
 */
export function assertValidTransition(fromState, toState) {
  const allowed = VALID_TRANSITIONS[fromState];
  if (!allowed || !allowed.includes(toState)) {
    throw new ProviderError(`Invalid state transition: ${fromState} -> ${toState}`, {
      provider: 'orchestrator',
      code: 'invalid_state_transition',
      details: { fromState, toState },
    });
  }
  return true;
}

/**
 * Enforces single active writer per canonicalized workspace root.
 */
export class WorkspaceWriterLock {
  constructor() {
    /** @type {Map<string, string>} */
    this.locks = new Map();
  }

  _key(workspaceRoot) {
    return canonicalizeWorkspaceRoot(workspaceRoot).toLowerCase();
  }

  acquire(workspaceRoot, runId) {
    const key = this._key(workspaceRoot);
    const holder = this.locks.get(key);
    if (holder && holder !== runId) {
      throw new ProviderError(
        `Workspace is already locked by active writer run "${holder}". Only one writer is allowed per workspace.`,
        {
          provider: 'orchestrator',
          code: 'workspace_locked',
          details: { activeRunId: holder, requestedRunId: runId },
        },
      );
    }
    this.locks.set(key, runId);
    return true;
  }

  release(workspaceRoot, runId) {
    const key = this._key(workspaceRoot);
    if (this.locks.get(key) === runId) {
      this.locks.delete(key);
      return true;
    }
    return false;
  }

  isLocked(workspaceRoot) {
    return this.locks.has(this._key(workspaceRoot));
  }
}

export const globalWorkspaceWriterLock = new WorkspaceWriterLock();
