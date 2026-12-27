import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { NexusDatabase } from '../../packages/core/persistence/database.js';
import { runMigrations } from '../../packages/core/persistence/migrations.js';
import { PlanService } from '../../packages/core/planning/plan-service.js';
import { ProjectMemoryService } from '../../packages/core/memory/project-memory-service.js';
import { TaskQueue } from '../../packages/core/orchestrator/task-queue.js';
import { AgentProtocolBus } from '../../packages/core/orchestrator/agent-protocol.js';
import { AutonomousWorkflowEngine } from '../../packages/core/orchestrator/autonomous-workflow-engine.js';
import { DesktopTaskService } from '../../packages/core/orchestrator/desktop-task-service.js';
import { ApprovalService } from '../../packages/core/permissions/approval-service.js';
import { FixtureRegistry } from '../../packages/core/verification/fixture-registry.js';
import { SseEventHub } from '../../packages/server/services/event-hub.js';

function createTempFixtureWorkspace(name) {
  const base = path.join(process.cwd(), '.tmp-phase8-tests', `${name}-${crypto.randomUUID().slice(0, 6)}`);
  fs.mkdirSync(base, { recursive: true });
  execFileSync('git', ['init'], { cwd: base, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'test@nexus.local'], { cwd: base, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'Nexus Test'], { cwd: base, stdio: 'ignore' });
  fs.writeFileSync(path.join(base, 'package.json'), JSON.stringify({ name, type: 'module' }, null, 2));
  execFileSync('git', ['add', '.'], { cwd: base, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: base, stdio: 'ignore' });
  return base;
}

describe('Phase 8 — TaskQueue, AgentProtocolBus & AutonomousWorkflowEngine', () => {
  let db;
  let workspaceRoot;
  let runsDir;
  let registry;

  beforeEach(() => {
    db = new NexusDatabase(':memory:');
    runMigrations(db);
    workspaceRoot = createTempFixtureWorkspace('calc-fixture');
    runsDir = path.join(path.dirname(workspaceRoot), `runs-${crypto.randomUUID().slice(0, 6)}`);
    fs.mkdirSync(runsDir, { recursive: true });
    registry = new FixtureRegistry();
    registry.registerFixture(workspaceRoot, { purpose: 'phase8-unit-test' });
  });

  afterEach(() => {
    registry.revokeFixture?.(workspaceRoot);
    db.close();
    try {
      fs.rmSync(workspaceRoot, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
      fs.rmSync(runsDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    } catch {
      // Best-effort cleanup on Windows file locks
    }
  });

  function setupApprovedTwoTaskPlan(projectId) {
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO projects (project_id, name, workspace_path, created_at, updated_at)
       VALUES (?, 'Calc Project', ?, ?, ?)`,
    ).run(projectId, workspaceRoot, now, now);

    const memoryService = new ProjectMemoryService(db);
    const planService = new PlanService({ db, memoryService });
    const draft = planService.saveDraftPlan({
      projectId,
      projectName: 'Calc Project',
      workspacePath: workspaceRoot,
      proposal: {
        projectName: 'Calc Project',
        objective: 'Build and verify calculator utilities',
        intendedUsers: ['Developer'],
        functionalRequirements: ['add/subtract', 'multiply/divide'],
        nonFunctionalRequirements: ['deterministic tests'],
        architectureProposal: 'Modular ESM calculator with node:test suite.',
        technologyStack: ['Node.js'],
        securityRequirements: ['No eval'],
        databaseDesign: 'None',
        apiDesign: 'Pure ESM exports',
        verificationStrategy: 'node --test',
        riskClassification: 'low',
        assumptions: [],
        unresolvedQuestions: [],
        phases: [
          {
            phaseId: 'phase-1',
            title: 'Core Calculator',
            objective: 'Implement core arithmetic',
            ordinal: 1,
          },
        ],
        tasks: [
          {
            taskId: 'task-calc-1',
            phaseId: 'phase-1',
            title: 'Implement add and subtract',
            objective: 'Create calc.js and calc.test.js',
            allowedPaths: ['calc.js', 'calc.test.js'],
            forbiddenPaths: ['.env', '.git/'],
            dependencies: [],
            acceptanceCriteria: ['add and subtract work'],
            verificationCommands: ['node-test'],
            riskClassification: 'low',
            maxCorrections: 3,
          },
          {
            taskId: 'task-calc-2',
            phaseId: 'phase-1',
            title: 'Implement multiply',
            objective: 'Add multiply to calc.js and calc.test.js',
            allowedPaths: ['calc.js', 'calc.test.js'],
            forbiddenPaths: ['.env', '.git/'],
            dependencies: ['task-calc-1'],
            acceptanceCriteria: ['multiply works'],
            verificationCommands: ['node-test'],
            riskClassification: 'low',
            maxCorrections: 3,
          },
        ],
      },
    });
    planService.approvePlanRevision({
      planId: draft.planId,
      revision: 1,
      privilegedCaller: true,
      ownerConfirmed: true,
    });
    return { memoryService, planService };
  }

  it('enforces DAG readiness, idempotency, global concurrency=1, transient retries, and startup reconciliation', () => {
    const projectId = 'proj-queue-1';
    const { planService } = setupApprovedTwoTaskPlan(projectId);
    const queue = new TaskQueue({ db, planService });

    const firstEnqueue = queue.enqueueEligibleTasks(projectId);
    expect(firstEnqueue.enqueued.map((e) => e.taskId)).toEqual([`${projectId}__task-calc-1`]);

    // Idempotent re-enqueue skips already queued item
    const secondEnqueue = queue.enqueueEligibleTasks(projectId);
    expect(secondEnqueue.enqueued).toHaveLength(0);
    expect(secondEnqueue.skipped).toBe(1);

    // Claim enforces concurrency = 1
    const claim1 = queue.claimNextEligibleTask(projectId, 'orch-1');
    expect(claim1?.task_id).toBe(`${projectId}__task-calc-1`);
    expect(queue.claimNextEligibleTask(projectId, 'orch-2')).toBeNull();

    // Transient retry up to maxRetries = 2
    queue.markRunning(claim1.queue_item_id, 'orch-1');
    const retried = queue.failOrRetryQueueItem(claim1.queue_item_id, { transient: true, maxRetries: 2 });
    expect(retried.state).toBe('QUEUED');
    expect(retried.retry_count).toBe(1);

    // Claim again and simulate crash -> reconcileInterruptedClaims marks BLOCKED
    const claim2 = queue.claimNextEligibleTask(projectId, 'orch-1');
    queue.markRunning(claim2.queue_item_id, 'orch-1');
    const interrupted = queue.reconcileInterruptedClaims(projectId);
    expect(interrupted).toHaveLength(1);
    expect(queue.getQueueStatus(projectId).counts.blocked).toBe(1);
  });

  it('validates AgentProtocolBus envelopes, redacts secrets, rejects cross-project/stale messages, and replays by seq', () => {
    const projectId = 'proj-proto-1';
    setupApprovedTwoTaskPlan(projectId);
    const bus = new AgentProtocolBus({ db });

    const evt1 = bus.emit(
      {
        type: 'TASK_ASSIGNMENT',
        senderRole: 'supervisor',
        recipientRole: 'developer',
        projectId,
        workspaceId: projectId,
        planRevision: 1,
        taskId: 'task-calc-1',
        taskRevision: 1,
        payload: { token: 'sk-secret-value-123456', note: 'hello' },
      },
      { expectedProjectId: projectId, expectedPlanRevision: 1, expectedTaskRevision: 1 },
    );

    expect(evt1.seq).toBeGreaterThan(0);
    expect(JSON.stringify(evt1.payload)).not.toContain('sk-secret-value-123456');

    expect(() =>
      bus.emit(
        {
          type: 'TASK_ASSIGNMENT',
          senderRole: 'supervisor',
          recipientRole: 'developer',
          projectId: 'other-project',
          workspaceId: projectId,
        },
        { expectedProjectId: projectId },
      ),
    ).toThrow(/Cross-project/);

    expect(() =>
      bus.emit(
        {
          type: 'TASK_ASSIGNMENT',
          senderRole: 'supervisor',
          recipientRole: 'developer',
          projectId,
          workspaceId: projectId,
          taskRevision: 1,
        },
        { expectedTaskRevision: 2 },
      ),
    ).toThrow(/Stale task revision/);

    const replayed = bus.listAfterSeq(0, { projectId });
    expect(replayed).toHaveLength(1);
    expect(replayed[0].type).toBe('TASK_ASSIGNMENT');
  });

  it('executes sequential dependent tasks with bounded correction, auto next-task unlock, and phase gate stop', async () => {
    const projectId = 'proj-auto-1';
    const { memoryService, planService } = setupApprovedTwoTaskPlan(projectId);
    const eventHub = new SseEventHub({ heartbeatMs: 60_000 });
    const approvalService = new ApprovalService({ eventHub });
    const workspaceService = { activeWorkspace: { id: projectId, path: workspaceRoot, name: 'calc-fixture' } };

    let devCall = 0;
    let supCall = 0;
    const providerManager = {
      getAdapter(id) {
        if (id === 'antigravity') {
          return {
            async startSession() {
              return { sessionId: 'ag-sess-1', provider: 'antigravity' };
            },
            async sendTurn() {
              devCall += 1;
              if (devCall === 1) {
                // Attempt 1 for task-calc-1: intentional bug (subtract adds instead of subtracting)
                fs.writeFileSync(
                  path.join(workspaceRoot, 'calc.js'),
                  'export function add(a, b) { return a + b; }\nexport function subtract(a, b) { return a + b; }\n',
                );
                fs.writeFileSync(
                  path.join(workspaceRoot, 'calc.test.js'),
                  `import test from 'node:test'; import assert from 'node:assert/strict'; import { add, subtract } from './calc.js';
test('add', () => assert.equal(add(2, 3), 5));
test('subtract', () => assert.equal(subtract(5, 3), 2));\n`,
                );
              } else if (devCall === 2) {
                // Correction attempt for task-calc-1
                fs.writeFileSync(
                  path.join(workspaceRoot, 'calc.js'),
                  'export function add(a, b) { return a + b; }\nexport function subtract(a, b) { return a - b; }\n',
                );
              } else {
                // Task 2: multiply
                fs.writeFileSync(
                  path.join(workspaceRoot, 'calc.js'),
                  'export function add(a, b) { return a + b; }\nexport function subtract(a, b) { return a - b; }\nexport function multiply(a, b) { return a * b; }\n',
                );
                fs.writeFileSync(
                  path.join(workspaceRoot, 'calc.test.js'),
                  `import test from 'node:test'; import assert from 'node:assert/strict'; import { add, subtract, multiply } from './calc.js';
test('add', () => assert.equal(add(2, 3), 5));
test('subtract', () => assert.equal(subtract(5, 3), 2));
test('multiply', () => assert.equal(multiply(3, 4), 12));\n`,
                );
              }
              return { text: 'Implemented changes.', providerConversationId: 'conv-ag-1' };
            },
          };
        }
        return {
          async startSession() {
            return { sessionId: 'sup-sess-1', provider: 'chatgpt' };
          },
          async sendTurn() {
            supCall += 1;
            if (supCall === 1) {
              return {
                text: JSON.stringify({
                  verdict: 'CHANGES_REQUIRED',
                  summary: 'subtract test failed; fix subtract implementation.',
                  findings: [
                    {
                      severity: 'error',
                      criterion: 'add and subtract work',
                      path: 'calc.js',
                      evidence: 'subtract returns a + b',
                      suggestedFix: 'Fix subtract to return a - b.',
                    },
                  ],
                  nextAction: 'correct',
                }),
              };
            }
            return {
              text: JSON.stringify({
                verdict: 'PASS',
                summary: 'All tests pass and implementation matches criteria.',
                findings: [],
                nextAction: 'advance',
              }),
            };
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
    });
    // Allow registered fixture for Node verification in unit test
    process.env.VITEST = 'true';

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

    // DISCUSSION mode blocks start
    engine.setMode(projectId, 'DISCUSSION');
    expect(() => engine.startEligibleWorkflow(projectId, { workspacePath: workspaceRoot })).toThrow(
      /DISCUSSION/,
    );

    // Switch to SEMI_AUTONOMOUS and start Task 1
    engine.setMode(projectId, 'SEMI_AUTONOMOUS');
    const start1 = engine.startEligibleWorkflow(projectId, { workspacePath: workspaceRoot });
    expect(start1.started).toBe(true);
    expect(start1.task.taskId).toBe(`${projectId}__task-calc-1`);

    // Approve dispatch 1 -> execute -> wait for AWAITING_VERIFICATION_APPROVAL -> fail verification -> review CHANGES_REQUIRED
    const waitForRun = async (runId, targetStatuses) => {
      for (let i = 0; i < 100; i += 1) {
        const r = desktopTaskService.getRun(runId);
        if (r && targetStatuses.includes(r.status)) return r;
        await new Promise((res) => setTimeout(res, 20));
      }
      return desktopTaskService.getRun(runId);
    };

    approvalService.resolveApproval(start1.approval.approvalId, {
      decision: 'approve',
      privilegedCaller: true,
      ownerConfirmed: true,
      confirmationMethod: 'native_dialog',
    });
    let run1 = await engine.executeApprovedTaskDispatch(projectId, {
      taskId: `${projectId}__task-calc-1`,
      approvalId: start1.approval.approvalId,
    });
    run1 = await waitForRun(run1.runId, ['AWAITING_VERIFICATION_APPROVAL', 'FAILED', 'BLOCKED']);
    expect(run1.status).toBe('AWAITING_VERIFICATION_APPROVAL');
    approvalService.resolveApproval(run1.verificationApprovalId, {
      decision: 'approve',
      privilegedCaller: true,
      ownerConfirmed: true,
      confirmationMethod: 'native_dialog',
    });
    const rev1 = await engine.verifyAndReviewRun(projectId, {
      runId: run1.runId,
      verificationApprovalId: run1.verificationApprovalId,
      workspacePath: workspaceRoot,
    });
    expect(rev1.run.status).toBe('CORRECTION_REQUIRED');
    expect(rev1.correctionApproval?.approvalId).toBeTruthy();

    // Approve correction dispatch -> execute -> verify -> PASS -> Task 2 auto-prepared!
    approvalService.resolveApproval(rev1.correctionApproval.approvalId, {
      decision: 'approve',
      privilegedCaller: true,
      ownerConfirmed: true,
      confirmationMethod: 'native_dialog',
    });
    let run1b = await engine.executeApprovedTaskDispatch(projectId, {
      taskId: `${projectId}__task-calc-1`,
      approvalId: rev1.correctionApproval.approvalId,
    });
    run1b = await waitForRun(run1b.runId, ['AWAITING_VERIFICATION_APPROVAL', 'FAILED', 'BLOCKED']);
    expect(run1b.status).toBe('AWAITING_VERIFICATION_APPROVAL');
    approvalService.resolveApproval(run1b.verificationApprovalId, {
      decision: 'approve',
      privilegedCaller: true,
      ownerConfirmed: true,
      confirmationMethod: 'native_dialog',
    });
    const rev1b = await engine.verifyAndReviewRun(projectId, {
      runId: run1b.runId,
      verificationApprovalId: run1b.verificationApprovalId,
      workspacePath: workspaceRoot,
    });
    expect(rev1b.run.status).toBe('TASK_VERIFIED');
    expect(rev1b.nextTaskProposal?.taskId).toBe(`${projectId}__task-calc-2`);

    // Approve and execute Task 2 -> verify -> PASS -> PHASE_GATE
    approvalService.resolveApproval(rev1b.nextTaskProposal.approvalId, {
      decision: 'approve',
      privilegedCaller: true,
      ownerConfirmed: true,
      confirmationMethod: 'native_dialog',
    });
    let run2 = await engine.executeApprovedTaskDispatch(projectId, {
      taskId: `${projectId}__task-calc-2`,
      approvalId: rev1b.nextTaskProposal.approvalId,
    });
    run2 = await waitForRun(run2.runId, ['AWAITING_VERIFICATION_APPROVAL', 'FAILED', 'BLOCKED']);
    expect(run2.status).toBe('AWAITING_VERIFICATION_APPROVAL');
    approvalService.resolveApproval(run2.verificationApprovalId, {
      decision: 'approve',
      privilegedCaller: true,
      ownerConfirmed: true,
      confirmationMethod: 'native_dialog',
    });
    const rev2 = await engine.verifyAndReviewRun(projectId, {
      runId: run2.runId,
      verificationApprovalId: run2.verificationApprovalId,
      workspacePath: workspaceRoot,
    });

    expect(rev2.run.status).toBe('TASK_VERIFIED');
    expect(rev2.phaseGateReached).toBe(true);
    expect(rev2.state.verifiedCount).toBe(2);
    expect(rev2.state.allTasksVerified).toBe(true);
  }, 20000);
});
