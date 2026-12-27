import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { redactSensitiveText } from '../../shared/security/redaction.js';
import { canonicalizeWorkspaceRoot } from '../../shared/security/workspace-guard.js';

/**
 * Exports owner-approved human-readable project memory under `<workspaceRoot>/.nexus/`
 * from authoritative SQLite records using atomic temp-file writes.
 * Never exports credentials, tokens, or raw private logs.
 */
export class MemoryExportService {
  /**
   * @param {object} opts
   * @param {import('../persistence/database.js').NexusDatabase} opts.db
   * @param {import('../memory/project-memory-service.js').ProjectMemoryService} opts.memoryService
   * @param {import('../planning/plan-service.js').PlanService} opts.planService
   */
  constructor({ db, memoryService, planService }) {
    this.db = db;
    this.memoryService = memoryService;
    this.planService = planService;
  }

  _atomicWrite(filePath, content) {
    const safeContent = redactSensitiveText(String(content));
    const tmp = `${filePath}.${crypto.randomUUID()}.tmp`;
    fs.writeFileSync(tmp, safeContent, 'utf8');
    fs.renameSync(tmp, filePath);
  }

  exportProjectMemory({ projectId, workspaceRoot, privilegedCaller = false, ownerConfirmed = false }) {
    if (!privilegedCaller || !ownerConfirmed) {
      throw new Error('Owner confirmation is required before exporting .nexus/ memory files.');
    }

    const safeRoot = canonicalizeWorkspaceRoot(workspaceRoot);
    const nexusDir = path.join(safeRoot, '.nexus');
    fs.mkdirSync(nexusDir, { recursive: true });

    const project = this.planService.getProject(projectId);
    const planDetails = this.planService.getActivePlanForProject(projectId);
    const memories = this.memoryService.listMemory(projectId);
    const runs = this.db
      .prepare('SELECT * FROM runs WHERE project_id = ? ORDER BY started_at DESC LIMIT 20')
      .all(projectId);

    const reqEntries = memories.filter((m) => m.category === 'requirements' && m.approvedFact);
    const archEntries = memories.filter((m) => m.category === 'architecture' && m.approvedFact);
    const decEntries = memories.filter((m) => m.category === 'decisions');

    const files = {
      'REQUIREMENTS.md': [
        `# Requirements — ${project?.name ?? projectId}`,
        `Plan Revision: ${planDetails?.plan?.current_revision ?? 0}`,
        '',
        ...(reqEntries.length
          ? reqEntries.map((e) => `## ${e.title}\n${e.content}`)
          : ['_No approved requirements recorded yet._']),
      ].join('\n\n'),

      'ARCHITECTURE.md': [
        `# Architecture — ${project?.name ?? projectId}`,
        `Plan Revision: ${planDetails?.plan?.current_revision ?? 0}`,
        '',
        ...(archEntries.length
          ? archEntries.map((e) => `## ${e.title}\n${e.content}`)
          : ['_No approved architecture recorded yet._']),
      ].join('\n\n'),

      'PROJECT_PLAN.md': [
        `# Project Plan — ${planDetails?.plan?.title ?? projectId}`,
        `Status: ${planDetails?.plan?.status ?? 'NONE'} | Revision: ${planDetails?.plan?.current_revision ?? 0}`,
        '',
        ...(planDetails?.tasks ?? []).map(
          (t) => `- [${t.status === 'TASK_VERIFIED' ? 'x' : ' '}] **${t.task_id}** (${t.status}): ${t.title}`,
        ),
      ].join('\n'),

      'PROJECT_STATUS.json': JSON.stringify(
        {
          projectId,
          name: project?.name ?? null,
          planId: planDetails?.plan?.plan_id ?? null,
          planRevision: planDetails?.plan?.current_revision ?? 0,
          totalTasks: planDetails?.tasks?.length ?? 0,
          verifiedTasks: (planDetails?.tasks ?? []).filter((t) => t.status === 'TASK_VERIFIED').length,
          exportedAt: new Date().toISOString(),
        },
        null,
        2,
      ),

      'CURRENT_TASK.json': JSON.stringify(
        planDetails?.tasks?.find((t) => t.status !== 'TASK_VERIFIED') ?? null,
        null,
        2,
      ),

      'DECISIONS.md': [
        `# Decisions — ${project?.name ?? projectId}`,
        ...(decEntries.length
          ? decEntries.map((e) => `## ${e.title}\n${e.content}`)
          : ['_No additional decisions recorded._']),
      ].join('\n\n'),

      'REVIEW_REPORT.md': [
        `# Review Report — ${project?.name ?? projectId}`,
        ...runs.slice(0, 10).map((r) => `- Run \`${r.run_id}\` (Task \`${r.task_id}\`): **${r.status}**`),
      ].join('\n'),

      'TEST_REPORT.md': [
        `# Verification Report — ${project?.name ?? projectId}`,
        ...runs.slice(0, 10).map((r) => `- Run \`${r.run_id}\`: digest \`${r.verified_evidence_digest ?? 'none'}\``),
      ].join('\n'),

      'AGENT_RULES.md': [
        '# Nexus Agent Rules',
        '- Supervisor is read-only regarding application source files.',
        '- Antigravity is the fixed Developer Agent.',
        '- All workspace mutations and verification commands require explicit authorization.',
      ].join('\n'),
    };

    const written = [];
    for (const [name, content] of Object.entries(files)) {
      const target = path.join(nexusDir, name);
      this._atomicWrite(target, content);
      written.push(`.nexus/${name}`);
    }

    return { exportedDir: nexusDir, files: written };
  }
}
