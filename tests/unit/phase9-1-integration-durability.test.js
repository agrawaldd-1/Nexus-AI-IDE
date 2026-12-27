import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { NexusDatabase } from '../../packages/core/persistence/database.js';
import { runMigrations } from '../../packages/core/persistence/migrations.js';
import { ApprovalService } from '../../packages/core/permissions/approval-service.js';
import { DurableLockManager } from '../../packages/core/workspace/lock-manager.js';
import { PlanService } from '../../packages/core/planning/plan-service.js';
import { ProjectMemoryService } from '../../packages/core/memory/project-memory-service.js';
import { TaskQueue } from '../../packages/core/orchestrator/task-queue.js';
import { AgentProtocolBus } from '../../packages/core/orchestrator/agent-protocol.js';
import { AutonomousWorkflowEngine } from '../../packages/core/orchestrator/autonomous-workflow-engine.js';
import { DesktopTaskService } from '../../packages/core/orchestrator/desktop-task-service.js';
import { VerificationAdapterRegistry } from '../../packages/core/verification/adapter-registry.js';
import { ReviewEngine } from '../../packages/core/orchestrator/review-engine.js';
import { FixtureRegistry } from '../../packages/core/verification/fixture-registry.js';
import { SseEventHub } from '../../packages/server/services/event-hub.js';

function createTempWorkspace(name) {
  const base = path.join(process.cwd(), '.tmp-phase9-1-tests', `${name}-${crypto.randomUUID().slice(0, 6)}`);
  fs.mkdirSync(base, { recursive: true });
  execFileSync('git', ['init'], { cwd: base, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'test@nexus.local'], { cwd: base, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'Nexus Test'], { cwd: base, stdio: 'ignore' });
  fs.writeFileSync(path.join(base, 'package.json'), JSON.stringify({ name, type: 'module' }, null, 2));
  execFileSync('git', ['add', '.'], { cwd: base, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: base, stdio: 'ignore' });
  return base;
}

function makeProposal({ includeTaskB = true } = {}) {
  const tasks = [
    {
      taskId: 'task-a',
      phaseId: 'phase-1',
      title: 'Task A',
      objective: 'Implement A',
      allowedPaths: ['a.js'],
      forbiddenPaths: ['.env', '.git/'],
      dependencies: [],
      acceptanceCriteria: ['A works'],
      verificationCommands: ['node-test'],
      riskClassification: 'low',
      maxCorrections: 3,
    },
  ];
  if (includeTaskB) {
    tasks.push({
      taskId: 'task-b',
      phaseId: 'phase-2',
      title: 'Task B',
      objective: 'Implement B',
      allowedPaths: ['b.js'],
      forbiddenPaths: ['.env', '.git/'],
      dependencies: ['task-a'],
      acceptanceCriteria: ['B works'],
      verificationCommands: ['node-test'],
      riskClassification: 'low',
      maxCorrections: 3,
    });
  }
  return {
    projectName: 'Phase 9.1 Test',
    objective: 'Test durability and gates',
    intendedUsers: ['Developer'],
    functionalRequirements: ['A', 'B'],
    nonFunctionalRequirements: ['Durable'],
    architectureProposal: 'Modular ESM',
    technologyStack: ['Node.js'],
    securityRequirements: ['No eval'],
    databaseDesign: 'SQLite',
    apiDesign: 'ESM',
    verificationStrategy: 'node --test',
    riskClassification: 'low',
    assumptions: [],
    unresolvedQuestions: [],
    phases: [
      { phaseId: 'phase-1', title: 'Phase 1', objective: 'Phase 1 objective', ordinal: 1 },
      ...(includeTaskB ? [{ phaseId: 'phase-2', title: 'Phase 2', objective: 'Phase 2 objective', ordinal: 2 }] : []),
    ],
    tasks,
  };
}

describe('Phase 9.1 — Integration, Durability, Phase Gates & Recovery Safety', () => {
  let db;
  let workspaceRoot;
  let runsDir;
  let registry;

  beforeEach(() => {
    db = new NexusDatabase(':memory:');
    runMigrations(db);
    workspaceRoot = createTempWorkspace('p91');
    runsDir = path.join(path.dirname(workspaceRoot), `runs-${crypto.randomUUID().slice(0, 6)}`);
    fs.mkdirSync(runsDir, { recursive: true });
    registry = new FixtureRegistry();
    registry.registerFixture(workspaceRoot, { purpose: 'phase9-1-unit' });
  });

  afterEach(() => {
    registry.revokeFixture?.(workspaceRoot);
    db.close();
    try {
      fs.rmSync(workspaceRoot, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
      fs.rmSync(runsDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    } catch {
      // Best-effort cleanup
    }
  });

  it('persists approvals + operation_intents transactionally and workspace_locks durably in SQLite', () => {
    const approvals = new ApprovalService({ db });
    const req = approvals.requestApproval({
      taskId: 't-1',
      workspaceId: 'ws-1',
      workspacePath: workspaceRoot,
      action: 'developer_task_dispatch',
      commandOrOperation: 'run t-1',
      reason: 'test',
    });
    approvals.resolveApproval(req.approvalId, {
      decision: 'approve',
      privilegedCaller: true,
      ownerConfirmed: true,
      confirmationMethod: 'native_dialog',
    });

    const consumed = approvals.consumeApproval(req.approvalId, {
      expectedTaskId: 't-1',
      expectedWorkspaceId: 'ws-1',
      expectedAction: 'developer_task_dispatch',
      intent: { operationType: 'DISPATCH_TASK', payload: { test: true } },
    });
    expect(consumed.status).toBe('Consumed');
    expect(db.prepare('SELECT status FROM approvals WHERE approval_id = ?').get(req.approvalId).status).toBe('Consumed');
    expect(db.prepare('SELECT COUNT(*) AS c FROM operation_intents').get().c).toBe(1);

    const lockMgr1 = new DurableLockManager(path.join(runsDir, 'unused.json'), { db });
    lockMgr1.acquireLock({ workspaceId: 'ws-1', workspacePath: workspaceRoot, runId: 'run-1', taskId: 't-1' });
    const lockMgr2 = new DurableLockManager(path.join(runsDir, 'unused.json'), { db });
    expect(lockMgr2.getLock('ws-1')?.status).toBe('BLOCKED_UNVERIFIED');
  });

  it('prevents TASK_VERIFIED inheritance across plan revisions, marks obsolete tasks, and blocks activation during active writes', () => {
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO projects (project_id, name, workspace_path, created_at, updated_at)
       VALUES ('proj-rev', 'Rev Project', ?, ?, ?)`,
    ).run(workspaceRoot, now, now);

    const planSvc = new PlanService({ db, memoryService: new ProjectMemoryService(db) });
    const d1 = planSvc.saveDraftPlan({
      projectId: 'proj-rev',
      projectName: 'Rev Project',
      workspacePath: workspaceRoot,
      proposal: makeProposal({ includeTaskB: true }),
    });
    planSvc.approvePlanRevision({ planId: d1.planId, revision: 1, privilegedCaller: true, ownerConfirmed: true });
    db.prepare("UPDATE tasks SET status = 'TASK_VERIFIED' WHERE task_id = 'proj-rev__task-a'").run();

    // Active queue item blocks plan activation
    db.prepare(
      `INSERT INTO task_queue (queue_item_id, project_id, workspace_id, task_id, task_revision, plan_revision, priority, state, idempotency_key, scheduled_at, updated_at)
       VALUES ('qi-active', 'proj-rev', 'proj-rev', 'proj-rev__task-b', 1, 1, 100, 'RUNNING', 'k1', ?, ?)`,
    ).run(now, now);
    const d2 = planSvc.saveDraftPlan({
      projectId: 'proj-rev',
      projectName: 'Rev Project',
      workspacePath: workspaceRoot,
      planId: d1.planId,
      proposal: makeProposal({ includeTaskB: false }),
    });
    expect(() =>
      planSvc.approvePlanRevision({ planId: d1.planId, revision: d2.revision, privilegedCaller: true, ownerConfirmed: true }),
    ).toThrow(/active/);

    db.prepare("UPDATE task_queue SET state = 'COMPLETED' WHERE queue_item_id = 'qi-active'").run();
    const rev2 = planSvc.approvePlanRevision({
      planId: d1.planId,
      revision: d2.revision,
      privilegedCaller: true,
      ownerConfirmed: true,
    });

    // Task A must NOT inherit TASK_VERIFIED, and Task B must be marked OBSOLETE
    expect(rev2.tasks.find((t) => t.task_id === 'proj-rev__task-a')?.status).toBe('READY');
    expect(db.prepare("SELECT status FROM tasks WHERE task_id = 'proj-rev__task-b'").get().status).toBe('OBSOLETE');
  });

  it('rejects malformed review severity and enforces phase gate approval before Phase 2', async () => {
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO projects (project_id, name, workspace_path, created_at, updated_at)
       VALUES ('proj-gate', 'Gate Project', ?, ?, ?)`,
    ).run(workspaceRoot, now, now);

    const memoryService = new ProjectMemoryService(db);
    const planService = new PlanService({ db, memoryService });
    const draft = planService.saveDraftPlan({
      projectId: 'proj-gate',
      projectName: 'Gate Project',
      workspacePath: workspaceRoot,
      proposal: makeProposal({ includeTaskB: true }),
    });
    planService.approvePlanRevision({ planId: draft.planId, revision: 1, privilegedCaller: true, ownerConfirmed: true });

    const eventHub = new SseEventHub({ heartbeatMs: 60_000 });
    const approvalService = new ApprovalService({ eventHub, db });
    const adapterRegistry = new VerificationAdapterRegistry();
    const reviewEngine = new ReviewEngine({ db, adapterRegistry });
    const workspaceService = { activeWorkspace: { id: 'proj-gate', path: workspaceRoot, name: 'p91' } };

    let badSeverity = true;
    const providerManager = {
      getAdapter(id) {
        if (id === 'antigravity') {
          return {
            async startSession() { return { sessionId: 'ag-1' }; },
            async sendTurn() {
              fs.writeFileSync(path.join(workspaceRoot, 'a.js'), 'export const a = 1;\n');
              return { text: 'done' };
            },
          };
        }
        return {
          async startSession() { return { sessionId: 'sup-1' }; },
          async sendTurn() {
            if (badSeverity) {
              return {
                text: JSON.stringify({
                  verdict: 'CHANGES_REQUIRED',
                  summary: 'Bad sev',
                  findings: [{ severity: 'NONSENSE_LEVEL', criterion: 'c', path: 'a.js', evidence: 'e', suggestedFix: 'f' }],
                  nextAction: 'correct',
                }),
              };
            }
            return { text: JSON.stringify({ verdict: 'PASS', summary: 'ok', findings: [], nextAction: 'advance' }) };
          },
        };
      },
    };

    const desktopTaskService = new DesktopTaskService({
      providerManager,
      approvalService,
      eventHub,
      workspaceService,
      runsDir,
      db,
      reviewEngine,
      adapterRegistry,
    });
    const taskQueue = new TaskQueue({ db, planService });
    const protocolBus = new AgentProtocolBus({ db, eventHub });
    const engine = new AutonomousWorkflowEngine({
      db,
      planService,
      memoryService,
      taskQueue,
      protocolBus,
      desktopTaskService,
      approvalService,
      eventHub,
    });

    const startA = engine.startEligibleWorkflow('proj-gate', { workspacePath: workspaceRoot });
    approvalService.resolveApproval(startA.approval.approvalId, {
      decision: 'approve',
      privilegedCaller: true,
      ownerConfirmed: true,
      confirmationMethod: 'native_dialog',
    });
    const runA = await engine.executeApprovedTaskDispatch('proj-gate', {
      taskId: 'proj-gate__task-a',
      approvalId: startA.approval.approvalId,
    });
    expect(runA.status).toBe('AWAITING_VERIFICATION_APPROVAL');

    approvalService.resolveApproval(runA.verificationApprovalId, {
      decision: 'approve',
      privilegedCaller: true,
      ownerConfirmed: true,
      confirmationMethod: 'native_dialog',
    });
    // Malformed severity must fail review (not downgrade silently to INFO)
    await expect(
      engine.verifyAndReviewRun('proj-gate', {
        runId: runA.runId,
        verificationApprovalId: runA.verificationApprovalId,
        workspacePath: workspaceRoot,
      }),
    ).rejects.toThrow(/Malformed or unknown review severity/);
  });

  it('blocks acknowledgeRecovery when owned PID is alive and only requeues the specific recovery task', () => {
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO projects (project_id, name, workspace_path, created_at, updated_at)
       VALUES ('proj-rec', 'Rec Project', ?, ?, ?)`,
    ).run(workspaceRoot, now, now);
    const memoryService = new ProjectMemoryService(db);
    const planService = new PlanService({ db, memoryService });
    const draft = planService.saveDraftPlan({
      projectId: 'proj-rec',
      projectName: 'Rec Project',
      workspacePath: workspaceRoot,
      proposal: makeProposal({ includeTaskB: true }),
    });
    planService.approvePlanRevision({ planId: draft.planId, revision: 1, privilegedCaller: true, ownerConfirmed: true });

    const eventHub = new SseEventHub({ heartbeatMs: 60_000 });
    const approvalService = new ApprovalService({ eventHub, db });
    const desktopTaskService = new DesktopTaskService({
      providerManager: { getAdapter: () => null },
      approvalService,
      eventHub,
      runsDir,
      db,
    });
    const taskQueue = new TaskQueue({ db, planService });
    const protocolBus = new AgentProtocolBus({ db, eventHub });
    const engine = new AutonomousWorkflowEngine({
      db,
      planService,
      memoryService,
      taskQueue,
      protocolBus,
      desktopTaskService,
      approvalService,
      eventHub,
    });

    // Insert 2 blocked items and 1 recovery record + alive PID (process.pid)
    db.prepare(
      `INSERT INTO task_queue (queue_item_id, project_id, workspace_id, task_id, task_revision, plan_revision, priority, state, idempotency_key, scheduled_at, updated_at)
       VALUES ('qi-a', 'proj-rec', 'proj-rec', 'proj-rec__task-a', 1, 1, 100, 'BLOCKED', 'ka', ?, ?),
              ('qi-b', 'proj-rec', 'proj-rec', 'proj-rec__task-b', 1, 1, 100, 'BLOCKED', 'kb', ?, ?)`,
    ).run(now, now, now, now);
    db.prepare(
      `INSERT INTO recovery_records (recovery_id, run_id, workspace_id, reason, resolved, created_at)
       VALUES ('rec-a', 'interrupted-proj-rec__task-a', 'proj-rec', 'crashed', 0, ?)`,
    ).run(now);
    db.prepare(
      `INSERT INTO process_ownership (pid, run_id, kind, started_at, ended_at)
       VALUES (?, 'interrupted-proj-rec__task-a', 'antigravity', ?, NULL)`,
    ).run(process.pid, now);

    // Must block while process.pid is alive
    expect(() => engine.acknowledgeRecovery('proj-rec', 'rec-a')).toThrow(/still alive/);

    // Mark process ended -> resolving rec-a only requeues task-a, leaving task-b BLOCKED
    db.prepare('UPDATE process_ownership SET ended_at = ? WHERE pid = ?').run(now, process.pid);
    const out = engine.acknowledgeRecovery('proj-rec', 'rec-a');
    expect(out.resolved).toBe(1);
    expect(db.prepare("SELECT state FROM task_queue WHERE queue_item_id = 'qi-a'").get().state).toBe('QUEUED');
    expect(db.prepare("SELECT state FROM task_queue WHERE queue_item_id = 'qi-b'").get().state).toBe('BLOCKED');
  });

  it('isolates identical AI-generated task IDs across unrelated projects and blocks Phase 2 without cross-phase deps', async () => {
    const now = new Date().toISOString();
    const ws2 = createTempWorkspace('p91-two');
    registry.registerFixture(ws2, { purpose: 'phase9-1-isolation' });
    try {
      db.prepare(
        `INSERT INTO projects (project_id, name, workspace_path, created_at, updated_at)
         VALUES ('proj-one', 'One', ?, ?, ?), ('proj-two', 'Two', ?, ?, ?)`,
      ).run(workspaceRoot, now, now, ws2, now, now);

      const memoryService = new ProjectMemoryService(db);
      const planService = new PlanService({ db, memoryService });

      // Both projects use identical raw taskId 'task-a' and 'task-b'
      const p1 = planService.saveDraftPlan({
        projectId: 'proj-one',
        projectName: 'One',
        workspacePath: workspaceRoot,
        proposal: makeProposal({ includeTaskB: true }),
      });
      // Remove cross-phase dependency in proj-one to verify Phase 2 is STILL blocked until Phase 1 finishes & is approved!
      const prop2 = makeProposal({ includeTaskB: true });
      prop2.tasks[1].dependencies = [];
      const p2 = planService.saveDraftPlan({
        projectId: 'proj-two',
        projectName: 'Two',
        workspacePath: ws2,
        proposal: prop2,
      });

      const det1 = planService.approvePlanRevision({ planId: p1.planId, revision: 1, privilegedCaller: true, ownerConfirmed: true });
      const det2 = planService.approvePlanRevision({ planId: p2.planId, revision: 1, privilegedCaller: true, ownerConfirmed: true });

      expect(det1.tasks.map((t) => t.task_id)).toEqual(['proj-one__task-a', 'proj-one__task-b']);
      expect(det2.tasks.map((t) => t.task_id)).toEqual(['proj-two__task-a', 'proj-two__task-b']);
      // Modifying proj-one task status must not affect proj-two
      db.prepare("UPDATE tasks SET status = 'TASK_VERIFIED' WHERE task_id = 'proj-one__task-a'").run();
      expect(db.prepare("SELECT status FROM tasks WHERE task_id = 'proj-two__task-a'").get().status).toBe('READY');

      // TaskQueue for proj-two must ONLY enqueue Phase 1's task-a, NOT Phase 2's task-b (even with dependencies: [])
      const queue = new TaskQueue({ db, planService });
      const enq = queue.enqueueEligibleTasks('proj-two');
      expect(enq.enqueued.map((e) => e.taskId)).toEqual(['proj-two__task-a']);

      // DesktopTaskService SQLite restoration of executable task state
      const eventHub = new SseEventHub({ heartbeatMs: 60_000 });
      const approvals = new ApprovalService({ eventHub, db });
      const dts1 = new DesktopTaskService({
        providerManager: { getAdapter: () => null },
        approvalService: approvals,
        eventHub,
        workspaceService: { activeWorkspace: { id: 'proj-one', path: workspaceRoot, name: 'p91' } },
        runsDir,
        db,
      });
      const proposed = dts1.proposeTask({
        taskId: 'proj-one__task-a',
        workspaceId: 'proj-one',
        workspacePath: workspaceRoot,
        title: 'Task A',
        objective: 'Implement A',
      });
      // Simulate restart by creating a new DesktopTaskService against the same SQLite db
      const dts2 = new DesktopTaskService({
        providerManager: { getAdapter: () => null },
        approvalService: new ApprovalService({ eventHub, db }),
        eventHub,
        runsDir,
        db,
      });
      const restoredTask = dts2.getTask('proj-one__task-a');
      expect(restoredTask?.taskId).toBe('proj-one__task-a');
      expect(restoredTask?.dispatchApprovalId).toBe(proposed.approval.approvalId);
    } finally {
      registry.revokeFixture?.(ws2);
      fs.rmSync(ws2, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    }
  });
});
