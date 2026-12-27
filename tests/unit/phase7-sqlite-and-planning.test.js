import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { NexusDatabase } from '../../packages/core/persistence/database.js';
import { runMigrations } from '../../packages/core/persistence/migrations.js';
import { migrateLegacyJsonToSqlite } from '../../packages/core/persistence/legacy-migrator.js';
import { SqliteConversationStore } from '../../packages/core/persistence/sqlite-conversation-store.js';
import { validateTaskDependencyGraph } from '../../packages/core/planning/dependency-graph.js';
import { PlanService } from '../../packages/core/planning/plan-service.js';
import { ProjectMemoryService } from '../../packages/core/memory/project-memory-service.js';
import { MemoryExportService } from '../../packages/core/memory/memory-export-service.js';

function sampleProposal(overrides = {}) {
  return {
    projectName: 'CalcApp',
    objective: 'Build a two-phase calculator module with validation and unit tests.',
    intendedUsers: ['Developers'],
    functionalRequirements: ['Add and subtract numbers', 'Validate inputs'],
    nonFunctionalRequirements: ['Local-first execution'],
    architectureProposal: 'Modular ESM JavaScript under src/ with node:test suite.',
    technologyStack: ['JavaScript', 'Node.js'],
    securityRequirements: ['Reject non-numeric input safely'],
    databaseDesign: 'None',
    apiDesign: 'Pure functions',
    phases: [
      { phaseId: 'p1', ordinal: 1, title: 'Core Math', objective: 'Implement math ops' },
      { phaseId: 'p2', ordinal: 2, title: 'Validation', objective: 'Add input validation' },
    ],
    tasks: [
      {
        taskId: 't-math',
        phaseId: 'p1',
        title: 'Implement add and subtract',
        objective: 'Create src/math.js with add and subtract',
        allowedPaths: ['src/', 'test/'],
        dependencies: [],
        acceptanceCriteria: ['add and subtract pass unit tests'],
        verification: [{ type: 'test', commandId: 'node-test', required: true }],
      },
      {
        taskId: 't-validate',
        phaseId: 'p2',
        title: 'Add input validation',
        objective: 'Validate numeric inputs in src/math.js',
        allowedPaths: ['src/', 'test/'],
        dependencies: ['t-math'],
        acceptanceCriteria: ['Non-numbers throw TypeError'],
        verification: [{ type: 'test', commandId: 'node-test', required: true }],
      },
    ],
    assumptions: [],
    openQuestions: [],
    ...overrides,
  };
}

describe('Phase 7: SQLite Persistence, Legacy Migration, Plan DAG & Shared Memory', () => {
  it('initializes SQLite with migrations, supports transaction rollback and backup', async () => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'nexus-p7-db-'));
    try {
      const dbPath = path.join(tempDir, 'nexus.sqlite');
      const db = new NexusDatabase(dbPath);
      runMigrations(db);

      const migs = db.prepare('SELECT version, name FROM schema_migrations ORDER BY version').all();
      expect(migs.length).toBeGreaterThanOrEqual(2);
      expect(migs[0].version).toBe(1);
      expect(migs[1].version).toBe(2);

      // Transaction rollback check
      expect(() =>
        db.transaction(() => {
          db.prepare(
            "INSERT INTO projects (project_id, name, workspace_path, created_at, updated_at) VALUES ('p1', 'Test', 'C:\\\\t', '2026-01-01', '2026-01-01')",
          ).run();
          throw new Error('simulated failure');
        }),
      ).toThrow(/simulated failure/);
      expect(db.prepare('SELECT * FROM projects').all()).toHaveLength(0);

      // Online backup
      const backupFile = db.backupTo(path.join(tempDir, 'backup.sqlite'));
      const stat = await fs.stat(backupFile);
      expect(stat.size).toBeGreaterThan(0);

      db.close();
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {});
    }
  });

  it('migrates legacy JSON idempotently, creates backup, and reconciles interrupted records', async () => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'nexus-p7-mig-'));
    try {
      const appStateFile = path.join(tempDir, 'state.json');
      const conversationsFile = path.join(tempDir, 'conversations.json');
      const locksFile = path.join(tempDir, 'workspace-locks.json');

      await fs.writeFile(
        appStateFile,
        JSON.stringify({
          schemaVersion: 1,
          recentWorkspaces: [{ id: 'ws-1', name: 'Demo', path: tempDir, lastOpenedAt: '2026-01-01T00:00:00Z' }],
          settings: { theme: 'dark', fontSize: 14 },
        }),
      );
      await fs.writeFile(
        conversationsFile,
        JSON.stringify({
          schemaVersion: 1,
          conversations: [
            {
              id: 'c-1',
              workspaceId: 'ws-1',
              title: 'Arch Chat',
              providerId: 'chatgpt',
              status: 'streaming',
              createdAt: '2026-01-01T00:00:00Z',
              updatedAt: '2026-01-01T00:00:00Z',
              messages: [
                {
                  id: 'm-1',
                  conversationId: 'c-1',
                  role: 'assistant',
                  content: 'Partial',
                  status: 'streaming',
                  timestamp: '2026-01-01T00:00:00Z',
                },
              ],
            },
          ],
        }),
      );
      await fs.writeFile(
        locksFile,
        JSON.stringify({
          schemaVersion: 1,
          locks: [
            {
              workspaceId: 'ws-1',
              workspacePath: tempDir,
              runId: 'r-1',
              taskId: 't-1',
              ownerToken: 'tok-1',
              status: 'ACTIVE',
              acquiredAt: '2026-01-01T00:00:00Z',
            },
          ],
        }),
      );

      const db = new NexusDatabase(':memory:');
      runMigrations(db);
      const res1 = migrateLegacyJsonToSqlite(db, {
        appStateFile,
        conversationsFile,
        locksFile,
        desktopRunsFile: path.join(tempDir, 'missing-runs.json'),
        backupRoot: path.join(tempDir, 'backups'),
      });
      expect(res1.migrated).toBe(true);
      expect(res1.counts.conversations).toBe(1);

      // Interrupted streaming message & ACTIVE lock reconciled
      const convStore = new SqliteConversationStore(db);
      const conv = convStore.getConversation('c-1');
      expect(conv.status).toBe('idle');
      expect(conv.messages[0].status).toBe('interrupted');

      const lock = db.prepare('SELECT * FROM workspace_locks WHERE workspace_id = ?').get('ws-1');
      expect(lock.status).toBe('BLOCKED_UNVERIFIED');

      // Repeated migration is idempotent
      const res2 = migrateLegacyJsonToSqlite(db, { appStateFile, conversationsFile, locksFile });
      expect(res2.migrated).toBe(false);
      expect(res2.reason).toBe('already_migrated');
      db.close();
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {});
    }
  });

  it('validates task DAGs (cycles, missing deps, phase ordering) and preserves immutable plan revisions', async () => {
    // Cycle detection
    expect(() =>
      validateTaskDependencyGraph({
        projectId: 'p1',
        phases: [{ phaseId: 'ph1', ordinal: 1 }],
        tasks: [
          { taskId: 'a', phaseId: 'ph1', dependencies: ['b'] },
          { taskId: 'b', phaseId: 'ph1', dependencies: ['a'] },
        ],
      }),
    ).toThrow(/cycle/i);

    // Missing dependency
    expect(() =>
      validateTaskDependencyGraph({
        projectId: 'p1',
        phases: [{ phaseId: 'ph1', ordinal: 1 }],
        tasks: [{ taskId: 'a', phaseId: 'ph1', dependencies: ['missing'] }],
      }),
    ).toThrow(/missing task/i);

    // Backward phase ordering
    expect(() =>
      validateTaskDependencyGraph({
        projectId: 'p1',
        phases: [
          { phaseId: 'ph1', ordinal: 1 },
          { phaseId: 'ph2', ordinal: 2 },
        ],
        tasks: [
          { taskId: 'a', phaseId: 'ph1', dependencies: ['b'] },
          { taskId: 'b', phaseId: 'ph2', dependencies: [] },
        ],
      }),
    ).toThrow(/invalid phase ordering/i);

    // Immutable revisions & .nexus/ export with secret redaction
    const ws = await fs.mkdtemp(path.join(os.tmpdir(), 'nexus-p7-plan-'));
    try {
      const db = new NexusDatabase(':memory:');
      runMigrations(db);
      const memoryService = new ProjectMemoryService(db);
      const planService = new PlanService({ db, memoryService });
      const exportService = new MemoryExportService({ db, memoryService, planService });

      const draft1 = planService.saveDraftPlan({
        projectId: 'ws-calc',
        projectName: 'CalcApp',
        workspacePath: ws,
        proposal: sampleProposal(),
      });
      expect(draft1.revision).toBe(1);

      // Must require owner confirmation
      expect(() =>
        planService.approvePlanRevision({ planId: draft1.planId, revision: 1 }),
      ).toThrow(/owner confirmation/i);

      const active1 = planService.approvePlanRevision({
        planId: draft1.planId,
        revision: 1,
        privilegedCaller: true,
        ownerConfirmed: true,
      });
      expect(active1.plan.current_revision).toBe(1);
      expect(active1.tasks).toHaveLength(2);

      // Proposing an update creates revision 2 without mutating approved revision 1
      const draft2 = planService.saveDraftPlan({
        projectId: 'ws-calc',
        projectName: 'CalcApp',
        workspacePath: ws,
        proposal: sampleProposal({ objective: 'Updated objective v2' }),
      });
      expect(draft2.revision).toBe(2);
      const rev1Check = planService.listPlanRevisions('ws-calc').find((r) => r.revision === 1);
      expect(rev1Check.status).toBe('APPROVED');
      expect(rev1Check.spec.objective).toContain('two-phase calculator');

      // .nexus/ export works with owner confirmation & redacts secrets
      memoryService.addEntry({
        projectId: 'ws-calc',
        category: 'decisions',
        title: 'Secret Test',
        content: 'Do not leak sk-abcdefghijklmnopqrstuvwxyz123456',
        approvedFact: true,
      });
      const exp = exportService.exportProjectMemory({
        projectId: 'ws-calc',
        workspaceRoot: ws,
        privilegedCaller: true,
        ownerConfirmed: true,
      });
      expect(exp.files).toContain('.nexus/REQUIREMENTS.md');
      const decText = await fs.readFile(path.join(ws, '.nexus', 'DECISIONS.md'), 'utf8');
      expect(decText).not.toContain('sk-abcdefghijklmnopqrstuvwxyz123456');

      db.close();
    } finally {
      await fs.rm(ws, { recursive: true, force: true });
    }
  });
});
