import { ProviderError } from '../../shared/errors.js';

/**
 * Validate a task dependency graph (DAG):
 * - Rejects duplicate task IDs
 * - Rejects missing dependency references
 * - Rejects cross-project dependencies
 * - Rejects invalid backward phase ordering (dependent in earlier phase than prerequisite)
 * - Rejects cycles via 3-color DFS
 * Returns topological order of task IDs.
 */
export function validateTaskDependencyGraph({ projectId, phases = [], tasks = [] }) {
  const phaseOrder = new Map();
  phases.forEach((p, idx) => {
    phaseOrder.set(p.phaseId, p.ordinal ?? idx + 1);
  });

  const taskMap = new Map();
  for (const t of tasks) {
    if (taskMap.has(t.taskId)) {
      throw new ProviderError(`Duplicate taskId "${t.taskId}" in plan.`, {
        provider: 'planning',
        code: 'duplicate_task_id',
      });
    }
    if (t.projectId && projectId && t.projectId !== projectId) {
      throw new ProviderError(
        `Cross-project task "${t.taskId}" (${t.projectId} !== ${projectId}) rejected.`,
        { provider: 'planning', code: 'cross_project_dependency' },
      );
    }
    taskMap.set(t.taskId, t);
  }

  for (const t of tasks) {
    const tPhaseOrd = phaseOrder.get(t.phaseId) ?? 1;
    for (const depId of t.dependencies ?? []) {
      const dep = taskMap.get(depId);
      if (!dep) {
        throw new ProviderError(
          `Task "${t.taskId}" depends on missing task "${depId}".`,
          { provider: 'planning', code: 'missing_dependency' },
        );
      }
      if (dep.projectId && projectId && dep.projectId !== projectId) {
        throw new ProviderError(
          `Cross-project dependency "${depId}" rejected.`,
          { provider: 'planning', code: 'cross_project_dependency' },
        );
      }
      const depPhaseOrd = phaseOrder.get(dep.phaseId) ?? 1;
      if (depPhaseOrd > tPhaseOrd) {
        throw new ProviderError(
          `Invalid phase ordering: "${t.taskId}" (phase ${tPhaseOrd}) cannot depend on later-phase task "${depId}" (phase ${depPhaseOrd}).`,
          { provider: 'planning', code: 'invalid_phase_ordering' },
        );
      }
    }
  }

  // 3-color DFS: 0 = unvisited, 1 = visiting, 2 = visited
  const color = new Map();
  const order = [];

  function visit(taskId) {
    const c = color.get(taskId) ?? 0;
    if (c === 1) {
      throw new ProviderError(`Dependency cycle detected involving task "${taskId}".`, {
        provider: 'planning',
        code: 'dependency_cycle',
      });
    }
    if (c === 2) return;
    color.set(taskId, 1);
    const task = taskMap.get(taskId);
    for (const depId of task?.dependencies ?? []) {
      visit(depId);
    }
    color.set(taskId, 2);
    order.push(taskId);
  }

  for (const t of tasks) {
    if ((color.get(t.taskId) ?? 0) === 0) {
      visit(t.taskId);
    }
  }

  return { valid: true, topologicalOrder: order };
}

/**
 * Return tasks whose status is executable ('PROPOSED' | 'READY' | 'TASK_QUEUED')
 * and all of whose prerequisite dependencies are 'TASK_VERIFIED'.
 */
export function getEligibleTasks(tasks, dependencyRows = []) {
  const byId = new Map(tasks.map((t) => [t.task_id ?? t.taskId, t]));
  const depsByTask = new Map();
  for (const row of dependencyRows) {
    const tid = row.task_id ?? row.taskId;
    const depId = row.depends_on_task_id ?? row.dependsOnTaskId;
    if (!depsByTask.has(tid)) depsByTask.set(tid, []);
    depsByTask.get(tid).push(depId);
  }

  return tasks.filter((t) => {
    const id = t.task_id ?? t.taskId;
    const status = t.status;
    if (status !== 'PROPOSED' && status !== 'READY') return false;
    const deps = depsByTask.get(id) ?? t.dependencies ?? [];
    return deps.every((depId) => byId.get(depId)?.status === 'TASK_VERIFIED');
  });
}
