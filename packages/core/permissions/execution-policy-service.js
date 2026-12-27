import crypto from 'node:crypto';
import { z } from 'zod';
import { PermissionDeniedError } from '../../shared/errors.js';

export const ExecutionPolicySchema = z.object({
  policyId: z.string().min(1),
  projectId: z.string().min(1),
  planRevision: z.number().int().min(1),
  revision: z.number().int().min(1),
  allowedPaths: z.array(z.string()).default(['.']),
  forbiddenPaths: z.array(z.string()).default(['.env', '.git/', 'outside workspace']),
  allowedCommands: z.array(z.string()).default(['node-test', 'node-test-file', 'node-syntax-check']),
  networkRestricted: z.boolean().default(true),
  dependencyInstallPolicy: z.enum(['require_approval', 'deny']).default('require_approval'),
  maxRunDurationMs: z.number().int().positive().default(30 * 60 * 1000),
  maxCorrections: z.number().int().min(1).max(3).default(3),
  maxRetries: z.number().int().min(0).max(2).default(2),
  maxAgentTurns: z.number().int().min(1).max(50).default(25),
  maxTotalTasks: z.number().int().min(1).max(100).default(20),
  checkpointOnVerify: z.boolean().default(true),
  phaseTransitionPolicy: z.enum(['require_owner_approval', 'auto_low_risk']).default('require_owner_approval'),
  ownerApproved: z.boolean().default(false),
  createdAt: z.string(),
  expiresAt: z.string(),
});

/**
 * Phase 11 Immutable Execution Policy & Durable Budget Service.
 * Budgets persist in SQLite across restarts and Supervisor switches.
 */
export class ExecutionPolicyService {
  /**
   * @param {import('../persistence/database.js').NexusDatabase} db
   */
  constructor(db) {
    this.db = db;
  }

  approvePolicy({
    projectId,
    planRevision = 1,
    allowedPaths = ['.'],
    forbiddenPaths = ['.env', '.git/', 'outside workspace'],
    allowedCommands = ['node-test', 'node-test-file', 'node-syntax-check'],
    maxTotalTasks = 20,
    maxCorrections = 3,
    maxAgentTurns = 25,
    maxRunDurationMs = 30 * 60 * 1000,
    checkpointOnVerify = true,
    phaseTransitionPolicy = 'require_owner_approval',
    ttlMs = 24 * 60 * 60 * 1000,
    privilegedCaller = false,
    ownerConfirmed = false,
  }) {
    if (!privilegedCaller || !ownerConfirmed) {
      throw new PermissionDeniedError('Execution policy approval requires privileged IPC and owner confirmation.', {
        provider: 'policy',
        code: 'owner_confirmation_required',
      });
    }

    const latest = this.db
      .prepare('SELECT MAX(revision) AS maxRev FROM execution_policies WHERE project_id = ?')
      .get(projectId);
    const revision = (latest?.maxRev ?? 0) + 1;
    const now = new Date();
    const policy = ExecutionPolicySchema.parse({
      policyId: `pol-${crypto.randomUUID().slice(0, 10)}`,
      projectId,
      planRevision,
      revision,
      allowedPaths,
      forbiddenPaths,
      allowedCommands,
      maxTotalTasks,
      maxCorrections,
      maxAgentTurns,
      maxRunDurationMs,
      checkpointOnVerify,
      phaseTransitionPolicy,
      ownerApproved: true,
      createdAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + ttlMs).toISOString(),
    });

    this.db
      .prepare(
        `INSERT INTO execution_policies (policy_id, project_id, plan_revision, revision, owner_approved, payload_json, created_at, expires_at)
         VALUES (?, ?, ?, ?, 1, ?, ?, ?)`,
      )
      .run(
        policy.policyId,
        projectId,
        planRevision,
        revision,
        JSON.stringify(policy),
        policy.createdAt,
        policy.expiresAt,
      );

    return policy;
  }

  getActivePolicy(projectId) {
    const row = this.db
      .prepare('SELECT payload_json FROM execution_policies WHERE project_id = ? ORDER BY revision DESC LIMIT 1')
      .get(projectId);
    if (!row) return null;
    return JSON.parse(row.payload_json);
  }

  assertValidAutonomousPolicy(projectId, planRevision) {
    const pol = this.getActivePolicy(projectId);
    if (!pol || !pol.ownerApproved) {
      throw new PermissionDeniedError(
        'AUTONOMOUS mode requires an owner-approved Execution Policy.',
        { provider: 'policy', code: 'missing_execution_policy' },
      );
    }
    if (pol.planRevision !== planRevision) {
      throw new PermissionDeniedError(
        `Execution Policy is bound to plan revision ${pol.planRevision}, not ${planRevision}. Re-approve policy.`,
        { provider: 'policy', code: 'stale_execution_policy' },
      );
    }
    if (Date.now() > Date.parse(pol.expiresAt)) {
      throw new PermissionDeniedError('Execution Policy has expired; renew owner approval.', {
        provider: 'policy',
        code: 'expired_execution_policy',
      });
    }
    return pol;
  }

  getBudget(projectId) {
    const row = this.db.prepare('SELECT * FROM execution_budgets WHERE project_id = ?').get(projectId);
    if (!row) {
      return {
        projectId,
        tasksExecuted: 0,
        correctionsUsed: 0,
        retriesUsed: 0,
        turnsUsed: 0,
        elapsedMs: 0,
      };
    }
    return {
      projectId: row.project_id,
      tasksExecuted: row.tasks_executed,
      correctionsUsed: row.corrections_used,
      retriesUsed: row.retries_used,
      turnsUsed: row.turns_used,
      elapsedMs: row.elapsed_ms,
      updatedAt: row.updated_at,
    };
  }

  recordUsage(projectId, { tasksDelta = 0, correctionsDelta = 0, retriesDelta = 0, turnsDelta = 0, elapsedDeltaMs = 0 }) {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO execution_budgets (project_id, tasks_executed, corrections_used, retries_used, turns_used, elapsed_ms, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(project_id) DO UPDATE SET
           tasks_executed = tasks_executed + excluded.tasks_executed,
           corrections_used = corrections_used + excluded.corrections_used,
           retries_used = retries_used + excluded.retries_used,
           turns_used = turns_used + excluded.turns_used,
           elapsed_ms = elapsed_ms + excluded.elapsed_ms,
           updated_at = excluded.updated_at`,
      )
      .run(projectId, tasksDelta, correctionsDelta, retriesDelta, turnsDelta, elapsedDeltaMs, now);
    return this.getBudget(projectId);
  }

  assertWithinBudget(projectId) {
    const pol = this.getActivePolicy(projectId);
    if (!pol) return;
    if (Date.now() > Date.parse(pol.expiresAt)) {
      throw new PermissionDeniedError('Execution Policy has expired; renew owner approval.', {
        provider: 'policy',
        code: 'expired_execution_policy',
      });
    }
    const budget = this.getBudget(projectId);
    if (budget.tasksExecuted >= pol.maxTotalTasks) {
      throw new PermissionDeniedError(
        `Execution budget reached: ${budget.tasksExecuted}/${pol.maxTotalTasks} tasks executed.`,
        { provider: 'policy', code: 'budget_tasks_exhausted' },
      );
    }
    if (budget.correctionsUsed >= pol.maxCorrections * Math.max(1, pol.maxTotalTasks)) {
      throw new PermissionDeniedError('Execution correction budget exhausted.', {
        provider: 'policy',
        code: 'budget_corrections_exhausted',
      });
    }
    if (budget.retriesUsed >= pol.maxRetries * Math.max(1, pol.maxTotalTasks)) {
      throw new PermissionDeniedError('Execution retry budget exhausted.', {
        provider: 'policy',
        code: 'budget_retries_exhausted',
      });
    }
    if (budget.turnsUsed >= pol.maxAgentTurns) {
      throw new PermissionDeniedError(
        `Execution turn budget exhausted: ${budget.turnsUsed}/${pol.maxAgentTurns} turns.`,
        { provider: 'policy', code: 'budget_turns_exhausted' },
      );
    }
    if (budget.elapsedMs >= pol.maxRunDurationMs) {
      throw new PermissionDeniedError('Execution time budget exhausted.', {
        provider: 'policy',
        code: 'budget_time_exhausted',
      });
    }
  }

  assertTaskAndCommandsAllowed(projectId, planRevision, { allowedPaths = [], verificationCommands = [] } = {}) {
    const pol = this.getActivePolicy(projectId);
    if (!pol) return;
    if (pol.planRevision !== planRevision) {
      throw new PermissionDeniedError(
        `Execution Policy is bound to plan revision ${pol.planRevision}, not ${planRevision}.`,
        { provider: 'policy', code: 'stale_execution_policy' },
      );
    }
    if (Date.now() > Date.parse(pol.expiresAt)) {
      throw new PermissionDeniedError('Execution Policy has expired; renew owner approval.', {
        provider: 'policy',
        code: 'expired_execution_policy',
      });
    }

    const norm = (p) => String(p || '').replace(/\\/g, '/').replace(/^\.\//, '');
    const forbidden = (pol.forbiddenPaths ?? []).map(norm).filter(Boolean);
    const permitted = (pol.allowedPaths ?? ['.']).map(norm).filter(Boolean);
    const allowAll = permitted.includes('.');

    for (const rawPath of allowedPaths) {
      const p = norm(rawPath);
      if (!p) continue;
      if (forbidden.some((f) => p === f || p.startsWith(`${f.replace(/\/$/, '')}/`))) {
        throw new PermissionDeniedError(`Path "${rawPath}" is forbidden by Execution Policy.`, {
          provider: 'policy',
          code: 'policy_path_forbidden',
        });
      }
      if (!allowAll && !permitted.some((a) => p === a || p.startsWith(`${a.replace(/\/$/, '')}/`))) {
        throw new PermissionDeniedError(`Path "${rawPath}" is outside Execution Policy allowedPaths.`, {
          provider: 'policy',
          code: 'policy_scope_violation',
        });
      }
    }

    const allowedCmds = new Set(pol.allowedCommands ?? []);
    for (const cmd of verificationCommands) {
      const cmdId = typeof cmd === 'string' ? cmd : cmd?.commandId;
      if (cmdId && !allowedCmds.has(cmdId)) {
        throw new PermissionDeniedError(`Verification command "${cmdId}" is not allowed by Execution Policy.`, {
          provider: 'policy',
          code: 'policy_command_denied',
        });
      }
    }
  }
}
