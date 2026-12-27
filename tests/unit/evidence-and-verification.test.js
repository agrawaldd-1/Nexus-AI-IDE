import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { runApprovedVerification } from '../../packages/core/verification/command-registry.js';
import { defaultFixtureRegistry } from '../../packages/core/verification/fixture-registry.js';
import {
  collectWorkspaceEvidence,
  createSafeLocalCheckpoint,
} from '../../packages/core/verification/evidence-collector.js';
import { UnsupportedCapabilityError } from '../../packages/shared/errors.js';

function initGitTempRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-ev-test-'));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ type: 'module' }), 'utf8');
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'src', 'base.js'), 'export const x = 1;\n', 'utf8');
  spawnSync('git', ['init'], { cwd: dir, shell: false });
  spawnSync('git', ['config', 'user.name', 'Test'], { cwd: dir, shell: false });
  spawnSync('git', ['config', 'user.email', 'test@local.invalid'], { cwd: dir, shell: false });
  spawnSync('git', ['add', '.'], { cwd: dir, shell: false });
  spawnSync('git', ['commit', '-m', 'init'], { cwd: dir, shell: false });
  defaultFixtureRegistry.registerFixture(dir, { owner: 'vitest', purpose: 'evidence_test' });
  return dir;
}

describe('Approved verification command registry', () => {
  it('runs node-test and reports actual pass/fail exit codes', async () => {
    const dir = initGitTempRepo();
    try {
      fs.mkdirSync(path.join(dir, 'tests'), { recursive: true });
      fs.writeFileSync(
        path.join(dir, 'tests', 'ok.test.js'),
        "import test from 'node:test'; import assert from 'node:assert/strict'; test('ok', () => assert.equal(1, 1));\n",
        'utf8',
      );
      const passRes = await runApprovedVerification({ commandId: 'node-test', workspaceRoot: dir });
      expect(passRes.passed).toBe(true);
      expect(passRes.exitCode).toBe(0);

      fs.writeFileSync(
        path.join(dir, 'tests', 'fail.test.js'),
        "import test from 'node:test'; import assert from 'node:assert/strict'; test('fail', () => assert.equal(1, 2));\n",
        'utf8',
      );
      const failRes = await runApprovedVerification({ commandId: 'node-test', workspaceRoot: dir });
      expect(failRes.passed).toBe(false);
      expect(failRes.exitCode).toBe(1);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects unapproved verification command IDs', async () => {
    const dir = initGitTempRepo();
    try {
      await expect(
        runApprovedVerification({ commandId: 'rm-rf-everything', workspaceRoot: dir }),
      ).rejects.toThrow(UnsupportedCapabilityError);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('Local evidence collector', () => {
  it('captures actual diffs, excludes sensitive files, and flags out-of-scope edits', () => {
    const dir = initGitTempRepo();
    try {
      // Allowed modification
      fs.writeFileSync(path.join(dir, 'src', 'base.js'), 'export const x = 2;\n', 'utf8');
      // Out-of-scope modification
      fs.writeFileSync(path.join(dir, 'outside-scope.txt'), 'oops\n', 'utf8');
      // Sensitive secret file
      fs.writeFileSync(path.join(dir, '.env'), 'SECRET_KEY=super-secret-value\n', 'utf8');

      const ev = collectWorkspaceEvidence({
        workspaceRoot: dir,
        taskSpec: { allowedPaths: ['src/'], forbiddenPaths: ['.env', '.git/'] },
      });

      expect(ev.actualChangedFiles).toContain('src/base.js');
      expect(ev.trackedModifiedFiles).toContain('src/base.js');
      expect(ev.untrackedNewFiles).toContain('outside-scope.txt');
      expect(ev.outOfScopeChangedFiles).toEqual(['outside-scope.txt']);
      expect(ev.excludedSensitiveFiles).toContain('.env');
      expect(ev.actualChangedFiles).not.toContain('.env');
      expect(ev.gitDiff).toContain('export const x = 2;');
      expect(ev.gitDiff).not.toContain('super-secret-value');
      expect(JSON.stringify(ev.fileSnippets)).not.toContain('super-secret-value');

      // Safe local checkpoint stages ONLY non-secret requested files (never .env).
      const cp = createSafeLocalCheckpoint({
        workspaceRoot: dir,
        taskId: 'task-cp-1',
        filesToStage: ['src/base.js', '.env'],
      });
      expect(cp.committed).toBe(true);
      expect(cp.sha).toBeTruthy();
      expect(cp.stagedFiles).toEqual(['src/base.js']);
      const tracked = spawnSync('git', ['ls-files'], { cwd: dir, shell: false, encoding: 'utf8' }).stdout;
      expect(tracked).not.toContain('.env');

      // Refuses checkpoint if unrelated user file is pre-staged without unstaging it.
      fs.writeFileSync(path.join(dir, 'user-staged.txt'), 'keep staged\n', 'utf8');
      spawnSync('git', ['add', 'user-staged.txt'], { cwd: dir, shell: false });
      fs.writeFileSync(path.join(dir, 'src', 'base.js'), 'export const x = 3;\n', 'utf8');
      const blockedCp = createSafeLocalCheckpoint({
        workspaceRoot: dir,
        taskId: 'task-cp-2',
        filesToStage: ['src/base.js'],
      });
      expect(blockedCp.committed).toBe(false);
      expect(blockedCp.reason).toBe('unrelated_staged_changes');
      const stillStaged = spawnSync('git', ['diff', '--cached', '--name-only'], {
        cwd: dir,
        shell: false,
        encoding: 'utf8',
      }).stdout;
      expect(stillStaged).toContain('user-staged.txt');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('handles spaces/Unicode filenames and fails closed when git status fails', () => {
    const dir = initGitTempRepo();
    const nonGit = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-nongit-'));
    try {
      const unicodeFile = 'src/my file café.js';
      fs.writeFileSync(path.join(dir, unicodeFile), 'export const c = 1;\n', 'utf8');
      const ev = collectWorkspaceEvidence({
        workspaceRoot: dir,
        taskSpec: { allowedPaths: ['src/'], forbiddenPaths: ['.env', '.git/'] },
      });
      expect(ev.actualChangedFiles).toContain(unicodeFile);

      expect(() =>
        collectWorkspaceEvidence({
          workspaceRoot: nonGit,
          taskSpec: { allowedPaths: ['src/'], forbiddenPaths: ['.env', '.git/'] },
        }),
      ).toThrow(/fail-closed/i);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
      fs.rmSync(nonGit, { recursive: true, force: true });
    }
  });
});
