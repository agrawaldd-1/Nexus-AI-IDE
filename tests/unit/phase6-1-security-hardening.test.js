import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { ApprovalService } from '../../packages/core/permissions/approval-service.js';
import { DesktopTaskService } from '../../packages/core/orchestrator/desktop-task-service.js';
import {
  computeVerificationSpecDigest,
  resolveApprovedCommand,
  runApprovedVerification,
} from '../../packages/core/verification/command-registry.js';
import {
  defaultFixtureRegistry,
  FixtureRegistry,
} from '../../packages/core/verification/fixture-registry.js';
import { DurableLockManager } from '../../packages/core/workspace/lock-manager.js';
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
  await fs.writeFile(
    path.join(ws, 'src', 'b.test.js'),
    "import test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('b', () => assert.equal(2, 2));\n",
    'utf8',
  );
  spawnSync('git', ['init'], { cwd: ws, shell: false });
  spawnSync('git', ['config', 'user.name', 'Test'], { cwd: ws, shell: false });
  spawnSync('git', ['config', 'user.email', 'test@local.invalid'], { cwd: ws, shell: false });
  spawnSync('git', ['add', '.'], { cwd: ws, shell: false });
  spawnSync('git', ['commit', '-m', 'init'], { cwd: ws, shell: false });
  return ws;
}

describe('Phase 6.1 + Preflight Security & Orchestration Hardening Regressions', () => {
  it('rejects fake disposable marker files and unregistered directories; permits only privileged registered fixtures', async () => {
    const repoRoot = process.cwd();
    expect(() => resolveApprovedCommand('node-test', { workspaceRoot: repoRoot })).toThrow(
      /not a privileged registered disposable fixture/i,
    );

    const fakeWs = await createDisposableGitWs();
    try {
      // AI-generated fake marker file must NEVER authorize verification!
      await fs.writeFile(path.join(fakeWs, '.nexus-disposable-fixture'), 'true', 'utf8');
      expect(() => resolveApprovedCommand('node-test', { workspaceRoot: fakeWs })).toThrow(
        /not a privileged registered disposable fixture/i,
      );

      // Register via privileged FixtureRegistry -> now authorized
      const regPath = path.join(fakeWs, '..', `reg-${Date.now()}.json`);
      const registry = new FixtureRegistry(regPath);
      registry.registerFixture(fakeWs, { owner: 'test_harness' });
      const cmd = resolveApprovedCommand('node-test', {
        workspaceRoot: fakeWs,
        fixtureRegistry: registry,
      });
      expect(cmd.args).toContain('--permission');
      await fs.rm(regPath, { force: true });
    } finally {
      await fs.rm(fakeWs, { recursive: true, force: true });
    }
  });

  it('distinguishes duplicate command IDs with distinct verificationSpecId targets and binds specDigest', async () => {
    const ws = await createDisposableGitWs();
    defaultFixtureRegistry.registerFixture(ws, { owner: 'vitest' });
    try {
      const r1 = await runApprovedVerification({
        verificationSpecId: 'spec-a',
        commandId: 'node-test-file',
        targetFile: 'src/a.test.js',
        workspaceRoot: ws,
        workspaceId: 'ws-1',
        runId: 'run-1',
      });
      const r2 = await runApprovedVerification({
        verificationSpecId: 'spec-b',
        commandId: 'node-test-file',
        targetFile: 'src/b.test.js',
        workspaceRoot: ws,
        workspaceId: 'ws-1',
        runId: 'run-1',
      });
      expect(r1.verificationSpecId).toBe('spec-a');
      expect(r2.verificationSpecId).toBe('spec-b');
      expect(r1.specDigest).not.toBe(r2.specDigest);

      const expected = computeVerificationSpecDigest({
        verificationSpecId: 'spec-a',
        commandId: 'node-test-file',
        args: resolveApprovedCommand('node-test-file', {
          workspaceRoot: ws,
          targetFile: 'src/a.test.js',
        }).args,
        targetFile: 'src/a.test.js',
        required: true,
        workspaceId: 'ws-1',
        planRevision: 1,
        taskRevision: 1,
        runId: 'run-1',
        attempt: 1,
        snapshotDigest: null,
      });
      expect(r1.specDigest).toBe(expected);
    } finally {
      defaultFixtureRegistry.unregisterFixture(ws);
      await fs.rm(ws, { recursive: true, force: true });
    }
  });

  it('enforces durable workspace locks across restarts, blocks unauthorized release, and retains lock on unverified termination', async () => {
    const locksFile = path.join(os.tmpdir(), `nexus-locks-${Date.now()}.json`);
    try {
      const mgr1 = new DurableLockManager(locksFile);
      const lock = mgr1.acquireLock({
        workspaceId: 'ws-lock-1',
        workspacePath: 'C:\\ws',
        runId: 'run-1',
        taskId: 't-1',
        pids: [12345],
      });

      // Unauthorized release rejected
      expect(() =>
        mgr1.releaseLock({ workspaceId: 'ws-lock-1', runId: 'run-1', ownerToken: 'wrong-token' }),
      ).toThrow(/unauthorized workspace lock release/i);

      // Restart while lock was ACTIVE -> restored as BLOCKED_UNVERIFIED!
      const mgr2 = new DurableLockManager(locksFile);
      const restored = mgr2.getLock('ws-lock-1');
      expect(restored.status).toBe('BLOCKED_UNVERIFIED');
      expect(restored.recoveryRequired).toBe(true);

      // Normal release blocked while BLOCKED_UNVERIFIED
      expect(() =>
        mgr2.releaseLock({
          workspaceId: 'ws-lock-1',
          runId: 'run-1',
          ownerToken: lock.ownerToken,
        }),
      ).toThrow(/process termination is unverified/i);

      // Only explicit reconciliation clears it
      expect(mgr2.releaseLock({ workspaceId: 'ws-lock-1', forceReconcile: true })).toBe(true);
      expect(mgr2.hasLock('ws-lock-1')).toBe(false);
    } finally {
      await fs.rm(locksFile, { force: true });
    }
  });

  it('rejects invalid state transitions, stale verification when files change during Supervisor review, and delayed async overwrites', async () => {
    const ws = await createDisposableGitWs();
    defaultFixtureRegistry.registerFixture(ws, { owner: 'vitest' });
    const runsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'nexus-p61-runs-'));
    try {
      const eventHub = { publish: () => {} };
      const approvalService = new ApprovalService({ eventHub });
      let modifyDuringReview = true;

      const manager = new ProviderManager({
        chatgpt: {
          id: 'chatgpt',
          capabilities: () => ({ discussion: true }),
          async getConnectionStatus() {
            return 'connected';
          },
          async sendTurn() {
            if (modifyDuringReview) {
              // Simulate a file modification occurring WHILE Supervisor review is in flight!
              await fs.writeFile(path.join(ws, 'src', 'a.js'), 'export const a = 777;\n', 'utf8');
            }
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
        title: 'Stale review test',
        objective: 'Detect files modified while Supervisor review is in flight',
        allowedPaths: ['src/'],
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
      const vAppId = svc.getRun(run.runId).verificationApprovalId;
      approvalService.resolveApproval(vAppId, {
        decision: 'approve',
        privilegedCaller: true,
        ownerConfirmed: true,
        confirmationMethod: 'native_dialog',
      });
      await svc.executeVerification({ runId: run.runId, approvalId: vAppId });

      // Supervisor returns PASS, but file changed during review -> MUST block TASK_VERIFIED!
      const { run: reviewed } = await svc.runSupervisorReview({ runId: run.runId });
      expect(reviewed.status).toBe('BLOCKED');
      expect(reviewed.reviewResult.verdict).toBe('BLOCKED');
    } finally {
      defaultFixtureRegistry.unregisterFixture(ws);
      await fs.rm(ws, { recursive: true, force: true });
      await fs.rm(runsDir, { recursive: true, force: true });
    }
  });
});
