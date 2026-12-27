import crypto from 'node:crypto';
import { z } from 'zod';
import { PermissionDeniedError } from '../../shared/errors.js';
import { redactObject } from '../../shared/security/redaction.js';

export const PROTOCOL_VERSION = 1;

export const AGENT_MESSAGE_TYPES = Object.freeze([
  'PLAN_PROPOSAL',
  'TASK_ASSIGNMENT',
  'IMPLEMENTATION_STARTED',
  'IMPLEMENTATION_RESULT',
  'EVIDENCE_REPORT',
  'VERIFICATION_REQUEST',
  'VERIFICATION_RESULT',
  'REVIEW_REQUEST',
  'REVIEW_RESULT',
  'CORRECTION_REQUEST',
  'TASK_COMPLETED',
  'NEXT_TASK_PROPOSAL',
  'APPROVAL_REQUIRED',
  'PHASE_GATE',
  'RUN_BLOCKED',
  'RUN_CANCELED',
]);

export const AgentMessageEnvelopeSchema = z.object({
  messageId: z.string().min(1),
  protocolVersion: z.literal(PROTOCOL_VERSION),
  type: z.enum(AGENT_MESSAGE_TYPES),
  senderRole: z.enum(['user', 'supervisor', 'developer', 'orchestrator', 'verifier', 'reviewer']),
  recipientRole: z.enum(['user', 'supervisor', 'developer', 'orchestrator', 'verifier', 'reviewer', 'broadcast']),
  projectId: z.string().min(1),
  workspaceId: z.string().min(1),
  planId: z.string().nullable().optional(),
  planRevision: z.number().int().nonnegative().nullable().optional(),
  taskId: z.string().nullable().optional(),
  taskRevision: z.number().int().nonnegative().nullable().optional(),
  runId: z.string().nullable().optional(),
  attempt: z.number().int().nonnegative().nullable().optional(),
  timestamp: z.string().min(1),
  payload: z.record(z.unknown()).default({}),
});

/**
 * Validated, redacted, SQLite-persisted Agent-to-Agent protocol bus.
 * Rejects malformed envelopes, cross-project messages, and stale task/plan revisions.
 */
export class AgentProtocolBus {
  /**
   * @param {object} opts
   * @param {import('../persistence/database.js').NexusDatabase} opts.db
   * @param {import('../../server/services/event-hub.js').SseEventHub} [opts.eventHub]
   */
  constructor({ db, eventHub = null }) {
    this.db = db;
    this.eventHub = eventHub;
  }

  /**
   * Validate, redact, persist in `run_events`, and optionally broadcast via SSE.
   * @param {object} input
   * @param {object} [context]
   * @param {string} [context.expectedProjectId]
   * @param {number} [context.expectedPlanRevision]
   * @param {number} [context.expectedTaskRevision]
   */
  emit(input, context = {}) {
    const envelope = AgentMessageEnvelopeSchema.parse({
      messageId: input.messageId ?? `msg-${crypto.randomUUID()}`,
      protocolVersion: PROTOCOL_VERSION,
      timestamp: input.timestamp ?? new Date().toISOString(),
      ...input,
      payload: redactObject(input.payload ?? {}),
    });

    if (context.expectedProjectId && envelope.projectId !== context.expectedProjectId) {
      throw new PermissionDeniedError(
        `Cross-project protocol message rejected (${envelope.projectId} !== ${context.expectedProjectId}).`,
        { provider: 'orchestrator', code: 'cross_project_message' },
      );
    }
    if (
      context.expectedPlanRevision != null &&
      envelope.planRevision != null &&
      envelope.planRevision !== context.expectedPlanRevision
    ) {
      throw new PermissionDeniedError(
        `Stale plan revision rejected (${envelope.planRevision} !== ${context.expectedPlanRevision}).`,
        { provider: 'orchestrator', code: 'stale_plan_revision' },
      );
    }
    if (
      context.expectedTaskRevision != null &&
      envelope.taskRevision != null &&
      envelope.taskRevision !== context.expectedTaskRevision
    ) {
      throw new PermissionDeniedError(
        `Stale task revision rejected (${envelope.taskRevision} !== ${context.expectedTaskRevision}).`,
        { provider: 'orchestrator', code: 'stale_task_revision' },
      );
    }

    const info = this.db
      .prepare(
        `INSERT INTO run_events (event_id, run_id, task_id, project_id, event_type, payload_json, timestamp)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        envelope.messageId,
        envelope.runId ?? null,
        envelope.taskId ?? null,
        envelope.projectId,
        envelope.type,
        JSON.stringify(envelope),
        envelope.timestamp,
      );

    const seq = Number(info.lastInsertRowid);
    const stored = { seq, ...envelope };

    if (this.eventHub) {
      this.eventHub.publish(envelope.type, stored);
    }

    return stored;
  }

  /**
   * Read persisted protocol events after a given sequence number for reconnect replay.
   */
  listAfterSeq(afterSeq = 0, { projectId = null, limit = 100 } = {}) {
    const safeLimit = Math.min(Math.max(1, Number(limit) || 100), 500);
    const rows = projectId
      ? this.db
          .prepare(
            `SELECT seq, event_id, run_id, task_id, project_id, event_type, payload_json, timestamp
             FROM run_events
             WHERE seq > ? AND project_id = ?
             ORDER BY seq ASC
             LIMIT ?`,
          )
          .all(afterSeq, projectId, safeLimit)
      : this.db
          .prepare(
            `SELECT seq, event_id, run_id, task_id, project_id, event_type, payload_json, timestamp
             FROM run_events
             WHERE seq > ?
             ORDER BY seq ASC
             LIMIT ?`,
          )
          .all(afterSeq, safeLimit);

    return rows.map((r) => ({
      seq: r.seq,
      ...JSON.parse(r.payload_json),
    }));
  }
}
