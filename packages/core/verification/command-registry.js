import crypto from 'node:crypto';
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
const activeVerificationPids = new Set();

export function getActiveVerificationPids() {
  return [...activeVerificationPids];
}

export async function cancelAllVerifications() {
  const results = [];
  for (const pid of [...activeVerificationPids]) {
    results.push(await killProcessTree(pid));
    activeVerificationPids.delete(pid);
  }
  return results;
}

/**
 * Resolve an allowlisted verification command into an explicit executable + isolated argv array.
 * Zero arbitrary shell interpolation is permitted.
 */
export function resolveApprovedCommand(commandId, { workspaceRoot, targetFile, nodeRuntime }) {
  const safeRoot = canonicalizeWorkspaceRoot(workspaceRoot);
  const runtime = nodeRuntime ?? discoverTrustedNodeRuntime();

  if (!runtime.supportsPermissionModel) {
    throw new ProviderError(
      `Node.js ${runtime.version} lacks --permission isolation. Upgrade Node.js to >= 22.`,
      { provider: 'verification', code: 'verification_isolation_unavailable' },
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
 * (`shell: false`, stripped env, process-tree tracked) and return a validated, redacted VerificationResult.
 */
export async function runApprovedVerification({
  commandId,
  targetFile,
  workspaceRoot,
  taskId = 'poc-task',
  runId = 'poc-run',
  timeoutMs = 60_000,
  abortSignal,
}) {
  const cmd = resolveApprovedCommand(commandId, { workspaceRoot, targetFile });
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
      activeVerificationPids.add(child.pid);
    }

    const terminateTree = async (reasonFlag) => {
      if (settled) return;
      if (reasonFlag === 'timeout') timedOut = true;
      if (reasonFlag === 'cancel') canceled = true;
      if (child.pid) {
        const res = await killProcessTree(child.pid);
        terminationVerified = res.terminationVerified;
        activeVerificationPids.delete(child.pid);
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
      if (child.pid) activeVerificationPids.delete(child.pid);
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
      if (child.pid) activeVerificationPids.delete(child.pid);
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

  if (outcome.canceled && !outcome.terminationVerified) {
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
