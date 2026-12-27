import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { UnsupportedCapabilityError } from '../../shared/errors.js';

const execFileAsync = promisify(execFile);

/**
 * Phase 13 Claude Supervisor / Independent Reviewer Adapter.
 * Performs genuine runtime discovery of an official installed Claude Code CLI.
 * Never extracts browser cookies, never bypasses subscription limits,
 * and never enables chargeable Anthropic API calls without explicit owner authorization.
 */
export class ClaudeSupervisorAdapter {
  constructor(opts = {}) {
    this.execFile = opts.execFile ?? execFileAsync;
    this.detectedPath = null;
  }

  capabilities() {
    return {
      provider: 'claude',
      roles: ['supervisor', 'reviewer'],
      streaming: false,
      structuredOutputs: false,
      readOnlyMode: true,
      cancellation: false,
      quotaMetadata: false,
      approvalSupport: false,
    };
  }

  async detectCli() {
    if (process.platform !== 'win32') {
      return { installed: false, path: null, reason: 'Windows-first discovery only.' };
    }
    try {
      const { stdout } = await this.execFile('where.exe', ['claude'], { timeout: 3000 });
      const first = String(stdout || '')
        .split(/\r?\n/)
        .map((s) => s.trim())
        .find(Boolean);
      if (first) {
        this.detectedPath = first;
        return { installed: true, path: first, reason: null };
      }
    } catch {
      // Not installed
    }
    this.detectedPath = null;
    return {
      installed: false,
      path: null,
      reason:
        'Official Anthropic API key not configured and unmodified Claude Code CLI not detected on host.',
    };
  }

  async getConnectionStatus() {
    const cli = await this.detectCli();
    if (!cli.installed) {
      return 'unavailable';
    }
    return 'disconnected';
  }

  async connect() {
    const cli = await this.detectCli();
    throw new UnsupportedCapabilityError(
      cli.reason || 'Official Claude authorization requires an authorized Claude Code CLI or Anthropic API configuration.',
      { provider: 'claude', code: 'claude_unavailable' },
    );
  }

  async disconnect() {
    return { disconnected: true };
  }

  async startSession() {
    throw new UnsupportedCapabilityError('Claude Supervisor is currently unavailable.', {
      provider: 'claude',
      code: 'claude_unavailable',
    });
  }

  async sendTurn() {
    throw new UnsupportedCapabilityError('Claude Supervisor is currently unavailable.', {
      provider: 'claude',
      code: 'claude_unavailable',
    });
  }

  async cancelRun() {
    return { canceled: false, reason: 'Claude Supervisor is unavailable.' };
  }

  async getUsage() {
    return { status: 'unavailable', reason: 'No authorized Claude runtime connected.' };
  }
}
