import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { NexusDatabase } from '../../packages/core/persistence/database.js';
import { runMigrations } from '../../packages/core/persistence/migrations.js';
import { VerificationAdapterRegistry } from '../../packages/core/verification/adapter-registry.js';
import { ReviewEngine, normalizeReviewSeverity } from '../../packages/core/orchestrator/review-engine.js';
import { GeminiSupervisorAdapter } from '../../packages/providers/gemini/index.js';
import { SupervisorSwitchService } from '../../packages/core/orchestrator/supervisor-switch-service.js';
import { ProjectMemoryService } from '../../packages/core/memory/project-memory-service.js';

describe('Phase 9 — Independent Review, Verification Adapters, Gemini Discovery & Supervisor Switching', () => {
  let db;

  beforeEach(() => {
    db = new NexusDatabase(':memory:');
    runMigrations(db);
  });

  afterEach(() => {
    db.close();
  });

  it('lists Node adapter as available, Python/Java as unavailable, and detects acceptance-test weakening', () => {
    const reg = new VerificationAdapterRegistry({
      discoverNode: () => ({ executablePath: process.execPath, version: 'v26.15.1' }),
    });
    const adapters = reg.listAdapters();
    expect(adapters.find((a) => a.id === 'node')?.available).toBe(true);
    expect(adapters.find((a) => a.id === 'python')?.available).toBe(false);
    expect(adapters.find((a) => a.id === 'java')?.available).toBe(false);

    const skippedDiff = `
+++ b/calc.test.js
+test.skip('should subtract', () => {
+  assert.equal(subtract(5, 3), 2);
+});`;
    const weak1 = reg.detectAcceptanceTestWeakening({ gitDiff: skippedDiff });
    expect(weak1.weakened).toBe(true);
    expect(weak1.reasons[0]).toMatch(/Skipped or disabled test/);

    const deletedAssertDiff = `
+++ b/calc.test.js
-  assert.equal(subtract(5, 3), 2);
+  console.log('ignored');`;
    const weak2 = reg.detectAcceptanceTestWeakening({ gitDiff: deletedAssertDiff });
    expect(weak2.weakened).toBe(true);
  });

  it('builds EvidenceManifest with pre-existing vs agent attribution and enforces deterministic completion gates', () => {
    const reg = new VerificationAdapterRegistry({
      discoverNode: () => ({ executablePath: process.execPath, version: 'v26.15.1' }),
    });
    const engine = new ReviewEngine({ db, adapterRegistry: reg });

    const manifest = engine.buildEvidenceManifest({
      runId: 'run-1',
      taskId: 'task-1',
      workspaceRoot: '/tmp/ws',
      evidence: {
        snapshotDigest: 'abc123',
        actualChangedFiles: ['README.md', 'calc.js', 'calc.test.js'],
        outOfScopeChangedFiles: [],
        gitDiff: '+++ b/calc.js\n+export const add = (a, b) => a + b;\n',
        fileHashes: { 'calc.js': 'hash1' },
      },
      preExistingDirtyFiles: ['README.md'],
      verificationResults: [{ verificationSpecId: 'spec-1', commandId: 'node-test', required: true, passed: false }],
    });

    expect(manifest.preExistingDirtyFiles).toEqual(['README.md']);
    expect(manifest.agentChangedFiles).toEqual(['calc.js', 'calc.test.js']);

    // Supervisor claiming PASS cannot override failed verification
    const gateBlocked = engine.evaluateCompletionGates({
      manifest,
      verificationResults: [{ verificationSpecId: 'spec-1', required: true, passed: false }],
      reviewResult: { verdict: 'PASS', summary: 'Looks good', findings: [] },
    });
    expect(gateBlocked.passed).toBe(false);
    expect(gateBlocked.effectiveVerdict).toBe('CHANGES_REQUIRED');

    // Open CRITICAL finding blocks PASS even if tests pass
    expect(normalizeReviewSeverity('critical')).toBe('CRITICAL');
    const gateCritical = engine.evaluateCompletionGates({
      manifest,
      verificationResults: [{ verificationSpecId: 'spec-1', required: true, passed: true }],
      reviewResult: {
        verdict: 'PASS',
        summary: 'Has critical bug',
        findings: [
          {
            severity: 'CRITICAL',
            criterion: 'Security',
            path: 'calc.js',
            evidence: 'eval used',
            suggestedFix: 'Remove eval',
          },
        ],
      },
    });
    expect(gateCritical.passed).toBe(false);
    const revId = engine.recordReview({
      runId: 'run-1',
      taskId: 'task-1',
      reviewerProvider: 'chatgpt',
      reviewResult: { summary: 'Has critical bug' },
      gateResult: gateCritical,
    });
    expect(revId).toBeTruthy();
    expect(db.prepare('SELECT COUNT(*) AS c FROM review_findings').get().c).toBe(1);
  });

  it('reports GeminiSupervisorAdapter as unavailable when official CLI is absent', async () => {
    const gemini = new GeminiSupervisorAdapter({
      execFile: async () => {
        throw new Error('INFO: Could not find files');
      },
    });
    const status = await gemini.getConnectionStatus();
    expect(status).toBe('unavailable');
    await expect(gemini.startSession()).rejects.toThrow(/unavailable/);
  });

  it('enforces safe-boundary Supervisor switching and preserves project memory', async () => {
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO projects (project_id, name, workspace_path, created_at, updated_at)
       VALUES ('proj-sw', 'Switch Project', 'C:/ws/sw', ?, ?)`,
    ).run(now, now);

    const memoryService = new ProjectMemoryService(db);
    let activeQueueItem = { task_id: 't-1', state: 'RUNNING' };
    const switchSvc = new SupervisorSwitchService({
      db,
      providerManager: {
        getAdapter(id) {
          if (id === 'chatgpt') return { getConnectionStatus: async () => 'connected' };
          if (id === 'gemini') return { getConnectionStatus: async () => 'unavailable' };
          return null;
        },
      },
      taskQueue: { getQueueStatus: () => ({ activeItem: activeQueueItem }) },
      desktopTaskService: { listRuns: () => [] },
      memoryService,
    });

    // Blocked while task is RUNNING
    await expect(switchSvc.switchSupervisor('proj-sw', 'chatgpt')).rejects.toThrow(/Cannot switch Supervisor/);

    // Clear active task -> unavailable Gemini still rejected
    activeQueueItem = null;
    await expect(switchSvc.switchSupervisor('proj-sw', 'gemini')).rejects.toThrow(/unavailable/);

    // Valid safe-boundary switch to connected ChatGPT succeeds and records decision memory
    const res = await switchSvc.switchSupervisor('proj-sw', 'chatgpt');
    expect(res.activeSupervisor).toBe('chatgpt');
    expect(switchSvc.getActiveSupervisor('proj-sw')).toBe('chatgpt');
    expect(memoryService.listMemory('proj-sw')).toHaveLength(1);
  });
});
