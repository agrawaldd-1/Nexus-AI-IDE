import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { UnsupportedCapabilityError } from '../../shared/errors.js';
import { TASK_CONTRACT_VERSION, VerificationResultSchema } from '../../shared/schemas/tasks.js';
import { redactSensitiveText } from '../../shared/security/redaction.js';
import {
  canonicalizeWorkspaceRoot,
  isSecretPath,
  resolvePathInWorkspace,
} from '../../shared/security/workspace-guard.js';

const MAX_EXCERPT_BYTES = 16_384;

/**
 * Resolve an allowlisted verification command into an explicit executable + argv array.
 * Zero arbitrary shell interpolation is permitted.
 * @param {string} commandId
 * @param {object} opts
 * @param {string} opts.workspaceRoot
 * @param {string} [opts.targetFile]
 */
export function resolveApprovedCommand(commandId, { workspaceRoot, targetFile }) {
  const safeRoot = canonicalizeWorkspaceRoot(workspaceRoot);

  switch (commandId) {
    case 'node-test':
      return {
        exe: process.execPath,
        args: ['--test'],
        display: 'node --test',
        cwd: safeRoot,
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
        exe: process.execPath,
        args: ['--test', safeFile],
        display: `node --test ${targetFile}`,
        cwd: safeRoot,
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
        exe: process.execPath,
        args: ['--check', safeFile],
        display: `node --check ${targetFile}`,
        cwd: safeRoot,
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

/**
 * Execute an approved deterministic verification command directly (`shell: false`)
 * and return a validated, redacted VerificationResult.
 * @param {object} params
 */
export async function runApprovedVerification({
  commandId,
  targetFile,
  workspaceRoot,
  taskId = 'poc-task',
  runId = 'poc-run',
  timeoutMs = 60_000,
}) {
  const cmd = resolveApprovedCommand(commandId, { workspaceRoot, targetFile });
  const startedAt = Date.now();

  const outcome = await new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;

    const child = spawn(cmd.exe, cmd.args, {
      cwd: cmd.cwd,
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const timer = setTimeout(() => {
      if (!settled) {
        timedOut = true;
        child.kill();
      }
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
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve({ exitCode: null, timedOut: false, stdout, stderr: `${stderr}\n${err.message}` });
      }
    });
    child.on('close', (code) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve({ exitCode: code, timedOut, stdout, stderr });
      }
    });
  });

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
    passed: outcome.exitCode === 0 && !outcome.timedOut,
    timedOut: outcome.timedOut,
    durationMs,
    stdoutExcerpt,
    stderrExcerpt,
    verifiedAt: new Date().toISOString(),
  });
}
