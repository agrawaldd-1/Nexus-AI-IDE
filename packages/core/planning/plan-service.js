import crypto from 'node:crypto';
import path from 'node:path';
import { z } from 'zod';
import { PermissionDeniedError, ProviderError } from '../../shared/errors.js';
import { extractJsonObject } from '../orchestrator/supervisor-protocol.js';
import { validateTaskDependencyGraph } from './dependency-graph.js';

export const PlanTaskDraftSchema = z.object({
  taskId: z.string().min(1),
  phaseId: z.string().min(1),
  title: z.string().min(3).max(180),
  objective: z.string().min(5).max(4000),
  allowedPaths: z.array(z.string().min(1)).min(1).default(['.']),
  forbiddenPaths: z.array(z.string().min(1)).default(['.env', '.git/', 'outside workspace']),
  dependencies: z.array(z.string()).default([]),
  acceptanceCriteria: z.array(z.string().min(1)).min(1),
  verification: z
    .array(
      z.object({
        verificationSpecId: z.string().optional(),
        type: z.enum(['test', 'syntax', 'lint']).default('test'),
        commandId: z.enum(['node-test', 'node-test-file', 'node-syntax-check']).default('node-test'),
        targetFile: z.string().optional(),
        required: z.boolean().default(true),
      }),
    )
    .default([{ type: 'test', commandId: 'node-test', required: true }]),
  risk: z.enum(['low', 'medium', 'high', 'critical']).default('medium'),
  maxCorrections: z.number().int().min(0).max(3).default(3),
});

export const PlanPhaseDraftSchema = z.object({
  phaseId: z.string().min(1),
  ordinal: z.number().int().min(1),
  title: z.string().min(2).max(160),
  objective: z.string().min(3).max(1000),
});

export const ProjectPlanProposalSchema = z.object({
  projectName: z.string().min(1).max(160),
  objective: z.string().min(5).max(4000),
  intendedUsers: z.array(z.string()).default([]),
  functionalRequirements: z.array(z.string()).min(1),
  nonFunctionalRequirements: z.array(z.string()).default([]),
  architectureProposal: z.string().min(5).max(8000),
  technologyStack: z.array(z.string()).default([]),
  securityRequirements: z.array(z.string()).default([]),
  databaseDesign: z.string().default(''),
  apiDesign: z.string().default(''),
  phases: z.array(PlanPhaseDraftSchema).min(1),
  tasks: z.array(PlanTaskDraftSchema).min(1),
  assumptions: z.array(z.string()).default([]),
  openQuestions: z.array(z.string()).default([]),
});

/**
 * Authoritative SQLite-backed project planning & immutable revision service.
 */
export class PlanService {
  /**
   * @param {object} opts
   * @param {import('../persistence/database.js').NexusDatabase} opts.db
   * @param {import('../memory/project-memory-service.js').ProjectMemoryService} [opts.memoryService]
   */
  constructor({ db, memoryService = null }) {
    this.db = db;
    this.memoryService = memoryService;
  }

  ensureProject({ projectId, name, workspacePath }) {
    const now = new Date().toISOString();
    const existing = this.db
      .prepare('SELECT * FROM projects WHERE project_id = ?')
      .get(projectId);
    if (existing) return existing;

    this.db
      .prepare(
        `INSERT INTO projects (project_id, name, workspace_path, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(projectId, name || path.basename(workspacePath), path.resolve(workspacePath), now, now);
    return this.db.prepare('SELECT * FROM projects WHERE project_id = ?').get(projectId);
  }

  listProjects() {
    return this.db
      .prepare('SELECT * FROM projects WHERE archived = 0 ORDER BY updated_at DESC')
      .all();
  }

  getProject(projectId) {
    return this.db.prepare('SELECT * FROM projects WHERE project_id = ?').get(projectId) ?? null;
  }

  async proposePlanWithSupervisor({
    projectId,
    projectName,
    workspacePath,
    goalPrompt,
    supervisorAdapter,
    model = undefined,
  }) {
    this.ensureProject({ projectId, name: projectName, workspacePath });

    const prompt = [
      `Create a structured software engineering project plan for "${projectName}".`,
      `Owner Request: ${goalPrompt}`,
      'Return ONLY valid JSON matching ProjectPlanProposalSchema with fields:',
      '{ projectName, objective, intendedUsers: string[], functionalRequirements: string[], nonFunctionalRequirements: string[], architectureProposal: string, technologyStack: string[], securityRequirements: string[], databaseDesign: string, apiDesign: string, phases: [{ phaseId, ordinal, title, objective }], tasks: [{ taskId, phaseId, title, objective, allowedPaths: string[], forbiddenPaths: string[], dependencies: string[], acceptanceCriteria: string[], verification: [{ type: "test"|"syntax", commandId: "node-test"|"node-test-file"|"node-syntax-check", required: true }], risk: "low"|"medium"|"high", maxCorrections: 3 }], assumptions: string[], openQuestions: string[] }.',
      'Ensure task dependencies form a valid DAG with no cycles and no backward phase dependencies.',
    ].join('\n\n');

    const turn = await supervisorAdapter.sendTurn({
      projectId,
      taskId: `plan-propose-${Date.now()}`,
      runId: crypto.randomUUID(),
      model,
      instructions:
        'You are the Nexus Supervisor Architect. Output ONLY valid JSON for the structured project plan. Do not emit markdown prose outside JSON.',
      prompt,
      input: [{ role: 'user', content: prompt }],
    });

    const raw = extractJsonObject(turn.text);
    const parsed = ProjectPlanProposalSchema.parse({
      projectName,
      ...raw,
    });
    return this.saveDraftPlan({ projectId, projectName, workspacePath, proposal: parsed });
  }

  saveDraftPlan({ projectId, projectName, workspacePath, proposal }) {
    const validated = ProjectPlanProposalSchema.parse(proposal);
    validateTaskDependencyGraph({
      projectId,
      phases: validated.phases,
      tasks: validated.tasks,
    });

    this.ensureProject({ projectId, name: projectName || validated.projectName, workspacePath });
    const now = new Date().toISOString();

    return this.db.transaction(() => {
      const existingPlan = this.db
        .prepare('SELECT * FROM plans WHERE project_id = ? ORDER BY updated_at DESC LIMIT 1')
        .get(projectId);

      const planId = existingPlan?.plan_id ?? `plan-${crypto.randomUUID().slice(0, 8)}`;
      let revision = 1;

      if (!existingPlan) {
        this.db
          .prepare(
            `INSERT INTO plans (plan_id, project_id, title, objective, current_revision, status, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(planId, projectId, validated.projectName, validated.objective, 1, 'DRAFT', now, now);
      } else {
        const latestRev = this.db
          .prepare(
            'SELECT * FROM plan_revisions WHERE plan_id = ? ORDER BY revision DESC LIMIT 1',
          )
          .get(planId);
        // Never mutate an approved revision! Create a new revision instead.
        if (latestRev && latestRev.status === 'APPROVED') {
          revision = latestRev.revision + 1;
        } else {
          revision = latestRev?.revision ?? 1;
        }
      }

      const existingDraft = this.db
        .prepare('SELECT * FROM plan_revisions WHERE plan_id = ? AND revision = ?')
        .get(planId, revision);

      if (existingDraft && existingDraft.status === 'APPROVED') {
        revision += 1;
      }

      this.db
        .prepare(
          `INSERT OR REPLACE INTO plan_revisions (plan_id, revision, spec_json, status, approved_at, created_at)
           VALUES (?, ?, ?, 'DRAFT', NULL, ?)`,
        )
        .run(planId, revision, JSON.stringify(validated), now);

      this.db
        .prepare('UPDATE plans SET title = ?, objective = ?, updated_at = ? WHERE plan_id = ?')
        .run(validated.projectName, validated.objective, now, planId);

      return {
        planId,
        projectId,
        revision,
        status: 'DRAFT',
        proposal: validated,
      };
    });
  }

  /**
   * Approve and activate a DRAFT plan revision atomically.
   * Requires privileged IPC + explicit owner confirmation.
   * Materializes phases, tasks, dependencies, acceptance criteria, verification specs,
   * and approved project memory entries, while invalidating stale approvals.
   */
  approvePlanRevision({
    planId,
    revision,
    privilegedCaller = false,
    ownerConfirmed = false,
  }) {
    if (!privilegedCaller || !ownerConfirmed) {
      throw new PermissionDeniedError(
        'Plan activation requires privileged IPC and explicit owner confirmation.',
        { provider: 'planning', code: 'owner_confirmation_required' },
      );
    }

    const revRow = this.db
      .prepare('SELECT * FROM plan_revisions WHERE plan_id = ? AND revision = ?')
      .get(planId, revision);
    if (!revRow) {
      throw new ProviderError(`Plan revision ${planId}@v${revision} not found.`, {
        provider: 'planning',
        code: 'plan_revision_not_found',
      });
    }
    if (revRow.status === 'APPROVED') {
      return this.getPlanDetails(planId);
    }

    const planRow = this.db.prepare('SELECT * FROM plans WHERE plan_id = ?').get(planId);
    // Prevent plan activation while an active write operation is in progress for this project
    const activeQueue = this.db
      .prepare("SELECT task_id FROM task_queue WHERE project_id = ? AND state IN ('CLAIMED', 'RUNNING') LIMIT 1")
      .get(planRow.project_id);
    if (activeQueue) {
      throw new PermissionDeniedError(
        `Cannot activate revised plan while task "${activeQueue.task_id}" is active.`,
        { provider: 'planning', code: 'active_write_in_progress' },
      );
    }
    const activeRun = this.db
      .prepare(
        "SELECT run_id FROM runs WHERE project_id = ? AND status IN ('IMPLEMENTING', 'VERIFYING', 'REVIEWING', 'CANCELING') LIMIT 1",
      )
      .get(planRow.project_id);
    if (activeRun) {
      throw new PermissionDeniedError(
        `Cannot activate revised plan while run "${activeRun.run_id}" is active.`,
        { provider: 'planning', code: 'active_write_in_progress' },
      );
    }

    const proposal = ProjectPlanProposalSchema.parse(JSON.parse(revRow.spec_json));
    validateTaskDependencyGraph({
      projectId: planRow.project_id,
      phases: proposal.phases,
      tasks: proposal.tasks,
    });

    const now = new Date().toISOString();

    this.db.transaction(() => {
      this.db
        .prepare(
          'UPDATE plan_revisions SET status = ?, approved_at = ? WHERE plan_id = ? AND revision = ?',
        )
        .run('APPROVED', now, planId, revision);

      this.db
        .prepare(
          'UPDATE plans SET current_revision = ?, status = ?, updated_at = ? WHERE plan_id = ?',
        )
        .run(revision, 'ACTIVE', now, planId);

      this.db
        .prepare(
          'UPDATE projects SET active_plan_id = ?, active_plan_revision = ?, updated_at = ? WHERE project_id = ?',
        )
        .run(planId, revision, now, planRow.project_id);

      // Invalidate any older unconsumed approvals and stale queued items for this project upon revision change
      this.db
        .prepare(
          `UPDATE approvals SET status = 'Canceled', resolved_at = ?
           WHERE workspace_id = ? AND status IN ('Pending', 'Approved')`,
        )
        .run(now, planRow.project_id);
      this.db
        .prepare(
          `UPDATE task_queue SET state = 'CANCELED', updated_at = ?
           WHERE project_id = ? AND plan_revision < ? AND state IN ('QUEUED', 'BLOCKED')`,
        )
        .run(now, planRow.project_id, revision);

      // Mark obsolete tasks from previous revisions that are not in the new revision without deleting history
      const scopeTaskId = (rawId) =>
        String(rawId).startsWith(`${planRow.project_id}__`)
          ? String(rawId)
          : `${planRow.project_id}__${rawId}`;
      const newTaskIds = new Set(proposal.tasks.map((t) => scopeTaskId(t.taskId)));
      const oldTasks = this.db
        .prepare('SELECT task_id FROM tasks WHERE project_id = ? AND plan_id = ?')
        .all(planRow.project_id, planId);
      for (const oldT of oldTasks) {
        if (!newTaskIds.has(oldT.task_id)) {
          this.db
            .prepare("UPDATE tasks SET status = 'OBSOLETE', updated_at = ? WHERE task_id = ? AND project_id = ?")
            .run(now, oldT.task_id, planRow.project_id);
        }
      }

      // Materialize phases
      for (const ph of proposal.phases) {
        const scopedPhaseId = `${planId}:r${revision}:${ph.phaseId}`;
        this.db
          .prepare(
            `INSERT OR REPLACE INTO phases (phase_id, plan_id, plan_revision, ordinal, title, objective, status)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(scopedPhaseId, planId, revision, ph.ordinal, ph.title, ph.objective, 'READY');
      }

      // Materialize tasks + immutable task_revisions + dependencies + criteria + verification specs
      for (const t of proposal.tasks) {
        const scopedTaskId = scopeTaskId(t.taskId);
        const existingTask = this.db
          .prepare('SELECT * FROM tasks WHERE task_id = ? AND project_id = ?')
          .get(scopedTaskId, planRow.project_id);
        const taskRev = existingTask ? existingTask.task_revision + 1 : 1;
        // Never inherit TASK_VERIFIED across plan revisions
        const nextStatus = 'READY';

        // Invalidate prior verification results for revised tasks
        if (existingTask) {
          this.db
            .prepare('DELETE FROM verification_results WHERE task_id = ?')
            .run(scopedTaskId);
        }

        this.db
          .prepare(
            `INSERT OR REPLACE INTO tasks
             (task_id, project_id, plan_id, plan_revision, task_revision, phase_id, title, objective,
              allowed_paths_json, forbidden_paths_json, risk, max_corrections, attempts, status, latest_run_id, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            scopedTaskId,
            planRow.project_id,
            planId,
            revision,
            taskRev,
            t.phaseId,
            t.title,
            t.objective,
            JSON.stringify(t.allowedPaths),
            JSON.stringify(t.forbiddenPaths),
            t.risk,
            t.maxCorrections,
            existingTask?.attempts ?? 0,
            nextStatus,
            existingTask?.latest_run_id ?? null,
            existingTask?.created_at ?? now,
            now,
          );

        this.db
          .prepare(
            `INSERT OR REPLACE INTO task_revisions (task_id, task_revision, plan_revision, spec_json, created_at)
             VALUES (?, ?, ?, ?, ?)`,
          )
          .run(scopedTaskId, taskRev, revision, JSON.stringify({ ...t, taskId: scopedTaskId, rawTaskId: t.taskId }), now);

        this.db.prepare('DELETE FROM task_dependencies WHERE task_id = ?').run(scopedTaskId);
        for (const depId of t.dependencies ?? []) {
          this.db
            .prepare(
              `INSERT OR IGNORE INTO task_dependencies (task_id, depends_on_task_id, project_id)
               VALUES (?, ?, ?)`,
            )
            .run(scopedTaskId, scopeTaskId(depId), planRow.project_id);
        }

        this.db.prepare('DELETE FROM acceptance_criteria WHERE task_id = ?').run(scopedTaskId);
        t.acceptanceCriteria.forEach((desc, idx) => {
          this.db
            .prepare(
              `INSERT INTO acceptance_criteria (criterion_id, task_id, description, satisfied)
               VALUES (?, ?, ?, ?)`,
            )
            .run(`${scopedTaskId}:c${idx + 1}`, scopedTaskId, desc, nextStatus === 'TASK_VERIFIED' ? 1 : 0);
        });

        this.db.prepare('DELETE FROM verification_specs WHERE task_id = ?').run(scopedTaskId);
        t.verification.forEach((v, idx) => {
          const specId = v.verificationSpecId ? `${scopedTaskId}:${v.verificationSpecId}` : `${scopedTaskId}:v${idx + 1}`;
          this.db
            .prepare(
              `INSERT INTO verification_specs (verification_spec_id, task_id, command_id, target_file, required)
               VALUES (?, ?, ?, ?, ?)`,
            )
            .run(specId, scopedTaskId, v.commandId, v.targetFile ?? null, v.required ? 1 : 0);
        });
      }
    });

    if (this.memoryService) {
      this.memoryService.recordApprovedPlanMemory({
        projectId: planRow.project_id,
        planRevision: revision,
        proposal,
      });
    }

    return this.getPlanDetails(planId);
  }

  getPlanDetails(planId) {
    const plan = this.db.prepare('SELECT * FROM plans WHERE plan_id = ?').get(planId);
    if (!plan) return null;
    const revisions = this.db
      .prepare('SELECT * FROM plan_revisions WHERE plan_id = ? ORDER BY revision DESC')
      .all(planId)
      .map((r) => ({ ...r, spec: JSON.parse(r.spec_json) }));
    const phases = this.db
      .prepare('SELECT * FROM phases WHERE plan_id = ? AND plan_revision = ? ORDER BY ordinal ASC')
      .all(planId, plan.current_revision);
    const tasks = this.db
      .prepare('SELECT * FROM tasks WHERE plan_id = ? AND plan_revision = ? ORDER BY created_at ASC')
      .all(planId, plan.current_revision)
      .map((t) => ({
        ...t,
        allowedPaths: JSON.parse(t.allowed_paths_json),
        forbiddenPaths: JSON.parse(t.forbidden_paths_json),
        dependencies: this.db
          .prepare('SELECT depends_on_task_id FROM task_dependencies WHERE task_id = ?')
          .all(t.task_id)
          .map((d) => d.depends_on_task_id),
      }));
    return { plan, revisions, phases, tasks };
  }

  getActivePlanForProject(projectId) {
    const plan = this.db
      .prepare('SELECT * FROM plans WHERE project_id = ? ORDER BY updated_at DESC LIMIT 1')
      .get(projectId);
    return plan ? this.getPlanDetails(plan.plan_id) : null;
  }

  listPlanRevisions(projectId) {
    return this.db
      .prepare(
        `SELECT pr.*, p.title FROM plan_revisions pr
         JOIN plans p ON p.plan_id = pr.plan_id
         WHERE p.project_id = ? ORDER BY pr.revision DESC`,
      )
      .all(projectId)
      .map((r) => ({ ...r, spec: JSON.parse(r.spec_json) }));
  }

  getTaskDependencies(taskId) {
    return this.db
      .prepare('SELECT * FROM task_dependencies WHERE task_id = ?')
      .all(taskId);
  }

  approvePhaseGate({ projectId, phaseId, privilegedCaller = false, ownerConfirmed = false }) {
    if (!privilegedCaller || !ownerConfirmed) {
      throw new PermissionDeniedError(
        'Phase gate approval requires privileged IPC and explicit owner confirmation.',
        { provider: 'planning', code: 'owner_confirmation_required' },
      );
    }
    const active = this.getActivePlanForProject(projectId);
    if (!active?.plan) {
      const err = new Error('No active plan found for project.');
      err.status = 404;
      throw err;
    }
    const scopedId = phaseId.includes(':r')
      ? phaseId
      : `${active.plan.plan_id}:r${active.plan.current_revision}:${phaseId}`;
    const phase = this.db
      .prepare('SELECT * FROM phases WHERE phase_id = ? AND plan_id = ?')
      .get(scopedId, active.plan.plan_id);
    if (!phase) {
      const err = new Error(`Phase "${phaseId}" not found.`);
      err.status = 404;
      throw err;
    }
    const shortId = scopedId.split(':').pop();
    const phaseTasks = active.tasks.filter(
      (t) => t.phase_id === shortId || t.phase_id === scopedId,
    );
    if (phaseTasks.some((t) => t.status !== 'TASK_VERIFIED')) {
      throw new PermissionDeniedError(
        'Cannot approve phase gate while tasks in this phase remain unverified.',
        { provider: 'planning', code: 'phase_tasks_incomplete' },
      );
    }
    this.db
      .prepare("UPDATE phases SET status = 'APPROVED' WHERE phase_id = ?")
      .run(scopedId);
    return this.getPlanDetails(active.plan.plan_id);
  }
}
