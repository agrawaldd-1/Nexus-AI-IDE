import crypto from 'node:crypto';
import { z } from 'zod';
import { PermissionDeniedError } from '../../shared/errors.js';

export const APPROVAL_ACTIONS = Object.freeze([
  'developer_task_dispatch',
  'unexpected_dependency_install',
  'verification_command_execution',
  'local_checkpoint_creation',
  'restricted_network_operation',
  'scope_expansion',
  'destructive_file_operation',
]);

export const APPROVAL_STATUSES = Object.freeze([
  'Pending',
  'Approved',
  'Denied',
  'Expired',
  'Consumed',
  'Canceled',
]);

export const RISK_LEVELS = Object.freeze(['low', 'medium', 'high', 'critical']);

export const ApprovalRecordSchema = z.object({
  approvalId: z.string().min(1),
  taskId: z.string().min(1),
  runId: z.string().nullable(),
  planRevision: z.number().int().min(1),
  requestingAgent: z.string().min(1),
  workspaceId: z.string().min(1),
  workspacePath: z.string().min(1),
  action: z.enum(APPROVAL_ACTIONS),
  affectedPaths: z.array(z.string()).default([]),
  commandOrOperation: z.string().min(1),
  reason: z.string().min(1),
  risk: z.enum(RISK_LEVELS),
  createdAt: z.string(),
  expiresAt: z.string(),
  status: z.enum(APPROVAL_STATUSES),
  resolvedAt: z.string().nullable().default(null),
  consumedAt: z.string().nullable().default(null),
});

const DEFAULT_TTL_MS = 15 * 60 * 1000; // 15 minutes

/**
 * Privileged approval engine for sensitive desktop operations.
 * Approvals are single-use, time-bounded, and bound to exact task/revision/workspace/action.
 */
export class ApprovalService {
  /**
   * @param {object} [opts]
   * @param {import('../../server/services/event-hub.js').SseEventHub} [opts.eventHub]
   * @param {() => number} [opts.nowFn]
   */
  constructor(opts = {}) {
    this.eventHub = opts.eventHub ?? null;
    this.nowFn = opts.nowFn ?? (() => Date.now());
    /** @type {Map<string, z.infer<typeof ApprovalRecordSchema>>} */
    this.approvals = new Map();
  }

  _expireIfNeeded(record) {
    if (record.status === 'Pending' && this.nowFn() > Date.parse(record.expiresAt)) {
      record.status = 'Expired';
      record.resolvedAt = new Date(this.nowFn()).toISOString();
    }
    return record;
  }

  requestApproval({
    taskId,
    runId = null,
    planRevision = 1,
    requestingAgent = 'supervisor',
    workspaceId,
    workspacePath,
    action,
    affectedPaths = [],
    commandOrOperation,
    reason,
    risk = 'medium',
    ttlMs = DEFAULT_TTL_MS,
  }) {
    const now = this.nowFn();
    const record = ApprovalRecordSchema.parse({
      approvalId: crypto.randomUUID(),
      taskId,
      runId,
      planRevision,
      requestingAgent,
      workspaceId,
      workspacePath,
      action,
      affectedPaths,
      commandOrOperation,
      reason,
      risk,
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + Math.max(1000, ttlMs)).toISOString(),
      status: 'Pending',
      resolvedAt: null,
      consumedAt: null,
    });
    this.approvals.set(record.approvalId, record);
    this.eventHub?.publish('APPROVAL_REQUIRED', {
      approvalId: record.approvalId,
      taskId: record.taskId,
      runId: record.runId,
      action: record.action,
      risk: record.risk,
      commandOrOperation: record.commandOrOperation,
    });
    return structuredClone(record);
  }

  listApprovals({ workspaceId, status } = {}) {
    const out = [];
    for (const rec of this.approvals.values()) {
      this._expireIfNeeded(rec);
      if (workspaceId && rec.workspaceId !== workspaceId) continue;
      if (status && rec.status !== status) continue;
      out.push(structuredClone(rec));
    }
    return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  getApproval(approvalId) {
    const rec = this.approvals.get(approvalId);
    if (!rec) return null;
    this._expireIfNeeded(rec);
    return structuredClone(rec);
  }

  /**
   * Resolve a Pending approval exclusively from the privileged main-process / IPC flow.
   */
  resolveApproval(approvalId, { decision, privilegedCaller = false }) {
    if (!privilegedCaller) {
      throw new PermissionDeniedError(
        'Approvals can only be resolved through privileged desktop IPC confirmation.',
        { provider: 'approval', code: 'unprivileged_approval_attempt' },
      );
    }
    const rec = this.approvals.get(approvalId);
    if (!rec) {
      throw new PermissionDeniedError(`Approval "${approvalId}" not found.`, {
        provider: 'approval',
        code: 'approval_not_found',
      });
    }
    this._expireIfNeeded(rec);
    if (rec.status === 'Expired') {
      throw new PermissionDeniedError('Approval request has expired.', {
        provider: 'approval',
        code: 'approval_expired',
      });
    }
    if (rec.status !== 'Pending') {
      throw new PermissionDeniedError(
        `Approval "${approvalId}" is already ${rec.status} and cannot be re-resolved.`,
        { provider: 'approval', code: 'approval_not_pending' },
      );
    }
    rec.status = decision === 'approve' ? 'Approved' : 'Denied';
    rec.resolvedAt = new Date(this.nowFn()).toISOString();
    this.eventHub?.publish('APPROVAL_RESOLVED', {
      approvalId: rec.approvalId,
      taskId: rec.taskId,
      runId: rec.runId,
      action: rec.action,
      status: rec.status,
    });
    return structuredClone(rec);
  }

  /**
   * Validate and atomically consume a one-time approval for the exact task, revision, workspace, and action.
   */
  consumeApproval(approvalId, { expectedTaskId, expectedPlanRevision = 1, expectedWorkspaceId, expectedAction }) {
    if (!approvalId) {
      throw new PermissionDeniedError('Explicit approvalId is required for this operation.', {
        provider: 'approval',
        code: 'missing_approval',
      });
    }
    const rec = this.approvals.get(approvalId);
    if (!rec) {
      throw new PermissionDeniedError(`Approval "${approvalId}" does not exist.`, {
        provider: 'approval',
        code: 'approval_not_found',
      });
    }
    this._expireIfNeeded(rec);
    if (rec.status === 'Expired') {
      throw new PermissionDeniedError('Approval has expired; request a new approval.', {
        provider: 'approval',
        code: 'approval_expired',
      });
    }
    if (rec.status === 'Consumed') {
      throw new PermissionDeniedError('Approval has already been consumed (replay blocked).', {
        provider: 'approval',
        code: 'approval_replay_blocked',
      });
    }
    if (rec.status !== 'Approved') {
      throw new PermissionDeniedError(`Approval is "${rec.status}", expected "Approved".`, {
        provider: 'approval',
        code: 'approval_not_approved',
      });
    }
    if (rec.taskId !== expectedTaskId) {
      throw new PermissionDeniedError('Approval is bound to a different taskId.', {
        provider: 'approval',
        code: 'approval_task_mismatch',
      });
    }
    if (rec.planRevision !== expectedPlanRevision) {
      throw new PermissionDeniedError('Approval is bound to a different planRevision.', {
        provider: 'approval',
        code: 'approval_revision_mismatch',
      });
    }
    if (rec.workspaceId !== expectedWorkspaceId) {
      throw new PermissionDeniedError('Approval is bound to a different workspace.', {
        provider: 'approval',
        code: 'approval_workspace_mismatch',
      });
    }
    if (rec.action !== expectedAction) {
      throw new PermissionDeniedError(
        `Approval action "${rec.action}" cannot authorize "${expectedAction}".`,
        { provider: 'approval', code: 'approval_action_mismatch' },
      );
    }

    rec.status = 'Consumed';
    rec.consumedAt = new Date(this.nowFn()).toISOString();
    return structuredClone(rec);
  }

  cancelForTask(taskId) {
    let count = 0;
    for (const rec of this.approvals.values()) {
      if (rec.taskId === taskId && (rec.status === 'Pending' || rec.status === 'Approved')) {
        rec.status = 'Canceled';
        rec.resolvedAt = new Date(this.nowFn()).toISOString();
        count += 1;
      }
    }
    return count;
  }
}
