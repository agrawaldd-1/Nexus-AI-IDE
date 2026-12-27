import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { afterEach, describe, expect, it } from 'vitest';
import { NexusDatabase } from '../../packages/core/persistence/database.js';
import { runMigrations } from '../../packages/core/persistence/migrations.js';
import { ExecutionPolicyService } from '../../packages/core/permissions/execution-policy-service.js';
import { CheckpointService } from '../../packages/core/checkpoints/checkpoint-service.js';
import { getSecurityAuditStatus } from '../../packages/core/security/security-audit-service.js';
import { startServer } from '../../packages/server/server.js';

const tempDirs = [];

function makeTempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // Ignore Windows cleanup locks.
    }
  }
});

describe('Phase 10–14 Beta Acceptance Hardening', () => {
  it('enforces execution policy scope, forbidden paths, allowed commands, expiry, and all durable budgets', () => {
    const root = makeTempDir('nexus-pol-');
    const db = new NexusDatabase(path.join(root, 'nexus.db'));
    runMigrations(db);
    const policySvc = new ExecutionPolicyService(db);

    const pol = policySvc.approvePolicy({
      projectId: 'proj-1',
      planRevision: 1,
      allowedPaths: ['src'],
      forbiddenPaths: ['.env', 'src/secrets'],
      allowedCommands: ['node-test'],
      maxTotalTasks: 2,
      maxCorrections: 1,
      maxAgentTurns: 3,
      maxRunDurationMs: 5000,
      privilegedCaller: true,
      ownerConfirmed: true,
    });
    expect(pol.ownerApproved).toBe(true);

    // Scope & forbidden path checks
    expect(() =>
      policySvc.assertTaskAndCommandsAllowed('proj-1', 1, { allowedPaths: ['src/app.js'], verificationCommands: ['node-test'] }),
    ).not.toThrow();

    expect(() =>
      policySvc.assertTaskAndCommandsAllowed('proj-1', 1, { allowedPaths: ['docs/readme.md'] }),
    ).toThrow(/outside Execution Policy allowedPaths/);

    expect(() =>
      policySvc.assertTaskAndCommandsAllowed('proj-1', 1, { allowedPaths: ['src/secrets/key.js'] }),
    ).toThrow(/forbidden by Execution Policy/);

    expect(() =>
      policySvc.assertTaskAndCommandsAllowed('proj-1', 1, { verificationCommands: ['npm-install'] }),
    ).toThrow(/not allowed by Execution Policy/);

    // Turn budget exhaustion
    policySvc.recordUsage('proj-1', { turnsDelta: 3 });
    expect(() => policySvc.assertWithinBudget('proj-1')).toThrow(/turn budget exhausted/);

    // Time budget exhaustion on fresh project
    policySvc.approvePolicy({
      projectId: 'proj-2',
      planRevision: 1,
      maxRunDurationMs: 100,
      privilegedCaller: true,
      ownerConfirmed: true,
    });
    policySvc.recordUsage('proj-2', { elapsedDeltaMs: 150 });
    expect(() => policySvc.assertWithinBudget('proj-2')).toThrow(/time budget exhausted/);

    // Expiry check
    policySvc.approvePolicy({
      projectId: 'proj-3',
      planRevision: 1,
      ttlMs: -1000,
      privilegedCaller: true,
      ownerConfirmed: true,
    });
    expect(() => policySvc.assertWithinBudget('proj-3')).toThrow(/expired/);

    db.close();
  });

  it('never classifies real-project execution as verified from Docker availability alone', () => {
    const audit = getSecurityAuditStatus();
    expect(audit.realProjectAutonomousExecution).toBe('BLOCKED_ISOLATION_UNAVAILABLE');
    expect(audit.containerIsolation.verified).toBe(false);
    expect(audit.containerIsolation.available).toBe(false);
  });

  it('binds checkpoints to project and canonical workspace, verifies snapshot integrity, and honors workspace locks', () => {
    const root = makeTempDir('nexus-chk-');
    const wsA = path.join(root, 'wsA');
    const wsB = path.join(root, 'wsB');
    fs.mkdirSync(wsA, { recursive: true });
    fs.mkdirSync(wsB, { recursive: true });
    fs.writeFileSync(path.join(wsA, 'app.js'), 'export const v = 1;\n');

    const db = new NexusDatabase(path.join(root, 'nexus.db'));
    runMigrations(db);
    const chkSvc = new CheckpointService({ db, snapshotRoot: path.join(root, 'snaps') });

    const chk = chkSvc.createCheckpoint({
      projectId: 'proj-A',
      workspaceRoot: wsA,
      label: 'initial',
    });

    // Cross-project or cross-workspace mismatch rejected
    expect(() =>
      chkSvc.previewRestore(chk.checkpointId, { projectId: 'proj-B', workspaceRoot: wsA }),
    ).toThrow(/belongs to project/);

    expect(() =>
      chkSvc.previewRestore(chk.checkpointId, { projectId: 'proj-A', workspaceRoot: wsB }),
    ).toThrow(/bound to workspace/);

    // Workspace lock blocks restore
    const realWsA = fs.realpathSync(wsA);
    db.prepare(
      'INSERT INTO workspace_locks (workspace_id, workspace_path, run_id, task_id, owner_token, status, acquired_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    ).run('ws-a', realWsA, 'run-active-1', 't-1', 'tok-1', 'ACTIVE', new Date().toISOString());

    expect(() =>
      chkSvc.applyRestore(chk.checkpointId, {
        projectId: 'proj-A',
        workspaceRoot: wsA,
        privilegedCaller: true,
        ownerConfirmed: true,
      }),
    ).toThrow(/workspace is locked/);

    db.prepare('DELETE FROM workspace_locks WHERE workspace_path = ?').run(realWsA);

    // Tampered snapshot fails integrity verification
    const snapFile = path.join(root, 'snaps', chk.checkpointId, 'app.js');
    fs.writeFileSync(snapFile, 'export const v = 999; // tampered\n');
    expect(() =>
      chkSvc.previewRestore(chk.checkpointId, { projectId: 'proj-A', workspaceRoot: wsA }),
    ).toThrow(/failed integrity verification/);

    db.close();
  });

  it('blocks terminal creation/write mutations via Express API so agents cannot bypass permissions via manual terminal', async () => {
    const srv = await startServer({
      allowedOrigins: ['http://127.0.0.1:5173'],
      dbPath: ':memory:',
      skipLegacyMigration: true,
    });
    try {
      const headers = {
        'x-nexus-auth': srv.authToken,
        'Content-Type': 'application/json',
      };
      const createRes = await fetch(`${srv.baseUrl}/api/terminal/sessions`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ shell: 'cmd' }),
      });
      expect(createRes.status).toBe(404);

      const writeRes = await fetch(`${srv.baseUrl}/api/terminal/sessions/term-1/write`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ data: 'echo pwn\r\n' }),
      });
      expect(writeRes.status).toBe(404);

      // Even /api/security/audit must report BLOCKED_ISOLATION_UNAVAILABLE
      const auditRes = await fetch(`${srv.baseUrl}/api/security/audit`, { headers });
      expect(auditRes.status).toBe(200);
      const auditBody = await auditRes.json();
      expect(auditBody.realProjectAutonomousExecution).toBe('BLOCKED_ISOLATION_UNAVAILABLE');
    } finally {
      await srv.stop();
      srv.services?.db?.close?.();
    }
  });
});
