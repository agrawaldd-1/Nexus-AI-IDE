import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { ApprovalService } from '../../packages/core/permissions/approval-service.js';
import { DesktopTaskService } from '../../packages/core/orchestrator/desktop-task-service.js';
import {
  isDisposableFixtureWorkspace,
  resolveApprovedCommand,
} from '../../packages/core/verification/command-registry.js';
import { ProviderManager } from '../../packages/providers/manager.js';

async function createDisposableGitWs() {
  const ws = await fs.mkdtemp(path.join(os.tmpdir(), 'nexus-p61-ws-'));
  await fs.mkdir(path.join(ws, 'src'), { recursive: true });
  await fs.writeFile(path.join(ws, 'src', 'a.js'), 'export const a = 1;\n', 'utf8');
  await fs.writeFile(
    path.join(ws, 'src', 'a.test.js'),
    "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { a } from './a.js';\ntest('a', () => assert.equal(a, 1));\n",
    'utf8',
  );
  spawnSync('git', ['init'], { cwd: ws, shell: false });
  spawnSync('git', ['config', 'user.name', 'Test'], { cwd: ws, shell: false });
  spawnSync('git', ['config', 'user.email', 'test@local.invalid'], { cwd: ws, shell: false });
  spawnSync('git', ['add', '.'], { cwd: ws, shell: false });
  spawnSync('git', ['commit', '-m', 'init'], { cwd: ws, shell: false });
  return ws;
}

describe('Phase 6.1 Security & Orchestration Hardening Regressions', () => {
  it('blocks verification on non-disposable real user repository paths while permitting disposable fixtures', async () => {
    // Current repo root is NOT a disposable fixture workspace
    const repoRoot = process.cwd();
    expect(isDisposableFixtureWorkspace(repoRoot)).toBe(false);
    expect(() => resolveApprovedCommand('node-test', { workspaceRoot: repoRoot })).toThrow(
      /insufficient|disposable fixture/i,
    );

    const fixtureWs = await createDisposableGitWs();
    try {
      expect(isDisposableFixtureWorkspace(fixtureWs)).toBe(true);
      const cmd = resolveApprovedCommand('node-test', { workspaceRoot: fixtureWs });
      expect(cmd.args).toContain('--permission');
    } finally {
      await fs.rm(fixtureWs, { recursive: true, force: true });
    }
  });

  it('binds approvals to runId, commandArgs, affectedPaths, and immutable actionDigest', () => {
    const svc = new ApprovalService();
    const rec = svc.requestApproval({
      taskId: 't-1',
      runId: 'run-1',
      planRevision: 1,
      workspaceId: 'ws-1',
      workspacePath: 'C:\\ws-1',
      action: 'verification_command_execution',
      commandOrOperation: 'node-test',
      commandArgs: ['node-test'],
      affectedPaths: ['src/a.js'],
      reason: 'Verify',
    });

    svc.resolveApproval(rec.approvalId, {
      decision: 'approve',
      privilegedCaller: true,
      ownerConfirmed: true,
      confirmationMethod: 'native_dialog',
    });

    // Wrong runId rejected
    expect(() =>
      svc.consumeApproval(rec.approvalId, {
        expectedTaskId: 't-1',
        expectedRunId: 'run-OTHER',
        expectedPlanRevision: 1,
        expectedWorkspaceId: 'ws-1',
        expectedAction: 'verification_command_execution',
      }),
    ).toThrow(/different runId/i);

    // Wrong commandArgs rejected
    expect(() =>
      svc.consumeApproval(rec.approvalId, {
        expectedTaskId: 't-1',
        expectedRunId: 'run-1',
        expectedPlanRevision: 1,
        expectedWorkspaceId: 'ws-1',
        expectedAction: 'verification_command_execution',
        expectedCommandArgs: ['node-syntax-check'],
      }),
    ).toThrow(/commandArgs mismatch/i);

    // Wrong affectedPaths rejected
    expect(() =>
      svc.consumeApproval(rec.approvalId, {
        expectedTaskId: 't-1',
        expectedRunId: 'run-1',
        expectedPlanRevision: 1,
        expectedWorkspaceId: 'ws-1',
        expectedAction: 'verification_command_execution',
        expectedAffectedPaths: ['src/evil.js'],
      }),
    ).toThrow(/affectedPaths mismatch/i);
  });

  it('rejects invalid state transitions, stale verification before TASK_VERIFIED, and correction-limit exhaustion', async () => {
    const ws = await createDisposableGitWs();
    const runsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'nexus-p61-runs-'));
    try {
      const eventHub = { publish: () => {} };
      const approvalService = new ApprovalService({ eventHub });
      const manager = new ProviderManager({
        chatgpt: {
          id: 'chatgpt',
          capabilities: () => ({ discussion: true }),
          async getConnectionStatus() {
            return 'connected';
          },
          async sendTurn() {
            return {
              status: 'completed',
              text: JSON.stringify({
                schemaVersion: 1,
                verdict: 'PASS',
                summary: 'Looks good',
                findings: [],
                nextAction: 'advance',
              }),
            };
          },
        },
        antigravity: {
          id: 'antigravity',
          capabilities: () => ({ codeImplementation: true }),
          async getConnectionStatus() {
            return 'connected';
          },
          async sendTurn(req) {
            return { runId: req.runId, status: 'completed', text: 'Done' };
          },
          async cancelRun() {
            return { terminationVerified: true };
          },
        },
      });

      const svc = new DesktopTaskService({
        providerManager: manager,
        approvalService,
        eventHub,
        runsDir,
      });

      const { task, approval } = svc.proposeTask({
        workspaceId: 'ws-1',
        workspacePath: ws,
        title: 'Hardening state machine',
        objective: 'Test transitions and stale verification',
        allowedPaths: ['src/'],
        maxCorrections: 0,
      });

      approvalService.resolveApproval(approval.approvalId, {
        decision: 'approve',
        privilegedCaller: true,
        ownerConfirmed: true,
        confirmationMethod: 'native_dialog',
      });
      const run = await svc.startAuthorizedTask({
        taskId: task.taskId,
        approvalId: approval.approvalId,
        workspaceId: 'ws-1',
      });

      await new Promise((r) => setTimeout(r, 200));
      expect(svc.getRun(run.runId).status).toBe('AWAITING_VERIFICATION_APPROVAL');

      // Review & Checkpoint MUST be rejected while AWAITING_VERIFICATION_APPROVAL
      await expect(svc.runSupervisorReview({ runId: run.runId })).rejects.toThrow(
        /invalid run state transition|cannot run supervisor review/i,
      );
      await expect(
        svc.createTaskCheckpoint({ runId: run.runId, approvalId: 'any' }),
      ).rejects.toThrow(/TASK_VERIFIED required/i);

      // Approve & run verification
      const vAppId = svc.getRun(run.runId).verificationApprovalId;
      approvalService.resolveApproval(vAppId, {
        decision: 'approve',
        privilegedCaller: true,
        ownerConfirmed: true,
        confirmationMethod: 'native_dialog',
      });
      await svc.executeVerification({ runId: run.runId, approvalId: vAppId });
      expect(svc.getRun(run.runId).status).toBe('AWAITING_REVIEW');

      // Modify workspace file AFTER verification -> makes verification STALE!
      await fs.writeFile(path.join(ws, 'src', 'a.js'), 'export const a = 999;\n', 'utf8');

      // Even though Supervisor returns PASS, stale verification MUST block TASK_VERIFIED!
      const { run: reviewed } = await svc.runSupervisorReview({ runId: run.runId });
      expect(reviewed.status).toBe('BLOCKED');
      expect(reviewed.reviewResult.verdict).toBe('BLOCKED');
    } finally {
      await fs.rm(ws, { recursive: true, force: true });
      await fs.rm(runsDir, { recursive: true, force: true });
    }
  });

  it('prevents delayed async provider responses from overwriting CANCELED and retains lock if termination is unverified', async () => {
    const ws = await createDisposableGitWs();
    const runsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'nexus-p61-cancel-'));
    try {
      const eventHub = { publish: () => {} };
      const approvalService = new ApprovalService({ eventHub });
      let failCancelVerification = false;

      const manager = new ProviderManager({
        chatgpt: {
          id: 'chatgpt',
          capabilities: () => ({ discussion: true }),
          async getConnectionStatus() {
            return 'connected';
          },
        },
        antigravity: {
          id: 'antigravity',
          capabilities: () => ({ codeImplementation: true }),
          async getConnectionStatus() {
            return 'connected';
          },
          // Delayed async turn that resolves AFTER cancelRun() finishes
          async sendTurn(req) {
            await new Promise((r) => setTimeout(r, 250));
            return { runId: req.runId, status: 'completed', text: 'Late completion' };
          },
          async cancelRun() {
            return { terminationVerified: !failCancelVerification };
          },
        },
      });

      const svc = new DesktopTaskService({
        providerManager: manager,
        approvalService,
        eventHub,
        runsDir,
      });

      // 1. Clean cancel: late async response must NOT overwrite CANCELED
      const p1 = svc.proposeTask({
        workspaceId: 'ws-1',
        workspacePath: ws,
        title: 'Cancel race test',
        objective: 'Ensure delayed provider turn cannot overwrite CANCELED',
        allowedPaths: ['src/'],
      });
      approvalService.resolveApproval(p1.approval.approvalId, {
        decision: 'approve',
        privilegedCaller: true,
        ownerConfirmed: true,
        confirmationMethod: 'native_dialog',
      });
      const r1 = await svc.startAuthorizedTask({
        taskId: p1.task.taskId,
        approvalId: p1.approval.approvalId,
        workspaceId: 'ws-1',
      });

      const c1 = await svc.cancelRun(r1.runId);
      expect(c1.status).toBe('CANCELED');
      expect(svc.activeWorkspaceRuns.has('ws-1')).toBe(false);

      // Wait past the delayed provider turn
      await new Promise((r) => setTimeout(r, 320));
      expect(svc.getRun(r1.runId).status).toBe('CANCELED');

      // 2. Unverified termination: workspace lock MUST remain held!
      failCancelVerification = true;
      const p2 = svc.proposeTask({
        workspaceId: 'ws-1',
        workspacePath: ws,
        title: 'Unverified cancel lock test',
        objective: 'Retain lock when termination is uncertain',
        allowedPaths: ['src/'],
      });
      approvalService.resolveApproval(p2.approval.approvalId, {
        decision: 'approve',
        privilegedCaller: true,
        ownerConfirmed: true,
        confirmationMethod: 'native_dialog',
      });
      const r2 = await svc.startAuthorizedTask({
        taskId: p2.task.taskId,
        approvalId: p2.approval.approvalId,
        workspaceId: 'ws-1',
      });

      const c2 = await svc.cancelRun(r2.runId);
      expect(c2.status).toBe('BLOCKED');
      expect(c2.terminationVerified).toBe(false);
      expect(svc.activeWorkspaceRuns.get('ws-1')).toBe(r2.runId);
    } finally {
      await fs.rm(ws, { recursive: true, force: true });
      await fs.rm(runsDir, { recursive: true, force: true });
    }
  });
});
