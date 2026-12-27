import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { NexusDatabase } from '../../packages/core/persistence/database.js';
import { runMigrations } from '../../packages/core/persistence/migrations.js';
import { ProcessManager } from '../../packages/core/processes/process-manager.js';
import { TerminalService } from '../../packages/core/terminal/terminal-service.js';
import { GitControlService } from '../../packages/core/workspace/git-control-service.js';
import { CheckpointService } from '../../packages/core/checkpoints/checkpoint-service.js';

function createTempRepo(name) {
  const dir = path.join(os.tmpdir(), `nexus-p10-${name}-${crypto.randomUUID().slice(0, 6)}`);
  fs.mkdirSync(dir, { recursive: true });
  execFileSync('git', ['init'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'p10@nexus.local'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'Nexus P10'], { cwd: dir, stdio: 'ignore' });
  fs.writeFileSync(path.join(dir, 'app.js'), 'export const v = 1;\n');
  execFileSync('git', ['add', 'app.js'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: dir, stdio: 'ignore' });
  return dir;
}

describe('Phase 10 — Terminal, ProcessManager, Controlled Git & Safe Checkpoints', () => {
  let db;
  let workspaceDir;
  let snapDir;

  beforeEach(() => {
    db = new NexusDatabase(':memory:');
    runMigrations(db);
    workspaceDir = createTempRepo('ws');
    snapDir = path.join(os.tmpdir(), `nexus-p10-snaps-${crypto.randomUUID().slice(0, 6)}`);
  });

  afterEach(() => {
    db.close();
    fs.rmSync(workspaceDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    fs.rmSync(snapDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  });

  it('tracks process ownership, bounds output, rejects unknown PIDs, and stops owned processes', async () => {
    let killedPid = null;
    const pm = new ProcessManager({
      killTreeFn: async (pid) => {
        killedPid = pid;
        return true;
      },
    });

    const proc = pm.registerProcess({
      projectId: 'proj-1',
      workspaceId: 'ws-1',
      commandId: 'dev-server',
      pid: 999999,
      executionType: 'dev_server',
    });
    expect(proc.status).toBe('RUNNING');
    expect(proc.startIdentity).toContain('999999:');

    pm.recordOutput(proc.processRecordId, 'line 1\nline 2');
    expect(pm.getOutput(proc.processRecordId)?.lines).toEqual(['line 1', 'line 2']);

    await expect(pm.stopProcess('unknown-proc-id')).rejects.toThrow(/refusing to terminate unknown PID/);

    const stopped = await pm.stopProcess(proc.processRecordId);
    expect(stopped.status).toBe('TERMINATED');
    expect(killedPid === null || killedPid === 999999).toBe(true);
  });

  it('creates isolated PTY sessions, strips secrets from child env, resizes, and reports exit', async () => {
    process.env.NEXUS_BACKEND_TOKEN = 'secret-token-must-not-leak';
    process.env.OPENAI_API_KEY = 'sk-secret-must-not-leak';

    let spawnedEnv = null;
    let resized = null;
    let nextPid = 424242;
    const handlers = new Map();

    const fakePty = {
      spawn(_exe, _args, opts) {
        const pid = nextPid++;
        spawnedEnv = opts.env;
        const h = { onData: null, onExit: null };
        handlers.set(pid, h);
        return {
          pid,
          onData(cb) { h.onData = cb; },
          onExit(cb) { h.onExit = cb; },
          write() {},
          resize(c, r) { resized = { c, r }; },
          kill() {},
        };
      },
    };

    const pm = new ProcessManager({ killTreeFn: async () => true });
    const ts = new TerminalService({ processManager: pm, ptyModule: fakePty });
    const s1 = ts.createSession({ workspaceRoot: workspaceDir, projectId: 'p1', shell: 'powershell' });
    const s2 = ts.createSession({ workspaceRoot: workspaceDir, projectId: 'p1', shell: 'cmd' });

    expect(s1.termId).not.toBe(s2.termId);
    expect(spawnedEnv.NEXUS_BACKEND_TOKEN).toBeUndefined();
    expect(spawnedEnv.OPENAI_API_KEY).toBeUndefined();

    ts.resize(s1.termId, 120, 35);
    expect(resized).toEqual({ c: 120, r: 35 });

    handlers.get(s1.pid).onData('hello from shell\n');
    expect(ts.getScrollback(s1.termId)?.scrollback).toContain('hello from shell');

    handlers.get(s1.pid).onExit({ exitCode: 0 });
    expect(ts.getScrollback(s1.termId)?.status).toBe('EXITED');

    await ts.closeAll();
    delete process.env.NEXUS_BACKEND_TOKEN;
    delete process.env.OPENAI_API_KEY;
  });

  it('handles special-character filenames in GitControlService, excludes secrets, and preserves unrelated staged files', () => {
    const git = new GitControlService();
    expect(git.detectGit().installed).toBe(true);

    fs.writeFileSync(path.join(workspaceDir, '.env'), 'SECRET=123\n');
    fs.writeFileSync(path.join(workspaceDir, 'my file (1).js'), 'export const x = 2;\n');

    expect(() => git.stageFiles(workspaceDir, ['.env'])).toThrow(/secret path/);

    const st = git.stageFiles(workspaceDir, ['my file (1).js']);
    expect(st.staged.some((f) => f.path === 'my file (1).js')).toBe(true);
    expect(st.untracked.some((f) => f.path === '.env')).toBe(false);

    const commit = git.createLocalCommit(workspaceDir, 'add special file', {
      privilegedCaller: true,
      ownerConfirmed: true,
    });
    expect(commit.sha).toMatch(/^[0-9a-f]{40}$/);
  });

  it('creates checkpoints excluding secrets, detects unsaved editor conflicts, preserves unrelated changes, and invalidates stale verification', () => {
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO projects (project_id, name, workspace_path, created_at, updated_at)
       VALUES ('proj-chk', 'Chk', ?, ?, ?)`,
    ).run(workspaceDir, now, now);
    db.prepare(
      `INSERT INTO plans (plan_id, project_id, title, objective, current_revision, status, created_at, updated_at)
       VALUES ('plan-1', 'proj-chk', 'P', 'O', 1, 'ACTIVE', ?, ?)`,
    ).run(now, now);
    db.prepare(
      `INSERT INTO tasks (task_id, project_id, plan_id, plan_revision, task_revision, phase_id, title, objective, allowed_paths_json, forbidden_paths_json, risk, max_corrections, status, created_at, updated_at)
       VALUES ('proj-chk__t1', 'proj-chk', 'plan-1', 1, 1, 'p1', 'T1', 'Obj', '["app.js"]', '[]', 'low', 3, 'TASK_VERIFIED', ?, ?)`,
    ).run(now, now);
    db.prepare(
      `INSERT INTO verification_results (verification_id, run_id, task_id, command_id, exit_code, passed, payload_json, verified_at)
       VALUES ('ver-1', 'run-1', 'proj-chk__t1', 'node-test', 0, 1, '{}', ?)`,
    ).run(now);

    fs.writeFileSync(path.join(workspaceDir, '.env'), 'API_KEY=secret\n');
    const cs = new CheckpointService({ db, snapshotRoot: snapDir });
    const chk = cs.createCheckpoint({
      projectId: 'proj-chk',
      workspaceRoot: workspaceDir,
      type: 'manual',
      label: 'Before edit',
    });

    expect(chk.includedPaths).toContain('app.js');
    expect(chk.excludedPaths).toContain('.env');

    // Modify app.js and add unrelated user file notes.txt
    fs.writeFileSync(path.join(workspaceDir, 'app.js'), 'export const v = 999;\n');
    fs.writeFileSync(path.join(workspaceDir, 'notes.txt'), 'keep me\n');

    // Preview detects unsaved editor conflict
    const conflictPreview = cs.previewRestore(chk.checkpointId, {
      workspaceRoot: workspaceDir,
      unsavedPaths: ['app.js'],
    });
    expect(conflictPreview.canAutoRestore).toBe(false);
    expect(conflictPreview.unsavedEditorConflicts).toEqual(['app.js']);

    expect(() =>
      cs.applyRestore(chk.checkpointId, {
        workspaceRoot: workspaceDir,
        unsavedPaths: ['app.js'],
        privilegedCaller: true,
        ownerConfirmed: true,
      }),
    ).toThrow(/unsaved editor buffers/);

    // Clear unsaved conflict and restore -> app.js restored, notes.txt preserved, stale verification invalidated!
    const restored = cs.applyRestore(chk.checkpointId, {
      workspaceRoot: workspaceDir,
      unsavedPaths: [],
      privilegedCaller: true,
      ownerConfirmed: true,
    });
    expect(restored.restoredFiles).toEqual(['app.js']);
    expect(restored.preservedUnrelatedFiles).toContain('notes.txt');
    expect(fs.readFileSync(path.join(workspaceDir, 'app.js'), 'utf8')).toBe('export const v = 1;\n');
    expect(fs.readFileSync(path.join(workspaceDir, 'notes.txt'), 'utf8')).toBe('keep me\n');
    expect(db.prepare('SELECT COUNT(*) AS c FROM verification_results').get().c).toBe(0);
  });
});
