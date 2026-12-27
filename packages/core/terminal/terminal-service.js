import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { PermissionDeniedError, UnsupportedCapabilityError } from '../../shared/errors.js';
import { canonicalizeWorkspaceRoot } from '../../shared/security/workspace-guard.js';

const require = createRequire(import.meta.url);

const MAX_SCROLLBACK_CHARS = 100_000;

function loadNodePty() {
  try {
    return require('node-pty');
  } catch {
    return null;
  }
}

function buildSanitizedTerminalEnv() {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined) continue;
    const upper = k.toUpperCase();
    // Strip Nexus auth tokens and AI provider secrets from manual terminal children
    if (
      upper.startsWith('NEXUS_') ||
      upper.includes('API_KEY') ||
      upper.includes('SECRET') ||
      upper.includes('TOKEN') ||
      upper === 'ELECTRON_RUN_AS_NODE'
    ) {
      continue;
    }
    env[k] = v;
  }
  return env;
}

export function resolveShellExecutable(shellType = 'powershell') {
  if (process.platform === 'win32') {
    if (shellType === 'cmd') {
      return { exe: process.env.COMSPEC || 'cmd.exe', args: [] };
    }
    if (shellType === 'powershell') {
      // Respect existing PowerShell execution policy; never pass -ExecutionPolicy Bypass
      return { exe: 'powershell.exe', args: ['-NoLogo'] };
    }
    throw new PermissionDeniedError(`Unsupported shell type: "${shellType}".`, {
      provider: 'terminal',
      code: 'unsupported_shell',
    });
  }
  return { exe: '/bin/bash', args: [] };
}

/**
 * Phase 10 Manual Integrated Terminal Service (node-pty backed).
 * Strictly isolated from AI agent execution: only owner-typed input via validated IPC.
 */
export class TerminalService {
  /**
   * @param {object} [opts]
   * @param {import('../processes/process-manager.js').ProcessManager} [opts.processManager]
   * @param {import('../../server/services/event-hub.js').SseEventHub} [opts.eventHub]
   * @param {object} [opts.ptyModule]
   */
  constructor(opts = {}) {
    this.processManager = opts.processManager ?? null;
    this.eventHub = opts.eventHub ?? null;
    this.pty = opts.ptyModule !== undefined ? opts.ptyModule : loadNodePty();
    /** @type {Map<string, object>} */
    this.sessions = new Map();
  }

  getCapabilities() {
    return {
      available: Boolean(this.pty && typeof this.pty.spawn === 'function'),
      shells: process.platform === 'win32' ? ['powershell', 'cmd'] : ['bash'],
      reason: this.pty ? null : 'node-pty native runtime is unavailable on this host.',
    };
  }

  createSession({
    workspaceRoot,
    projectId = 'global',
    workspaceId = 'global',
    shell = 'powershell',
    name = null,
    cols = 100,
    rows = 24,
  }) {
    if (!this.pty || typeof this.pty.spawn !== 'function') {
      throw new UnsupportedCapabilityError('Integrated PTY terminal is unavailable on this host.', {
        provider: 'terminal',
        code: 'pty_unavailable',
      });
    }

    const cwd = canonicalizeWorkspaceRoot(workspaceRoot);
    const { exe, args } = resolveShellExecutable(shell);
    const termId = `term-${crypto.randomUUID().slice(0, 8)}`;
    const sessionName = name || `${shell === 'cmd' ? 'Command Prompt' : 'PowerShell'} (${this.sessions.size + 1})`;

    const ptyProc = this.pty.spawn(exe, args, {
      name: 'xterm-256color',
      cols: Math.max(20, Math.min(400, Number(cols) || 100)),
      rows: Math.max(5, Math.min(200, Number(rows) || 24)),
      cwd,
      env: buildSanitizedTerminalEnv(),
    });

    const procRecord = this.processManager?.registerProcess({
      processRecordId: `proc-${termId}`,
      projectId,
      workspaceId,
      commandId: `${shell}:${sessionName}`,
      pid: ptyProc.pid,
      executionType: 'user_terminal',
      onStop: () => {
        try {
          ptyProc.kill();
        } catch {
          // Handled by ProcessManager tree kill
        }
      },
    });

    const session = {
      termId,
      projectId,
      workspaceId,
      cwd,
      shell,
      name: sessionName,
      pid: ptyProc.pid,
      processRecordId: procRecord?.processRecordId ?? null,
      status: 'RUNNING',
      exitCode: null,
      scrollback: '',
      ptyProc,
      createdAt: new Date().toISOString(),
    };

    ptyProc.onData((data) => {
      const text = String(data ?? '');
      session.scrollback += text;
      if (session.scrollback.length > MAX_SCROLLBACK_CHARS) {
        session.scrollback = session.scrollback.slice(-MAX_SCROLLBACK_CHARS);
      }
      this.processManager?.recordOutput(session.processRecordId, text);
      this.eventHub?.publish('TERMINAL_OUTPUT', {
        termId,
        data: text,
      });
    });

    ptyProc.onExit(({ exitCode }) => {
      session.status = 'EXITED';
      session.exitCode = exitCode ?? 0;
      this.processManager?.markExited(session.processRecordId, session.exitCode);
      this.eventHub?.publish('TERMINAL_EXITED', {
        termId,
        exitCode: session.exitCode,
      });
    });

    this.sessions.set(termId, session);
    return this._sanitize(session);
  }

  writeInput(termId, data) {
    const s = this.sessions.get(termId);
    if (!s) {
      throw new Error(`Terminal session "${termId}" not found.`);
    }
    if (s.status !== 'RUNNING') {
      return { ok: false, reason: 'Terminal process has exited.' };
    }
    s.ptyProc.write(String(data ?? ''));
    return { ok: true };
  }

  resize(termId, cols, rows) {
    const s = this.sessions.get(termId);
    if (!s) {
      throw new Error(`Terminal session "${termId}" not found.`);
    }
    if (s.status === 'RUNNING') {
      s.ptyProc.resize(
        Math.max(20, Math.min(400, Number(cols) || 100)),
        Math.max(5, Math.min(200, Number(rows) || 24)),
      );
    }
    return { ok: true };
  }

  renameSession(termId, name) {
    const s = this.sessions.get(termId);
    if (!s) throw new Error(`Terminal session "${termId}" not found.`);
    s.name = String(name || s.name).slice(0, 60);
    return this._sanitize(s);
  }

  async closeSession(termId) {
    const s = this.sessions.get(termId);
    if (!s) return { closed: false };
    if (s.processRecordId && this.processManager) {
      await this.processManager.stopProcess(s.processRecordId);
    } else {
      try {
        s.ptyProc.kill();
      } catch {
        // Ignore
      }
    }
    s.status = 'CLOSED';
    this.sessions.delete(termId);
    return { closed: true, termId };
  }

  async closeAll() {
    const ids = [...this.sessions.keys()];
    await Promise.allSettled(ids.map((id) => this.closeSession(id)));
  }

  listSessions(projectId = null) {
    const list = [...this.sessions.values()];
    const filtered = projectId ? list.filter((s) => s.projectId === projectId) : list;
    return filtered.map((s) => this._sanitize(s));
  }

  getScrollback(termId) {
    const s = this.sessions.get(termId);
    if (!s) return null;
    return { termId, scrollback: s.scrollback, status: s.status, exitCode: s.exitCode };
  }

  _sanitize(s) {
    return {
      termId: s.termId,
      projectId: s.projectId,
      workspaceId: s.workspaceId,
      cwd: s.cwd,
      shell: s.shell,
      name: s.name,
      pid: s.pid,
      processRecordId: s.processRecordId,
      status: s.status,
      exitCode: s.exitCode,
      createdAt: s.createdAt,
    };
  }
}
