import crypto from 'node:crypto';
import {
  CONNECTION_STATUS,
  PROVIDER_CONTRACT_VERSION,
  PROVIDER_ROLES,
} from '../../shared/contracts/provider-adapter.js';
import { ProviderError } from '../../shared/errors.js';
import { detectAgyExecutable, getAgyAuthStatus, getAgyVersion } from './binary-detector.js';
import { getAgyUsage, runAgyTask } from './process-runner.js';

/**
 * Google Antigravity adapter wrapping the unmodified official `agy.exe` CLI.
 * Uses headless `stream-json` mode with ephemeral `--settings` and `--sandbox`.
 * Never reads `~/.gemini` credential files and never enables `useG1Credits`.
 */
export class AntigravityAdapter {
  /**
   * @param {object} [opts]
   * @param {string} [opts.overridePath]
   */
  constructor(opts = {}) {
    this.overridePath = opts.overridePath;
    this.exePath = null;
    this.version = null;
    /** @type {Map<string, { pid: number, cancel: () => Promise<object> }>} */
    this.activeRuns = new Map();
    /** @type {Map<string, { projectId: string, workspaceRoot: string, conversationId: string|null }>} */
    this.sessions = new Map();
  }

  capabilities() {
    return {
      provider: 'antigravity',
      contractVersion: PROVIDER_CONTRACT_VERSION,
      isMock: false,
      roles: [PROVIDER_ROLES.DEVELOPER],
      streaming: true,
      structuredOutputs: true,
      readOnlyMode: false,
      cancellation: 'process_tree',
      quotaMetadata: 'available',
      approvalSupport: 'soft_deny',
      notes:
        'Unmodified official agy.exe headless stream-json mode with --sandbox and ephemeral useG1Credits:false. ACP interactive approvals targeted for Phase 6+.',
    };
  }

  async ensureDetected() {
    if (!this.exePath) {
      const found = await detectAgyExecutable({ overridePath: this.overridePath });
      if (!found.found || !found.exePath) {
        throw new ProviderError(
          'Antigravity CLI (agy.exe) not found. Install the official Antigravity CLI and run `agy login`.',
          { provider: 'antigravity', code: 'cli_not_found' },
        );
      }
      this.exePath = found.exePath;
      this.detectionSource = found.source;
    }
    if (!this.version) {
      this.version = await getAgyVersion(this.exePath);
    }
    return { exePath: this.exePath, version: this.version, source: this.detectionSource ?? 'cached' };
  }

  async getConnectionStatus() {
    try {
      const { exePath } = await this.ensureDetected();
      const auth = await getAgyAuthStatus(exePath);
      return auth.signedIn ? CONNECTION_STATUS.CONNECTED : CONNECTION_STATUS.DISCONNECTED;
    } catch {
      return CONNECTION_STATUS.UNAVAILABLE;
    }
  }

  async connect() {
    const { exePath, version, source } = await this.ensureDetected();
    const auth = await getAgyAuthStatus(exePath);
    return {
      exePath,
      version,
      source,
      ...auth,
      guidance: auth.signedIn
        ? 'Already signed in via official Antigravity CLI.'
        : 'Run `agy login` personally in your terminal to authenticate.',
    };
  }

  async disconnect() {
    for (const runId of this.activeRuns.keys()) {
      await this.cancelRun(runId);
    }
    return {
      revokedRemotely: false,
      clearedLocally: false,
      note: 'Google auth is managed inside the official Antigravity runtime. Run `agy logout` directly if you want to sign out.',
    };
  }

  startSession(context = {}) {
    if (!context.workspaceRoot) {
      throw new ProviderError('Antigravity session requires an explicit workspaceRoot.', {
        provider: 'antigravity',
        code: 'missing_workspace_root',
      });
    }
    const sessionId = context.sessionId ?? crypto.randomUUID();
    this.sessions.set(sessionId, {
      projectId: context.projectId ?? 'poc-project',
      workspaceRoot: context.workspaceRoot,
      conversationId: context.conversationId ?? null,
    });
    return { sessionId, provider: 'antigravity' };
  }

  async sendTurn(request, onEvent, abortSignal) {
    const { exePath } = await this.ensureDetected();
    const session = request.sessionId ? this.sessions.get(request.sessionId) : null;
    const workspaceRoot = request.workspaceRoot ?? session?.workspaceRoot;
    if (!workspaceRoot) {
      throw new ProviderError('Antigravity sendTurn requires an explicit workspaceRoot.', {
        provider: 'antigravity',
        code: 'missing_workspace_root',
      });
    }

    const result = await runAgyTask({
      exePath,
      workspaceRoot,
      prompt: request.prompt,
      conversationId: request.conversationId ?? session?.conversationId ?? undefined,
      model: request.model,
      jsonSchemaPath: request.jsonSchemaPath,
      agentMode: request.agentMode ?? 'accept-edits',
      extraAllowRules: request.extraAllowRules,
      extraDenyRules: request.extraDenyRules,
      extraAskRules: request.extraAskRules,
      timeoutMs: request.timeoutMs ?? 180_000,
      projectId: request.projectId ?? session?.projectId ?? 'poc-project',
      taskId: request.taskId ?? 'poc-task',
      runId: request.runId ?? crypto.randomUUID(),
      onEvent,
      abortSignal,
      activeRuns: this.activeRuns,
    });

    if (session && result.conversationId) {
      session.conversationId = result.conversationId;
    }
    return result;
  }

  async cancelRun(runId) {
    const entry = this.activeRuns.get(runId);
    if (!entry) {
      return { canceled: false, terminationVerified: true, reason: 'run_not_active' };
    }
    const res = await entry.cancel();
    return { canceled: true, pid: entry.pid, ...res };
  }

  async getUsage() {
    const { exePath } = await this.ensureDetected();
    return getAgyUsage(exePath);
  }
}
