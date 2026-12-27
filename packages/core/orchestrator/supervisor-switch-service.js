import { PermissionDeniedError, UnsupportedCapabilityError } from '../../shared/errors.js';

/**
 * Phase 9 Safe-Boundary Supervisor Switching Service.
 * Allows switching between validated Supervisors (ChatGPT, Gemini, Claude) ONLY at safe boundaries
 * while preserving approved requirements, plan, memory, and starting a fresh provider session.
 */
export class SupervisorSwitchService {
  /**
   * @param {object} opts
   * @param {import('../persistence/database.js').NexusDatabase} opts.db
   * @param {import('../../providers/manager.js').ProviderManager} opts.providerManager
   * @param {import('./task-queue.js').TaskQueue} opts.taskQueue
   * @param {import('./desktop-task-service.js').DesktopTaskService} opts.desktopTaskService
   * @param {import('../memory/project-memory-service.js').ProjectMemoryService} [opts.memoryService]
   */
  constructor({ db, providerManager, taskQueue, desktopTaskService, memoryService = null }) {
    this.db = db;
    this.providerManager = providerManager;
    this.taskQueue = taskQueue;
    this.desktopTaskService = desktopTaskService;
    this.memoryService = memoryService;
  }

  getActiveSupervisor(projectId) {
    const row = this.db
      .prepare("SELECT value_json FROM project_settings WHERE project_id = ? AND key = 'active_supervisor'")
      .get(projectId);
    if (!row) return 'chatgpt';
    try {
      return JSON.parse(row.value_json);
    } catch {
      return 'chatgpt';
    }
  }

  async switchSupervisor(projectId, targetSupervisor, { secondaryReviewer = null } = {}) {
    // 1. Enforce safe boundary: no active run or claimed/running queue item
    const queue = this.taskQueue.getQueueStatus(projectId);
    if (queue.activeItem) {
      throw new PermissionDeniedError(
        `Cannot switch Supervisor while task "${queue.activeItem.task_id}" is ${queue.activeItem.state}. Wait for safe boundary or cancel first.`,
        { provider: 'orchestrator', code: 'switch_blocked_active_task' },
      );
    }

    const activeRuns = this.desktopTaskService
      .listRuns()
      .filter(
        (r) =>
          r.workspaceId === projectId &&
          ['IMPLEMENTING', 'VERIFYING', 'REVIEWING', 'CANCELING'].includes(r.status),
      );
    if (activeRuns.length > 0) {
      throw new PermissionDeniedError(
        `Cannot switch Supervisor while run "${activeRuns[0].runId}" is ${activeRuns[0].status}.`,
        { provider: 'orchestrator', code: 'switch_blocked_active_run' },
      );
    }

    // 2. Verify target Supervisor is genuinely connected/available
    const adapter = this.providerManager.getAdapter(targetSupervisor);
    if (!adapter) {
      throw new UnsupportedCapabilityError(
        `Supervisor "${targetSupervisor}" is not available.`,
        { provider: targetSupervisor, code: 'provider_unavailable' },
      );
    }
    const status = await adapter.getConnectionStatus();
    if (status !== 'connected') {
      throw new UnsupportedCapabilityError(
        `Supervisor "${targetSupervisor}" is ${status} and cannot be activated.`,
        { provider: targetSupervisor, code: 'provider_not_connected' },
      );
    }

    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO project_settings (project_id, key, value_json, updated_at)
         VALUES (?, 'active_supervisor', ?, ?)
         ON CONFLICT(project_id, key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      )
      .run(projectId, JSON.stringify(targetSupervisor), now);

    if (secondaryReviewer !== undefined) {
      this.db
        .prepare(
          `INSERT INTO project_settings (project_id, key, value_json, updated_at)
           VALUES (?, 'secondary_reviewer', ?, ?)
           ON CONFLICT(project_id, key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
        )
        .run(projectId, JSON.stringify(secondaryReviewer), now);
    }

    if (this.memoryService) {
      this.memoryService.addEntry({
        projectId,
        category: 'decision',
        title: `Supervisor switched to ${targetSupervisor}`,
        content: `Active Supervisor switched at safe boundary to ${targetSupervisor}. Approved plan and project memory preserved.`,
        provenance: 'owner',
        approvedFact: true,
      });
    }

    return {
      projectId,
      activeSupervisor: targetSupervisor,
      secondaryReviewer,
      switchedAt: now,
    };
  }
}
