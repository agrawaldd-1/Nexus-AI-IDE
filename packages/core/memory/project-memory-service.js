import crypto from 'node:crypto';
import { redactSensitiveText } from '../../shared/security/redaction.js';
import { buildDiscussionContext } from '../chat/context-builder.js';

/**
 * Authoritative SQLite-backed shared project memory service.
 * Tracks provenance, revision, and distinguishes owner-approved facts from model suggestions.
 */
export class ProjectMemoryService {
  /**
   * @param {import('../persistence/database.js').NexusDatabase} db
   */
  constructor(db) {
    this.db = db;
  }

  addEntry({
    projectId,
    category,
    title,
    content,
    provenance = 'owner',
    planRevision = 1,
    sourceRunId = null,
    approvedFact = false,
  }) {
    const now = new Date().toISOString();
    const id = crypto.randomUUID();
    const safeContent = redactSensitiveText(String(content || ''));
    this.db
      .prepare(
        `INSERT INTO project_memory_entries
         (memory_id, project_id, category, title, content, provenance, plan_revision, source_run_id, approved_fact, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        projectId,
        category,
        title,
        safeContent,
        provenance,
        planRevision,
        sourceRunId,
        approvedFact ? 1 : 0,
        now,
        now,
      );
    return id;
  }

  recordApprovedPlanMemory({ projectId, planRevision, proposal }) {
    this.addEntry({
      projectId,
      category: 'requirements',
      title: `Approved Requirements (Rev ${planRevision})`,
      content: [
        `Objective: ${proposal.objective}`,
        '',
        'Functional Requirements:',
        ...proposal.functionalRequirements.map((r) => `- ${r}`),
        '',
        'Security Requirements:',
        ...(proposal.securityRequirements || []).map((r) => `- ${r}`),
      ].join('\n'),
      provenance: 'owner_approved_plan',
      planRevision,
      approvedFact: true,
    });

    this.addEntry({
      projectId,
      category: 'architecture',
      title: `Approved Architecture (Rev ${planRevision})`,
      content: [
        `Stack: ${(proposal.technologyStack || []).join(', ')}`,
        '',
        proposal.architectureProposal,
      ].join('\n'),
      provenance: 'owner_approved_plan',
      planRevision,
      approvedFact: true,
    });
  }

  listMemory(projectId, { category, search } = {}) {
    let rows = this.db
      .prepare('SELECT * FROM project_memory_entries WHERE project_id = ? ORDER BY updated_at DESC')
      .all(projectId);
    if (category) {
      rows = rows.filter((r) => r.category === category);
    }
    if (search) {
      const q = search.toLowerCase();
      rows = rows.filter(
        (r) => r.title.toLowerCase().includes(q) || r.content.toLowerCase().includes(q),
      );
    }
    return rows.map((r) => ({ ...r, approvedFact: Boolean(r.approved_fact) }));
  }

  /**
   * Build a bounded, secret-filtered task context bundle from SQLite memory and workspace files.
   */
  buildTaskContextBundle({ projectId, taskId = null, workspaceRoot = null, selectedFiles = [] }) {
    const entries = this.listMemory(projectId).filter((e) => e.approvedFact).slice(0, 8);
    const task = taskId
      ? this.db.prepare('SELECT * FROM tasks WHERE task_id = ?').get(taskId)
      : null;

    let fileContext = { contextText: '', attachmentRefs: [], totalChars: 0 };
    if (workspaceRoot && selectedFiles.length > 0) {
      fileContext = buildDiscussionContext({
        workspaceRoot,
        selectedFiles,
        maxContextChars: 48_000,
      });
    }

    const memoryText = entries
      .map((e) => `### [${e.category.toUpperCase()}] ${e.title} (Rev ${e.plan_revision})\n${e.content}`)
      .join('\n\n');

    return {
      projectId,
      taskId,
      taskTitle: task?.title ?? null,
      includedMemoryCount: entries.length,
      includedFiles: fileContext.attachmentRefs.map((a) => a.path),
      contextText: redactSensitiveText(
        [memoryText, fileContext.contextText].filter(Boolean).join('\n\n'),
      ).slice(0, 64_000),
    };
  }
}
