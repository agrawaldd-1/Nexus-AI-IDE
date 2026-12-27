import crypto from 'node:crypto';
import { PermissionDeniedError } from '../../shared/errors.js';
import { getEligibleTasks } from '../planning/dependency-graph.js';

export const QUEUE_STATES = Object.freeze({
  QUEUED: 'QUEUED',
  CLAIMED: 'CLAIMED',
  RUNNING: 'RUNNING',
  COMPLETED: 'COMPLETED',
  FAILED: 'FAILED',
  CANCELED: 'CANCELED',
  BLOCKED: 'BLOCKED',
});

/**
 * SQLite-backed durable task queue enforcing:
 * - Dependency readiness via DAG
 * - Idempotent enqueueing (no duplicate queue items per task revision)
 * - Global single-writer concurrency per project (1 active CLAIMED/RUNNING item)
 * - Bounded transient retry backoff
 * - Restart recovery reconciliation
 */
export class TaskQueue {
  /**
   * @param {object} opts
   * @param {import('../persistence/database.js').NexusDatabase} opts.db
   * @param {import('../planning/plan-service.js').PlanService} opts.planService
   */
  constructor({ db, planService }) {
    this.db = db;
    this.planService = planService;
  }

  /**
   * Enqueue all dependency-eligible tasks from the project's active approved plan.
   * Idempotent: already queued/claimed/running/completed items for the same task & revision are skipped.
   * @param {string} projectId
   */
  enqueueEligibleTasks(projectId) {
    const active = this.planService.getActivePlanForProject(projectId);
    if (!active || !active.plan) {
      return { enqueued: [], skipped: 0 };
    }

    const currentRev = active.plan.current_revision ?? 1;
    // Cancel stale queue items referencing obsolete plan revisions
    this.db
      .prepare(
        `UPDATE task_queue SET state = 'CANCELED', updated_at = ?
         WHERE project_id = ? AND plan_revision != ? AND state IN ('QUEUED', 'BLOCKED')`,
      )
      .run(new Date().toISOString(), projectId, currentRev);

    // Strict phase ordering: only enqueue tasks from the earliest phase that is not APPROVED/COMPLETED.
    // Even if a later-phase task omitted cross-phase dependencies, it cannot run before earlier phases finish & are approved.
    const phases = [...(active.phases ?? [])].sort((a, b) => a.ordinal - b.ordinal);
    const allowedPhaseIds = new Set();
    for (const ph of phases) {
      const shortId = ph.phase_id.includes(':r') ? ph.phase_id.split(':').pop() : ph.phase_id;
      const phaseTasks = active.tasks.filter(
        (t) => t.phase_id === shortId || t.phase_id === ph.phase_id,
      );
      const allVerified = phaseTasks.length > 0 && phaseTasks.every((t) => t.status === 'TASK_VERIFIED');
      const isGateApproved = ph.status === 'APPROVED' || ph.status === 'COMPLETED';

      if (ph.status === 'AWAITING_PHASE_APPROVAL') {
        // Gate pending: no tasks in this or later phases can be enqueued
        break;
      }
      if (!allVerified || !isGateApproved) {
        // This is the earliest active phase; only its tasks are eligible
        allowedPhaseIds.add(shortId);
        allowedPhaseIds.add(ph.phase_id);
        break;
      }
    }

    const depRows = this.db
      .prepare('SELECT task_id, depends_on_task_id, project_id FROM task_dependencies WHERE project_id = ?')
      .all(projectId);

    const eligible = getEligibleTasks(active.tasks, depRows).filter(
      (t) => phases.length === 0 || allowedPhaseIds.has(t.phase_id),
    );
    const now = new Date().toISOString();
    const enqueued = [];
    let skipped = 0;

    this.db.transaction(() => {
      const insertStmt = this.db.prepare(
        `INSERT OR IGNORE INTO task_queue (
          queue_item_id, project_id, workspace_id, task_id, task_revision, plan_revision,
          priority, state, idempotency_key, retry_count, claim_owner, claim_expires_at,
          scheduled_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, NULL, ?, ?)`,
      );

      for (const task of eligible) {
        const idempotencyKey = `${projectId}:${task.task_id}:rev${task.task_revision}`;
        const queueItemId = `qi-${crypto.randomUUID()}`;
        const info = insertStmt.run(
          queueItemId,
          projectId,
          active.plan.workspace_id ?? active.plan.project_id ?? projectId,
          task.task_id,
          task.task_revision,
          task.plan_revision,
          task.priority ?? 100,
          QUEUE_STATES.QUEUED,
          idempotencyKey,
          now,
          now,
        );
        if (info.changes > 0) {
          enqueued.push({
            queueItemId,
            taskId: task.task_id,
            taskRevision: task.task_revision,
            planRevision: task.plan_revision,
            title: task.title,
          });
        } else {
          skipped += 1;
        }
      }
    });

    return { enqueued, skipped };
  }

  /**
   * Claim the next eligible QUEUED item for a project if no item is currently CLAIMED or RUNNING.
   * @param {string} projectId
   * @param {string} [claimOwner='orchestrator']
   * @param {number} [leaseMs=300000]
   */
  claimNextEligibleTask(projectId, claimOwner = 'orchestrator', leaseMs = 300_000) {
    return this.db.transaction(() => {
      const active = this.db
        .prepare(
          `SELECT queue_item_id, task_id, state FROM task_queue
           WHERE project_id = ? AND state IN ('CLAIMED', 'RUNNING')
           LIMIT 1`,
        )
        .get(projectId);

      if (active) {
        return null;
      }

      const next = this.db
        .prepare(
          `SELECT * FROM task_queue
           WHERE project_id = ? AND state = 'QUEUED'
           ORDER BY priority ASC, scheduled_at ASC
           LIMIT 1`,
        )
        .get(projectId);

      if (!next) {
        return null;
      }

      const now = new Date();
      const expiresAt = new Date(now.getTime() + leaseMs).toISOString();
      const info = this.db
        .prepare(
          `UPDATE task_queue
           SET state = 'CLAIMED', claim_owner = ?, claim_expires_at = ?, updated_at = ?
           WHERE queue_item_id = ? AND state = 'QUEUED'`,
        )
        .run(claimOwner, expiresAt, now.toISOString(), next.queue_item_id);

      if (info.changes === 0) {
        return null;
      }

      return this.db
        .prepare('SELECT * FROM task_queue WHERE queue_item_id = ?')
        .get(next.queue_item_id);
    });
  }

  markRunning(queueItemId, claimOwner = 'orchestrator') {
    const now = new Date().toISOString();
    const info = this.db
      .prepare(
        `UPDATE task_queue
         SET state = 'RUNNING', updated_at = ?
         WHERE queue_item_id = ? AND state = 'CLAIMED' AND claim_owner = ?`,
      )
      .run(now, queueItemId, claimOwner);
    if (info.changes === 0) {
      throw new PermissionDeniedError('Cannot mark queue item running: claim mismatch or invalid state.', {
        provider: 'orchestrator',
        code: 'queue_claim_mismatch',
      });
    }
    return this.db.prepare('SELECT * FROM task_queue WHERE queue_item_id = ?').get(queueItemId);
  }

  completeQueueItem(queueItemId) {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE task_queue
         SET state = 'COMPLETED', claim_owner = NULL, claim_expires_at = NULL, updated_at = ?
         WHERE queue_item_id = ?`,
      )
      .run(now, queueItemId);
    return this.db.prepare('SELECT * FROM task_queue WHERE queue_item_id = ?').get(queueItemId);
  }

  blockQueueItem(queueItemId) {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE task_queue
         SET state = 'BLOCKED', updated_at = ?
         WHERE queue_item_id = ?`,
      )
      .run(now, queueItemId);
    return this.db.prepare('SELECT * FROM task_queue WHERE queue_item_id = ?').get(queueItemId);
  }

  /**
   * Handle failure of a queue item. Only transient failures retry up to maxRetries.
   * @param {string} queueItemId
   * @param {object} [opts]
   * @param {boolean} [opts.transient=false]
   * @param {number} [opts.maxRetries=2]
   */
  failOrRetryQueueItem(queueItemId, { transient = false, maxRetries = 2 } = {}) {
    return this.db.transaction(() => {
      const item = this.db
        .prepare('SELECT * FROM task_queue WHERE queue_item_id = ?')
        .get(queueItemId);
      if (!item) return null;

      const now = new Date().toISOString();
      if (transient && Number(item.retry_count) < maxRetries) {
        this.db
          .prepare(
            `UPDATE task_queue
             SET state = 'QUEUED', retry_count = retry_count + 1, claim_owner = NULL, claim_expires_at = NULL, updated_at = ?
             WHERE queue_item_id = ?`,
          )
          .run(now, queueItemId);
      } else {
        this.db
          .prepare(
            `UPDATE task_queue
             SET state = 'FAILED', claim_owner = NULL, claim_expires_at = NULL, updated_at = ?
             WHERE queue_item_id = ?`,
          )
          .run(now, queueItemId);
      }
      return this.db.prepare('SELECT * FROM task_queue WHERE queue_item_id = ?').get(queueItemId);
    });
  }

  cancelQueueForProject(projectId) {
    const now = new Date().toISOString();
    const info = this.db
      .prepare(
        `UPDATE task_queue
         SET state = 'CANCELED', claim_owner = NULL, claim_expires_at = NULL, updated_at = ?
         WHERE project_id = ? AND state IN ('QUEUED', 'CLAIMED', 'RUNNING')`,
      )
      .run(now, projectId);
    return { canceledCount: info.changes };
  }

  /**
   * On restart, any CLAIMED or RUNNING items must be transitioned to BLOCKED so they
   * cannot silently re-execute without reconciliation.
   */
  reconcileInterruptedClaims(projectId = null) {
    const now = new Date().toISOString();
    const whereClause = projectId
      ? `project_id = ? AND state IN ('CLAIMED', 'RUNNING')`
      : `state IN ('CLAIMED', 'RUNNING')`;
    const params = projectId ? [now, projectId] : [now];

    const interrupted = projectId
      ? this.db
          .prepare(`SELECT * FROM task_queue WHERE project_id = ? AND state IN ('CLAIMED', 'RUNNING')`)
          .all(projectId)
      : this.db.prepare(`SELECT * FROM task_queue WHERE state IN ('CLAIMED', 'RUNNING')`).all();

    if (interrupted.length > 0) {
      this.db
        .prepare(
          `UPDATE task_queue
           SET state = 'BLOCKED', updated_at = ?
           WHERE ${whereClause}`,
        )
        .run(...params);
    }

    return interrupted;
  }

  getQueueStatus(projectId) {
    const items = this.db
      .prepare('SELECT * FROM task_queue WHERE project_id = ? ORDER BY priority ASC, scheduled_at ASC')
      .all(projectId);
    const activeItem = items.find((i) => i.state === 'CLAIMED' || i.state === 'RUNNING') ?? null;
    const counts = {
      queued: 0,
      claimed: 0,
      running: 0,
      completed: 0,
      failed: 0,
      canceled: 0,
      blocked: 0,
    };
    for (const item of items) {
      const k = String(item.state || '').toLowerCase();
      if (k in counts) counts[k] += 1;
    }
    return { items, activeItem, counts };
  }
}
