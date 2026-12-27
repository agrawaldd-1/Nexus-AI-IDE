import crypto from 'node:crypto';
import path from 'node:path';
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

export function normalizeAffectedPaths(paths = []) {
  return [...new Set((paths || []).map((p) => String(p).replace(/\\/g, '/').trim()).filter(Boolean))].sort();
}

export function computeActionDigest({
  taskId,
  runId = null,
  planRevision = 1,
  workspaceId,
  action,
  commandOrOperation,
  commandArgs = [],
  affectedPaths = [],
}) {
  const canonical = {
    taskId: String(taskId),
    runId: runId ?? null,
    planRevision: Number(planRevision),
    workspaceId: String(workspaceId),
    action: String(action),
    commandOrOperation: String(commandOrOperation),
    commandArgs: (commandArgs || []).map(String),
    affectedPaths: normalizeAffectedPaths(affectedPaths),
  };
  return crypto.createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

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
  commandArgs: z.array(z.string()).default([]),
  actionDigest: z.string().length(64),
  reason: z.string().min(1),
  risk: z.enum(RISK_LEVELS),
  createdAt: z.string(),
  expiresAt: z.string(),
  status: z.enum(APPROVAL_STATUSES),
  ownerConfirmed: z.boolean().default(false),
  confirmationMethod: z.string().default('none'),
  resolvedAt: z.string().nullable().default(null),
  consumedAt: z.string().nullable().default(null),
});

const DEFAULT_TTL_MS = 15 * 60 * 1000; // 15 minutes

/**
 * Privileged approval engine for sensitive desktop operations.
 * Approvals are single-use, time-bounded, owner-confirmed, and bound to
 * exact taskId, runId, planRevision, workspaceId, action, commandArgs,
 * affectedPaths, and an immutable SHA-256 actionDigest.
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
    this.db = opts.db ?? null;
    /** @type {Map<string, z.infer<typeof ApprovalRecordSchema>>} */
    this.approvals = new Map();
    if (this.db) {
      this._loadFromDb();
    }
  }

  _rowToRecord(r) {
    return {
      approvalId: r.approval_id,
      taskId: r.task_id,
      runId: r.run_id ?? null,
      planRevision: Number(r.plan_revision),
      requestingAgent: r.requesting_agent,
      workspaceId: r.workspace_id,
      workspacePath: r.workspace_path,
      action: r.action,
      affectedPaths: JSON.parse(r.affected_paths_json || '[]'),
      commandOrOperation: r.command_or_operation,
      commandArgs: JSON.parse(r.command_args_json || '[]'),
      actionDigest: r.action_digest,
      reason: r.reason,
      risk: r.risk,
      createdAt: r.created_at,
      expiresAt: r.expires_at,
      status: r.status,
      ownerConfirmed: Boolean(r.owner_confirmed),
      confirmationMethod: r.confirmation_method || 'none',
      resolvedAt: r.resolved_at ?? null,
      consumedAt: r.consumed_at ?? null,
    };
  }

  _loadFromDb() {
    const rows = this.db.prepare('SELECT * FROM approvals').all();
    for (const r of rows) {
      const rec = this._rowToRecord(r);
      this._expireIfNeeded(rec);
      this.approvals.set(rec.approvalId, rec);
    }
  }

  _persistToDb(rec) {
    if (!this.db) return;
    this.db
      .prepare(
        `INSERT INTO approvals (
          approval_id, task_id, run_id, plan_revision, requesting_agent,
          workspace_id, workspace_path, action, affected_paths_json,
          command_or_operation, command_args_json, action_digest, reason,
          risk, status, owner_confirmed, confirmation_method,
          created_at, expires_at, resolved_at, consumed_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(approval_id) DO UPDATE SET
          status = excluded.status,
          owner_confirmed = excluded.owner_confirmed,
          confirmation_method = excluded.confirmation_method,
          resolved_at = excluded.resolved_at,
          consumed_at = excluded.consumed_at`,
      )
      .run(
        rec.approvalId,
        rec.taskId,
        rec.runId ?? null,
        rec.planRevision,
        rec.requestingAgent,
        rec.workspaceId,
        rec.workspacePath,
        rec.action,
        JSON.stringify(rec.affectedPaths),
        rec.commandOrOperation,
        JSON.stringify(rec.commandArgs),
        rec.actionDigest,
        rec.reason,
        rec.risk,
        rec.status,
        rec.ownerConfirmed ? 1 : 0,
        rec.confirmationMethod,
        rec.createdAt,
        rec.expiresAt,
        rec.resolvedAt ?? null,
        rec.consumedAt ?? null,
      );
  }

  _expireIfNeeded(record) {
    if (record.status === 'Pending' && this.nowFn() > Date.parse(record.expiresAt)) {
      record.status = 'Expired';
      record.resolvedAt = new Date(this.nowFn()).toISOString();
      this._persistToDb(record);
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
    commandArgs = [],
    reason,
    risk = 'medium',
    ttlMs = DEFAULT_TTL_MS,
  }) {
    const now = this.nowFn();
    const normPaths = normalizeAffectedPaths(affectedPaths);
    const normArgs = (commandArgs || []).map(String);
    const actionDigest = computeActionDigest({
      taskId,
      runId,
      planRevision,
      workspaceId,
      action,
      commandOrOperation,
      commandArgs: normArgs,
      affectedPaths: normPaths,
    });

    const record = ApprovalRecordSchema.parse({
      approvalId: crypto.randomUUID(),
      taskId,
      runId,
      planRevision,
      requestingAgent,
      workspaceId,
      workspacePath: path.resolve(workspacePath),
      action,
      affectedPaths: normPaths,
      commandOrOperation,
      commandArgs: normArgs,
      actionDigest,
      reason,
      risk,
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + Math.max(1000, ttlMs)).toISOString(),
      status: 'Pending',
      ownerConfirmed: false,
      confirmationMethod: 'none',
      resolvedAt: null,
      consumedAt: null,
    });
    this.approvals.set(record.approvalId, record);
    this._persistToDb(record);
    this.eventHub?.publish('APPROVAL_REQUIRED', {
      approvalId: record.approvalId,
      taskId: record.taskId,
      runId: record.runId,
      action: record.action,
      risk: record.risk,
      commandOrOperation: record.commandOrOperation,
      actionDigest: record.actionDigest,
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
   * Resolve a Pending approval exclusively from the privileged main-process / IPC flow
   * with explicit main-process owner confirmation for approvals.
   */
  resolveApproval(
    approvalId,
    {
      decision,
      privilegedCaller = false,
      ownerConfirmed = false,
      confirmationMethod = 'none',
    },
  ) {
    if (!privilegedCaller) {
      throw new PermissionDeniedError(
        'Approvals can only be resolved through privileged desktop IPC confirmation.',
        { provider: 'approval', code: 'unprivileged_approval_attempt' },
      );
    }
    if (decision === 'approve' && (!ownerConfirmed || confirmationMethod === 'none')) {
      throw new PermissionDeniedError(
        'Trusted main-process owner confirmation is required to approve sensitive actions.',
        { provider: 'approval', code: 'owner_confirmation_required' },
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
    rec.ownerConfirmed = decision === 'approve';
    rec.confirmationMethod = decision === 'approve' ? String(confirmationMethod) : 'denied';
    rec.resolvedAt = new Date(this.nowFn()).toISOString();
    this._persistToDb(rec);
    this.eventHub?.publish('APPROVAL_RESOLVED', {
      approvalId: rec.approvalId,
      taskId: rec.taskId,
      runId: rec.runId,
      action: rec.action,
      status: rec.status,
      ownerConfirmed: rec.ownerConfirmed,
    });
    return structuredClone(rec);
  }

  /**
   * Validate and atomically consume a one-time approval for the exact task, run,
   * revision, workspace, action, commandArgs, affectedPaths, and immutable actionDigest.
   */
  consumeApproval(
    approvalId,
    {
      expectedTaskId,
      expectedRunId = null,
      expectedPlanRevision = 1,
      expectedWorkspaceId,
      expectedAction,
      expectedCommandOrOperation,
      expectedCommandArgs,
      expectedAffectedPaths,
      intent = null,
    },
  ) {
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
    if (rec.status !== 'Approved' || !rec.ownerConfirmed) {
      throw new PermissionDeniedError(
        `Approval is "${rec.status}" (ownerConfirmed=${rec.ownerConfirmed}), expected owner-confirmed "Approved".`,
        { provider: 'approval', code: 'approval_not_approved' },
      );
    }
    if (rec.taskId !== expectedTaskId) {
      throw new PermissionDeniedError('Approval is bound to a different taskId.', {
        provider: 'approval',
        code: 'approval_task_mismatch',
      });
    }
    if (rec.runId !== (expectedRunId ?? null)) {
      throw new PermissionDeniedError('Approval is bound to a different runId.', {
        provider: 'approval',
        code: 'approval_run_mismatch',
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

    if (expectedCommandOrOperation !== undefined && rec.commandOrOperation !== expectedCommandOrOperation) {
      throw new PermissionDeniedError('Approval commandOrOperation mismatch.', {
        provider: 'approval',
        code: 'approval_command_mismatch',
      });
    }
    if (expectedCommandArgs !== undefined) {
      const normExpectedArgs = (expectedCommandArgs || []).map(String);
      if (JSON.stringify(rec.commandArgs) !== JSON.stringify(normExpectedArgs)) {
        throw new PermissionDeniedError('Approval commandArgs mismatch.', {
          provider: 'approval',
          code: 'approval_args_mismatch',
        });
      }
    }
    if (expectedAffectedPaths !== undefined) {
      const normExpectedPaths = normalizeAffectedPaths(expectedAffectedPaths);
      if (JSON.stringify(rec.affectedPaths) !== JSON.stringify(normExpectedPaths)) {
        throw new PermissionDeniedError('Approval affectedPaths mismatch.', {
          provider: 'approval',
          code: 'approval_paths_mismatch',
        });
      }
    }

    const recomputedDigest = computeActionDigest({
      taskId: rec.taskId,
      runId: rec.runId,
      planRevision: rec.planRevision,
      workspaceId: rec.workspaceId,
      action: rec.action,
      commandOrOperation: rec.commandOrOperation,
      commandArgs: rec.commandArgs,
      affectedPaths: rec.affectedPaths,
    });
    if (recomputedDigest !== rec.actionDigest) {
      throw new PermissionDeniedError('Approval actionDigest verification failed (tampered or stale).', {
        provider: 'approval',
        code: 'approval_digest_mismatch',
      });
    }

    const consumedAt = new Date(this.nowFn()).toISOString();
    if (this.db) {
      this.db.transaction(() => {
        const info = this.db
          .prepare(
            `UPDATE approvals
             SET status = 'Consumed', consumed_at = ?
             WHERE approval_id = ? AND status = 'Approved' AND owner_confirmed = 1`,
          )
          .run(consumedAt, rec.approvalId);
        if (info.changes !== 1) {
          throw new PermissionDeniedError('Approval consumption conflict or replay blocked in SQLite.', {
            provider: 'approval',
            code: 'approval_replay_blocked',
          });
        }
        if (intent) {
          this.db
            .prepare(
              `INSERT INTO operation_intents (intent_id, run_id, task_id, operation_type, status, payload_json, created_at, completed_at)
               VALUES (?, ?, ?, ?, 'STARTED', ?, ?, NULL)`,
            )
            .run(
              intent.intentId ?? `int-${crypto.randomUUID()}`,
              intent.runId ?? rec.runId ?? `pending-${rec.taskId}`,
              rec.taskId,
              intent.operationType,
              JSON.stringify(intent.payload ?? {}),
              consumedAt,
            );
        }
      });
    }
    rec.status = 'Consumed';
    rec.consumedAt = consumedAt;
    return structuredClone(rec);
  }

  cancelForTask(taskId) {
    let count = 0;
    for (const rec of this.approvals.values()) {
      if (rec.taskId === taskId && (rec.status === 'Pending' || rec.status === 'Approved')) {
        rec.status = 'Canceled';
        rec.resolvedAt = new Date(this.nowFn()).toISOString();
        this._persistToDb(rec);
        count += 1;
      }
    }
    return count;
  }
}
