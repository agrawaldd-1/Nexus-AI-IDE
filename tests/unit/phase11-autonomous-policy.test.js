import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { NexusDatabase } from '../../packages/core/persistence/database.js';
import { runMigrations } from '../../packages/core/persistence/migrations.js';
import { ExecutionPolicyService } from '../../packages/core/permissions/execution-policy-service.js';
import { AutonomousWorkflowEngine } from '../../packages/core/orchestrator/autonomous-workflow-engine.js';
import { PlanService } from '../../packages/core/planning/plan-service.js';
import { ProjectMemoryService } from '../../packages/core/memory/project-memory-service.js';
import { TaskQueue } from '../../packages/core/orchestrator/task-queue.js';
import { AgentProtocolBus } from '../../packages/core/orchestrator/agent-protocol.js';
import { DesktopTaskService } from '../../packages/core/orchestrator/desktop-task-service.js';
import { ApprovalService } from '../../packages/core/permissions/approval-service.js';
import { SseEventHub } from '../../packages/server/services/event-hub.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

describe('Phase 11 — ExecutionPolicy, Durable Budgets & Autonomous Modes', () => {
  let db;
  let tmpDir;

  beforeEach(() => {
    db = new NexusDatabase(':memory:');
    runMigrations(db);
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-p11-'));
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO projects (project_id, name, workspace_path, created_at, updated_at)
       VALUES ('proj-11', 'P11', ?, ?, ?)`,
    ).run(tmpDir, now, now);
  });

  afterEach(() => {
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  });

  it('rejects AUTONOMOUS mode without owner-approved policy and enforces durable budgets', () => {
    const policySvc = new ExecutionPolicyService(db);
    const memorySvc = new ProjectMemoryService(db);
    const planSvc = new PlanService({ db, memoryService: memorySvc });
    const queue = new TaskQueue({ db, planService: planSvc });
    const bus = new AgentProtocolBus({ db });
    const hub = new SseEventHub({ heartbeatMs: 60_000 });
    const approvals = new ApprovalService({ eventHub: hub, db });
    const dts = new DesktopTaskService({
      providerManager: { getAdapter: () => null },
      approvalService: approvals,
      eventHub: hub,
      runsDir: path.join(tmpDir, 'runs'),
      db,
    });

    const engine = new AutonomousWorkflowEngine({
      db,
      planService: planSvc,
      memoryService: memorySvc,
      taskQueue: queue,
      protocolBus: bus,
      desktopTaskService: dts,
      approvalService: approvals,
      eventHub: hub,
      policyService: policySvc,
    });

    // Cannot enable AUTONOMOUS without approved policy
    expect(() => engine.setMode('proj-11', 'AUTONOMOUS')).toThrow(/owner-approved Execution Policy/);

    // Approve policy with maxTotalTasks = 2
    const pol = policySvc.approvePolicy({
      projectId: 'proj-11',
      planRevision: 1,
      maxTotalTasks: 2,
      privilegedCaller: true,
      ownerConfirmed: true,
    });
    expect(pol.ownerApproved).toBe(true);

    const state = engine.setMode('proj-11', 'AUTONOMOUS');
    expect(state.mode).toBe('AUTONOMOUS');

    // Record usage up to budget limit -> assertWithinBudget throws!
    policySvc.recordUsage('proj-11', { tasksDelta: 2, turnsDelta: 4 });
    expect(policySvc.getBudget('proj-11').tasksExecuted).toBe(2);
    expect(() => policySvc.assertWithinBudget('proj-11')).toThrow(/Execution budget reached/);

    // Safe-boundary pause sets PAUSED
    const paused = engine.requestSafeBoundaryStop('proj-11');
    expect(paused.mode).toBe('PAUSED');
  });
});
