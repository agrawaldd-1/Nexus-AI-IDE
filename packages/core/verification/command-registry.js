import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { ProviderError, UnsupportedCapabilityError } from '../../shared/errors.js';
import { TASK_CONTRACT_VERSION, VerificationResultSchema } from '../../shared/schemas/tasks.js';
import { redactSensitiveText } from '../../shared/security/redaction.js';
import {
  canonicalizeWorkspaceRoot,
  isSecretPath,
  resolvePathInWorkspace,
} from '../../shared/security/workspace-guard.js';
import { killProcessTree } from '../../providers/antigravity/process-runner.js';
import { discoverTrustedNodeRuntime } from './node-runtime.js';

const MAX_EXCERPT_BYTES = 16_384;
/** @type {Map<string, Set<number>>} */
const verificationPidsByRun = new Map();

export function getActiveVerificationPids(runId) {
  if (runId) {
    return [...(verificationPidsByRun.get(runId) ?? [])];
  }
  const all = [];
  for (const set of verificationPidsByRun.values()) {
    all.push(...set);
  }
  return all;
}

export async function cancelVerificationForRun(runId) {
  const pids = [...(verificationPidsByRun.get(runId) ?? [])];
  const results = [];
  for (const pid of pids) {
    const res = await killProcessTree(pid);
    results.push(res);
    if (res.terminationVerified) {
      verificationPidsByRun.get(runId)?.delete(pid);
    }
  }
  if ((verificationPidsByRun.get(runId)?.size ?? 0) === 0) {
    verificationPidsByRun.delete(runId);
  }
  return results;
}

export async function cancelAllVerifications() {
  const results = [];
  for (const runId of [...verificationPidsByRun.keys()]) {
    results.push(...(await cancelVerificationForRun(runId)));
  }
  return results;
}

/**
 * Determine whether a workspace is an approved disposable fixture directory.
 * Because Node.js `--permission` alone does not isolate network sockets or CPU/memory cgroups,
 * untrusted real user repositories are blocked until an OS/container sandbox is available.
 */
export function isDisposableFixtureWorkspace(workspaceRoot) {
  const resolved = path.resolve(workspaceRoot).toLowerCase();
  const pocBase = path
    .join(process.env.LOCALAPPDATA || os.homedir(), 'NexusAIIDE', 'poc-workspaces')
    .toLowerCase();
  const tmpBase = path.resolve(os.tmpdir()).toLowerCase();

  if (resolved.startsWith(pocBase + path.sep) || resolved === pocBase) {
    return true;
  }
  if (
    resolved.startsWith(tmpBase + path.sep) &&
    path.basename(resolved).startsWith('nexus-')
  ) {
    return true;
  }
  if (fs.existsSync(path.join(workspaceRoot, '.nexus-disposable-fixture'))) {
    return true;
  }
  return false;
}

/**
 * Resolve an allowlisted verification command into an explicit executable + isolated argv array.
 * Zero arbitrary shell interpolation is permitted.
 */
export function resolveApprovedCommand(
  commandId,
  { workspaceRoot, targetFile, nodeRuntime, allowNonDisposableOverride = false },
) {
  const safeRoot = canonicalizeWorkspaceRoot(workspaceRoot);
  const runtime = nodeRuntime ?? discoverTrustedNodeRuntime();

  if (!runtime.supportsPermissionModel) {
    throw new ProviderError(
      `Node.js ${runtime.version} lacks --permission isolation. Upgrade Node.js to >= 22.`,
      { provider: 'verification', code: 'verification_isolation_unavailable' },
    );
  }

  if (!allowNonDisposableOverride && !isDisposableFixtureWorkspace(safeRoot)) {
    throw new ProviderError(
      'Verification blocked: OS/container sandbox is unavailable and Node.js --permission alone is insufficient for real user repositories. Use an approved disposable fixture workspace.',
      { provider: 'verification', code: 'verification_isolation_insufficient' },
    );
  }

  const isolationFlags = [
    '--permission',
    `--allow-fs-read=${safeRoot}`,
    `--allow-fs-write=${safeRoot}`,
  ];

  switch (commandId) {
    case 'node-test':
      return {
        exe: runtime.exe,
        args: [...isolationFlags, '--test', '--test-isolation=none'],
        display: 'node --permission --test --test-isolation=none',
        cwd: safeRoot,
        runtimeVersion: runtime.version,
      };
    case 'node-test-file': {
      if (!targetFile) {
        throw new UnsupportedCapabilityError('node-test-file requires targetFile.', {
          provider: 'verification',
          code: 'missing_target_file',
        });
      }
      if (isSecretPath(targetFile)) {
        throw new UnsupportedCapabilityError('Target file matches sensitive deny-list.', {
          provider: 'verification',
          code: 'forbidden_target_file',
        });
      }
      const safeFile = resolvePathInWorkspace(safeRoot, targetFile);
      return {
        exe: runtime.exe,
        args: [...isolationFlags, '--test', '--test-isolation=none', safeFile],
        display: `node --permission --test --test-isolation=none ${targetFile}`,
        cwd: safeRoot,
        runtimeVersion: runtime.version,
      };
    }
    case 'node-syntax-check': {
      if (!targetFile) {
        throw new UnsupportedCapabilityError('node-syntax-check requires targetFile.', {
          provider: 'verification',
          code: 'missing_target_file',
        });
      }
      if (isSecretPath(targetFile)) {
        throw new UnsupportedCapabilityError('Target file matches sensitive deny-list.', {
          provider: 'verification',
          code: 'forbidden_target_file',
        });
      }
      const safeFile = resolvePathInWorkspace(safeRoot, targetFile);
      return {
        exe: runtime.exe,
        args: [...isolationFlags, '--check', safeFile],
        display: `node --permission --check ${targetFile}`,
        cwd: safeRoot,
        runtimeVersion: runtime.version,
      };
    }
    default:
      throw new UnsupportedCapabilityError(
        `Verification commandId "${commandId}" is not in the approved command registry.`,
        { provider: 'verification', code: 'unapproved_command' },
      );
  }
}

export const APPROVED_COMMAND_IDS = Object.freeze([
  'node-test',
  'node-test-file',
  'node-syntax-check',
]);

function buildMinimalIsolatedEnv(exePath) {
  return {
    PATH: path.dirname(exePath),
    ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
    NODE_NO_WARNINGS: '1',
  };
}

/**
 * Execute an approved deterministic verification command in an isolated Node.js --permission boundary
 * (`shell: false`, stripped env, per-run process-tree tracked) and return a validated, redacted VerificationResult.
 */
export async function runApprovedVerification({
  commandId,
  targetFile,
  workspaceRoot,
  taskId = 'poc-task',
  runId = 'poc-run',
  timeoutMs = 60_000,
  abortSignal,
  allowNonDisposableOverride = false,
}) {
  const cmd = resolveApprovedCommand(commandId, {
    workspaceRoot,
    targetFile,
    allowNonDisposableOverride,
  });
  const startedAt = Date.now();

  const outcome = await new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let canceled = false;
    let settled = false;
    let terminationVerified = true;

    const child = spawn(cmd.exe, cmd.args, {
      cwd: cmd.cwd,
      env: buildMinimalIsolatedEnv(cmd.exe),
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    if (child.pid) {
      if (!verificationPidsByRun.has(runId)) {
        verificationPidsByRun.set(runId, new Set());
      }
      verificationPidsByRun.get(runId).add(child.pid);
    }

    const terminateTree = async (reasonFlag) => {
      if (settled) return;
      if (reasonFlag === 'timeout') timedOut = true;
      if (reasonFlag === 'cancel') canceled = true;
      if (child.pid) {
        const res = await killProcessTree(child.pid);
        terminationVerified = res.terminationVerified;
        if (res.terminationVerified) {
          verificationPidsByRun.get(runId)?.delete(child.pid);
          if ((verificationPidsByRun.get(runId)?.size ?? 0) === 0) {
            verificationPidsByRun.delete(runId);
          }
        }
      }
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        abortSignal?.removeEventListener('abort', onAbort);
        resolve({
          exitCode: null,
          timedOut,
          canceled,
          terminationVerified,
          stdout,
          stderr,
        });
      }
    };

    const onAbort = () => {
      void terminateTree('cancel');
    };
    if (abortSignal) {
      if (abortSignal.aborted) {
        void terminateTree('cancel');
        return;
      }
      abortSignal.addEventListener('abort', onAbort, { once: true });
    }

    const timer = setTimeout(() => {
      void terminateTree('timeout');
    }, timeoutMs);

    child.stdout.on('data', (chunk) => {
      if (stdout.length < MAX_EXCERPT_BYTES * 2) {
        stdout += chunk.toString('utf8');
      }
    });
    child.stderr.on('data', (chunk) => {
      if (stderr.length < MAX_EXCERPT_BYTES * 2) {
        stderr += chunk.toString('utf8');
      }
    });
    child.on('error', (err) => {
      if (child.pid) verificationPidsByRun.get(runId)?.delete(child.pid);
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        abortSignal?.removeEventListener('abort', onAbort);
        resolve({
          exitCode: null,
          timedOut: false,
          canceled: false,
          terminationVerified: true,
          stdout,
          stderr: `${stderr}\n${err.message}`,
        });
      }
    });
    child.on('close', (code) => {
      if (child.pid) verificationPidsByRun.get(runId)?.delete(child.pid);
      if ((verificationPidsByRun.get(runId)?.size ?? 0) === 0) {
        verificationPidsByRun.delete(runId);
      }
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        abortSignal?.removeEventListener('abort', onAbort);
        resolve({
          exitCode: code,
          timedOut,
          canceled,
          terminationVerified,
          stdout,
          stderr,
        });
      }
    });
  });

  if ((outcome.canceled || outcome.timedOut) && !outcome.terminationVerified) {
    throw new ProviderError(
      'Verification process-tree termination could not be verified. Run marked blocked.',
      { provider: 'verification', code: 'termination_unverified' },
    );
  }

  const durationMs = Date.now() - startedAt;
  const stdoutExcerpt = redactSensitiveText(outcome.stdout.slice(0, MAX_EXCERPT_BYTES));
  const stderrExcerpt = redactSensitiveText(outcome.stderr.slice(0, MAX_EXCERPT_BYTES));

  return VerificationResultSchema.parse({
    schemaVersion: TASK_CONTRACT_VERSION,
    verificationId: crypto.randomUUID(),
    taskId,
    runId,
    commandId,
    commandDisplay: cmd.display,
    cwd: cmd.cwd,
    exitCode: outcome.exitCode,
    passed: outcome.exitCode === 0 && !outcome.timedOut && !outcome.canceled,
    timedOut: outcome.timedOut,
    durationMs,
    stdoutExcerpt,
    stderrExcerpt,
    verifiedAt: new Date().toISOString(),
  });
}
