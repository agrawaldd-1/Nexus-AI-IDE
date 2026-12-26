import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import {
  AuthError,
  ProviderError,
  QuotaExceededError,
  TimeoutError,
} from '../../shared/errors.js';
import { NORMALIZED_EVENT_TYPES } from '../../shared/contracts/provider-adapter.js';
import { createNormalizedEvent, TurnResultSchema } from '../../shared/schemas/events.js';
import { redactObject, redactSensitiveText } from '../../shared/security/redaction.js';
import { canonicalizeWorkspaceRoot } from '../../shared/security/workspace-guard.js';
import { createAgyStreamParser } from './stream-parser.js';

export const DEFAULT_DENY_RULES = Object.freeze([
  'command(regex:git push.*)',
  'command(regex:rm -rf.*)',
  'command(regex:Remove-Item.*-Recurse.*)',
]);

/**
 * Build schema-valid ephemeral Antigravity CLI settings.
 * Hard-enforces: no AI credit overages (`useG1Credits: false`), terminal sandbox on,
 * non-workspace access off, and no `always-proceed` unrestricted preset.
 * @param {object} [opts]
 * @param {'accept-edits'|'plan'|''} [opts.agentMode]
 * @param {string[]} [opts.extraAllowRules]
 * @param {string[]} [opts.extraDenyRules]
 * @param {string[]} [opts.extraAskRules]
 */
export function buildEphemeralSettings(opts = {}) {
  const allowedModes = new Set(['accept-edits', 'plan', '']);
  const agentMode = opts.agentMode ?? 'accept-edits';
  if (!allowedModes.has(agentMode)) {
    throw new ProviderError(
      `Unsupported/unrestricted agentMode "${agentMode}" rejected. Allowed: accept-edits, plan, or "".`,
      { provider: 'antigravity', code: 'unsafe_agent_mode' },
    );
  }

  const deny = [...DEFAULT_DENY_RULES];
  if (process.env.LOCALAPPDATA) {
    const authStorePath = path.resolve(process.env.LOCALAPPDATA, 'NexusAIIDE', 'poc-auth');
    deny.push(`read_file(${authStorePath})`);
    deny.push(`write_file(${authStorePath})`);
  }
  deny.push(...(opts.extraDenyRules ?? []));
  const allow = [...(opts.extraAllowRules ?? [])];
  const ask = [...(opts.extraAskRules ?? [])];

  /** @type {Record<string, any>} */
  const settings = {
    agentMode,
    toolPermission: 'proceed-in-sandbox',
    enableTerminalSandbox: true,
    allowNonWorkspaceAccess: false,
    useG1Credits: false,
    permissions: {
      deny,
      ...(allow.length > 0 ? { allow } : {}),
      ...(ask.length > 0 ? { ask } : {}),
    },
  };

  return settings;
}

/**
 * Build explicit argument vector for `agy.exe` without shell interpolation.
 * Never passes `-c`/`--continue` or `--dangerously-skip-permissions`.
 * @param {object} params
 */
export function buildAgyArgs({
  prompt,
  settingsPath,
  timeoutSec = 300,
  conversationId,
  model,
  jsonSchemaPath,
}) {
  if (typeof prompt !== 'string' || prompt.trim().length === 0) {
    throw new ProviderError('Antigravity prompt must be a non-empty string.', {
      provider: 'antigravity',
      code: 'invalid_prompt',
    });
  }
  const args = [
    '-p',
    prompt,
    '--output-format',
    'stream-json',
    '--sandbox',
    '--settings',
    settingsPath,
    '--print-timeout',
    `${Math.max(1, Math.floor(timeoutSec))}s`,
  ];
  if (conversationId) {
    args.push('--conversation', conversationId);
  }
  if (model) {
    args.push('--model', model);
  }
  if (jsonSchemaPath) {
    args.push('--json-schema', jsonSchemaPath);
  }
  return args;
}

/**
 * Check whether a PID is still running on Windows via tasklist.exe.
 * @param {number} pid
 * @returns {Promise<boolean>}
 */
export function isProcessRunning(pid) {
  return new Promise((resolve) => {
    if (!Number.isInteger(pid) || pid <= 0) {
      resolve(false);
      return;
    }
    const child = spawn(
      process.platform === 'win32' ? 'tasklist.exe' : 'ps',
      process.platform === 'win32'
        ? ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH']
        : ['-p', String(pid)],
      { shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] },
    );
    const out = [];
    child.stdout.on('data', (d) => out.push(d));
    child.on('error', () => resolve(false));
    child.on('close', (code) => {
      if (process.platform === 'win32') {
        const text = Buffer.concat(out).toString('utf8');
        resolve(text.includes(`"${pid}"`));
      } else {
        resolve(code === 0);
      }
    });
  });
}

/**
 * Terminate a Nexus-spawned Windows process tree (`taskkill.exe /PID <pid> /T /F`)
 * and verify the root PID has exited.
 * @param {number} pid
 * @returns {Promise<{ attempted: boolean, terminationVerified: boolean, error: string|null }>}
 */
export async function killProcessTree(pid) {
  if (!Number.isInteger(pid) || pid <= 0) {
    return { attempted: false, terminationVerified: true, error: null };
  }

  if (process.platform !== 'win32') {
    try {
      process.kill(pid, 'SIGTERM');
    } catch {
      // Already exited.
    }
    await new Promise((r) => setTimeout(r, 300));
    const alive = await isProcessRunning(pid);
    return { attempted: true, terminationVerified: !alive, error: alive ? 'Process still running' : null };
  }

  const killResult = await new Promise((resolve) => {
    const killer = spawn('taskkill.exe', ['/PID', String(pid), '/T', '/F'], {
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const err = [];
    killer.stderr.on('data', (d) => err.push(d));
    killer.on('error', (e) => resolve({ code: -1, stderr: e.message }));
    killer.on('close', (code) =>
      resolve({ code, stderr: Buffer.concat(err).toString('utf8').trim() }),
    );
  });

  // Poll briefly for OS process-table cleanup.
  for (let i = 0; i < 6; i++) {
    const alive = await isProcessRunning(pid);
    if (!alive) {
      return { attempted: true, terminationVerified: true, error: null };
    }
    await new Promise((r) => setTimeout(r, 300));
  }

  return {
    attempted: true,
    terminationVerified: false,
    error: killResult.stderr || `PID ${pid} still alive after taskkill.`,
  };
}

/**
 * Query Antigravity quota usage via `agy usage --json`.
 * Never parses credential files and never fabricates numbers.
 * @param {string} exePath
 */
export async function getAgyUsage(exePath) {
  return new Promise((resolve) => {
    const child = spawn(exePath, ['usage', '--json'], {
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const out = [];
    const err = [];
    const timer = setTimeout(() => {
      child.kill();
      resolve({
        status: 'unavailable',
        provider: 'antigravity',
        source: 'agy_usage_json',
        note: 'Timed out querying agy usage --json.',
        observedAt: new Date().toISOString(),
      });
    }, 15_000);

    child.stdout.on('data', (d) => out.push(d));
    child.stderr.on('data', (d) => err.push(d));
    child.on('error', (e) => {
      clearTimeout(timer);
      resolve({
        status: 'unavailable',
        provider: 'antigravity',
        source: 'agy_usage_json',
        note: redactSensitiveText(e.message),
        observedAt: new Date().toISOString(),
      });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      const stdoutText = Buffer.concat(out).toString('utf8').trim();
      const stderrText = Buffer.concat(err).toString('utf8').trim();
      if (code !== 0) {
        resolve({
          status: 'unavailable',
          provider: 'antigravity',
          source: 'agy_usage_json',
          note: redactSensitiveText(`agy usage exited ${code}: ${stderrText || stdoutText}`),
          observedAt: new Date().toISOString(),
        });
        return;
      }

      try {
        const parsed = JSON.parse(stdoutText);
        const safe = redactObject(parsed);
        const limits = Array.isArray(safe)
          ? safe
          : Array.isArray(safe?.limits)
            ? safe.limits
            : Array.isArray(safe?.quotas)
              ? safe.quotas
              : safe && typeof safe === 'object'
                ? [safe]
                : [];
        resolve({
          status: 'available',
          provider: 'antigravity',
          source: 'agy_usage_json',
          limits,
          observedAt: new Date().toISOString(),
        });
      } catch {
        resolve({
          status: 'unknown',
          provider: 'antigravity',
          source: 'agy_usage_json',
          note: redactSensitiveText(`Non-JSON output from agy usage --json: ${stdoutText.slice(0, 300)}`),
          observedAt: new Date().toISOString(),
        });
      }
    });
  });
}

/**
 * Execute one bounded headless Antigravity CLI task safely inside a validated workspace.
 * @param {object} params
 */
export async function runAgyTask({
  exePath,
  workspaceRoot,
  prompt,
  conversationId,
  model,
  jsonSchemaPath,
  agentMode = 'accept-edits',
  extraAllowRules = [],
  extraDenyRules = [],
  extraAskRules = [],
  timeoutMs = 180_000,
  projectId = 'poc-project',
  taskId = 'poc-task',
  runId = crypto.randomUUID(),
  onEvent,
  abortSignal,
  activeRuns,
}) {
  const safeRoot = canonicalizeWorkspaceRoot(workspaceRoot);
  const settings = buildEphemeralSettings({
    agentMode,
    extraAllowRules,
    extraDenyRules,
    extraAskRules,
  });

  const settingsPath = path.join(os.tmpdir(), `nexus-agy-settings-${crypto.randomUUID()}.json`);
  fs.writeFileSync(settingsPath, JSON.stringify(settings, null, 2), { encoding: 'utf8', mode: 0o600 });

  const parser = createAgyStreamParser({ projectId, taskId, runId, onEvent });
  const timeoutSec = Math.max(5, Math.ceil(timeoutMs / 1000));
  const args = buildAgyArgs({
    prompt,
    settingsPath,
    timeoutSec,
    conversationId,
    model,
    jsonSchemaPath,
  });

  const emit = (type, payload = {}) => {
    onEvent?.(
      createNormalizedEvent({
        projectId,
        taskId,
        runId,
        source: 'antigravity',
        type,
        payload,
      }),
    );
  };

  let canceled = false;
  let timedOut = false;
  let terminationVerified = null;
  let stderrRaw = '';
  let child;

  try {
    const exitCode = await new Promise((resolve, reject) => {
      child = spawn(exePath, args, {
        cwd: safeRoot,
        shell: false,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      if (activeRuns) {
        activeRuns.set(runId, {
          pid: child.pid,
          cancel: async () => {
            canceled = true;
            const res = await killProcessTree(child.pid);
            terminationVerified = res.terminationVerified;
            return res;
          },
        });
      }

      const hardTimer = setTimeout(async () => {
        timedOut = true;
        const res = await killProcessTree(child.pid);
        terminationVerified = res.terminationVerified;
      }, timeoutMs + 5_000);

      const onAbort = async () => {
        canceled = true;
        const res = await killProcessTree(child.pid);
        terminationVerified = res.terminationVerified;
      };
      abortSignal?.addEventListener('abort', onAbort, { once: true });

      child.stdout.on('data', (chunk) => parser.pushStdout(chunk.toString('utf8')));
      child.stderr.on('data', (chunk) => {
        const text = chunk.toString('utf8');
        stderrRaw += text;
        parser.pushStderr(text);
      });
      child.on('error', (err) => {
        clearTimeout(hardTimer);
        abortSignal?.removeEventListener('abort', onAbort);
        reject(err);
      });
      child.on('close', (code) => {
        clearTimeout(hardTimer);
        abortSignal?.removeEventListener('abort', onAbort);
        if (terminationVerified === null) {
          terminationVerified = true;
        }
        resolve(code);
      });
    });

    parser.flush();
    const state = parser.getState();

    if (canceled) {
      emit(NORMALIZED_EVENT_TYPES.TURN_CANCELED, {
        pid: child?.pid ?? null,
        terminationVerified,
      });
      return TurnResultSchema.parse({
        runId,
        conversationId: state.conversationId,
        status: 'canceled',
        text: state.text,
        softDenied: state.softDenied,
        softDenyReasons: state.softDenyReasons,
        usage: null,
        warnings: state.warnings,
        malformedLineCount: state.malformedLineCount,
        terminationVerified,
        error: { code: 'canceled', message: 'Antigravity task was canceled.' },
        metadata: { exitCode, pid: child?.pid ?? null, init: state.init, toolCalls: state.toolCalls },
      });
    }

    if (timedOut) {
      const err = new TimeoutError(`Antigravity task timed out after ${timeoutMs}ms.`, {
        provider: 'antigravity',
      }).toSafeJSON();
      emit(NORMALIZED_EVENT_TYPES.TURN_FAILED, { error: err });
      return TurnResultSchema.parse({
        runId,
        conversationId: state.conversationId,
        status: 'timeout',
        text: state.text,
        softDenied: state.softDenied,
        softDenyReasons: state.softDenyReasons,
        usage: null,
        warnings: state.warnings,
        malformedLineCount: state.malformedLineCount,
        terminationVerified,
        error: err,
        metadata: { exitCode, pid: child?.pid ?? null, init: state.init, toolCalls: state.toolCalls },
      });
    }

    if (state.authRequired) {
      const err = new AuthError('Antigravity CLI requires authentication. Run `agy login` personally.', {
        provider: 'antigravity',
      }).toSafeJSON();
      emit(NORMALIZED_EVENT_TYPES.TURN_FAILED, { error: err });
      return TurnResultSchema.parse({
        runId,
        conversationId: state.conversationId,
        status: 'failed',
        text: state.text,
        softDenied: state.softDenied,
        softDenyReasons: state.softDenyReasons,
        usage: null,
        warnings: state.warnings,
        malformedLineCount: state.malformedLineCount,
        terminationVerified,
        error: err,
        metadata: { exitCode, init: state.init, toolCalls: state.toolCalls },
      });
    }

    if (state.quotaExhausted) {
      const err = new QuotaExceededError('Antigravity CLI quota exhausted. Paid overages remain disabled.', {
        provider: 'antigravity',
        code: 'quota_exhausted',
      }).toSafeJSON();
      emit(NORMALIZED_EVENT_TYPES.TURN_FAILED, { error: err });
      return TurnResultSchema.parse({
        runId,
        conversationId: state.conversationId,
        status: 'failed',
        text: state.text,
        softDenied: state.softDenied,
        softDenyReasons: state.softDenyReasons,
        usage: null,
        warnings: state.warnings,
        malformedLineCount: state.malformedLineCount,
        terminationVerified,
        error: err,
        metadata: { exitCode, init: state.init, toolCalls: state.toolCalls },
      });
    }

    const cliStatus = state.result?.status ?? (exitCode === 0 ? 'SUCCESS' : 'ERROR');
    const usageSnapshot = state.result?.usage
      ? {
          status: 'available',
          provider: 'antigravity',
          source: 'cli_stream_json_result',
          tokens: state.result.usage,
          observedAt: new Date().toISOString(),
        }
      : null;

    if (state.softDenied) {
      emit(NORMALIZED_EVENT_TYPES.WARNING, {
        kind: 'soft_denied',
        reasons: state.softDenyReasons,
      });
      return TurnResultSchema.parse({
        runId,
        conversationId: state.conversationId,
        status: 'soft_denied',
        text: state.text,
        softDenied: true,
        softDenyReasons: state.softDenyReasons,
        usage: usageSnapshot,
        warnings: state.warnings,
        malformedLineCount: state.malformedLineCount,
        terminationVerified,
        error: {
          code: 'soft_denied',
          message: 'One or more tool actions were soft-denied in headless mode.',
          details: { reasons: state.softDenyReasons },
        },
        metadata: {
          exitCode,
          cliStatus,
          init: state.init,
          toolCalls: state.toolCalls,
          stderrSnippet: redactSensitiveText(stderrRaw.slice(0, 1000)),
        },
      });
    }

    if (exitCode !== 0 || cliStatus !== 'SUCCESS') {
      const err = new ProviderError(
        state.result?.error ?? `Antigravity run failed (exit ${exitCode}, status ${cliStatus}).`,
        {
          provider: 'antigravity',
          code: cliStatus.toLowerCase(),
        },
      ).toSafeJSON();
      emit(NORMALIZED_EVENT_TYPES.TURN_FAILED, { error: err });
      return TurnResultSchema.parse({
        runId,
        conversationId: state.conversationId,
        status: cliStatus === 'CANCELED' ? 'canceled' : cliStatus === 'INTERRUPTED' ? 'interrupted' : 'failed',
        text: state.text,
        softDenied: false,
        softDenyReasons: [],
        usage: usageSnapshot,
        warnings: state.warnings,
        malformedLineCount: state.malformedLineCount,
        terminationVerified,
        error: err,
        metadata: {
          exitCode,
          cliStatus,
          init: state.init,
          toolCalls: state.toolCalls,
          stderrSnippet: redactSensitiveText(stderrRaw.slice(0, 1000)),
        },
      });
    }

    emit(NORMALIZED_EVENT_TYPES.AGENT_MESSAGE, { text: redactSensitiveText(state.text) });
    emit(NORMALIZED_EVENT_TYPES.TURN_COMPLETED, {
      conversationId: state.conversationId,
      cliStatus,
      durationSeconds: state.result?.duration_seconds ?? null,
    });

    return TurnResultSchema.parse({
      runId,
      conversationId: state.conversationId,
      status: 'completed',
      text: state.text,
      softDenied: false,
      softDenyReasons: [],
      usage: usageSnapshot,
      warnings: state.warnings,
      malformedLineCount: state.malformedLineCount,
      terminationVerified,
      error: null,
      metadata: {
        exitCode,
        cliStatus,
        init: state.init,
        toolCalls: state.toolCalls,
        stderrSnippet: redactSensitiveText(stderrRaw.slice(0, 1000)),
      },
    });
  } finally {
    if (activeRuns) {
      activeRuns.delete(runId);
    }
    try {
      if (fs.existsSync(settingsPath)) fs.unlinkSync(settingsPath);
    } catch {
      // Best-effort cleanup of ephemeral settings file.
    }
  }
}
