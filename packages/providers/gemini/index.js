import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { UnsupportedCapabilityError } from '../../shared/errors.js';

const execFileAsync = promisify(execFile);

/**
 * Phase 9 Gemini Supervisor / Independent Reviewer Adapter.
 * Performs genuine runtime discovery of an official installed Gemini CLI.
 * Never extracts browser cookies, never reuses Antigravity OAuth tokens,
 * and never enables silent paid API billing.
 */
export class GeminiSupervisorAdapter {
  constructor(opts = {}) {
    this.execFile = opts.execFile ?? execFileAsync;
    this.detectedPath = null;
  }

  capabilities() {
    return {
      provider: 'gemini',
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
      const { stdout } = await this.execFile('where.exe', ['gemini'], { timeout: 3000 });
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
        'Official Gemini CLI / authorized Gemini runtime not detected on host; Google AI Pro subscription does not grant arbitrary Gemini API access.',
    };
  }

  async getConnectionStatus() {
    const cli = await this.detectCli();
    if (!cli.installed) {
      return 'unavailable';
    }
    // Even if installed, verify explicit authorized status without scraping or paid fallback
    return 'disconnected';
  }

  async connect() {
    const cli = await this.detectCli();
    throw new UnsupportedCapabilityError(
      cli.reason || 'Official Gemini interactive sign-in requires an authorized Gemini CLI runtime.',
      { provider: 'gemini', code: 'gemini_unavailable' },
    );
  }

  async disconnect() {
    return { disconnected: true };
  }

  async startSession() {
    throw new UnsupportedCapabilityError('Gemini Supervisor is currently unavailable.', {
      provider: 'gemini',
      code: 'gemini_unavailable',
    });
  }

  async sendTurn() {
    throw new UnsupportedCapabilityError('Gemini Supervisor is currently unavailable.', {
      provider: 'gemini',
      code: 'gemini_unavailable',
    });
  }

  async cancelRun() {
    return { canceled: false, reason: 'Gemini Supervisor is unavailable.' };
  }

  async getUsage() {
    return { status: 'unavailable', reason: 'No authorized Gemini runtime connected.' };
  }
}
