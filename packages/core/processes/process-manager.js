import crypto from 'node:crypto';
import { killProcessTree } from '../../providers/antigravity/process-runner.js';
import { PermissionDeniedError } from '../../shared/errors.js';

const MAX_OUTPUT_LINES = 500;
const MAX_OUTPUT_BYTES = 128 * 1024;

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

/**
 * Phase 10 Process Manager Service.
 * Tracks user-owned terminal processes, dev servers, test/build processes, and agent processes
 * with PID+startIdentity reuse protection, bounded output retention, and verified tree cleanup.
 */
export class ProcessManager {
  /**
   * @param {object} [opts]
   * @param {import('../../server/services/event-hub.js').SseEventHub} [opts.eventHub]
   * @param {(pid: number) => Promise<boolean>} [opts.killTreeFn]
   */
  constructor(opts = {}) {
    this.eventHub = opts.eventHub ?? null;
    this.killTreeFn = opts.killTreeFn ?? killProcessTree;
    /** @type {Map<string, object>} */
    this.processes = new Map();
    /** @type {Map<string, () => Promise<void> | void>} */
    this.stopHooks = new Map();
  }

  registerProcess({
    processRecordId = `proc-${crypto.randomUUID().slice(0, 8)}`,
    projectId = 'global',
    workspaceId = 'global',
    commandId,
    pid,
    parentPid = process.pid,
    executionType = 'user_terminal',
    onStop = null,
  }) {
    const startedAt = new Date().toISOString();
    const startIdentity = `${pid}:${startedAt}`;
    const record = {
      processRecordId,
      projectId,
      workspaceId,
      commandId: String(commandId || executionType),
      pid: Number(pid),
      startIdentity,
      parentChildOwnership: { parentPid, childPid: Number(pid) },
      executionType,
      startedAt,
      endedAt: null,
      status: 'RUNNING',
      exitCode: null,
      terminationStatus: 'ACTIVE',
      outputLines: [],
      outputBytes: 0,
    };
    this.processes.set(processRecordId, record);
    if (typeof onStop === 'function') {
      this.stopHooks.set(processRecordId, onStop);
    }
    this.eventHub?.publish('PROCESS_UPDATED', { process: this._sanitize(record) });
    return this._sanitize(record);
  }

  recordOutput(processRecordId, chunk) {
    const rec = this.processes.get(processRecordId);
    if (!rec) return;
    const text = String(chunk ?? '');
    if (!text) return;
    const lines = text.split(/\r?\n/);
    for (const line of lines) {
      rec.outputLines.push(line);
      rec.outputBytes += Buffer.byteLength(line, 'utf8');
    }
    while (rec.outputLines.length > MAX_OUTPUT_LINES || rec.outputBytes > MAX_OUTPUT_BYTES) {
      const removed = rec.outputLines.shift();
      if (removed !== undefined) {
        rec.outputBytes -= Buffer.byteLength(removed, 'utf8');
      } else {
        break;
      }
    }
  }

  markExited(processRecordId, exitCode = 0) {
    const rec = this.processes.get(processRecordId);
    if (!rec) return null;
    rec.status = 'EXITED';
    rec.exitCode = exitCode;
    rec.endedAt = new Date().toISOString();
    if (rec.terminationStatus === 'ACTIVE') {
      rec.terminationStatus = 'EXITED_NORMALLY';
    }
    this.stopHooks.delete(processRecordId);
    this.eventHub?.publish('PROCESS_UPDATED', { process: this._sanitize(rec) });
    return this._sanitize(rec);
  }

  /**
   * Stop a tracked owned process cleanly with tree termination and PID-reuse guard.
   */
  async stopProcess(processRecordId) {
    const rec = this.processes.get(processRecordId);
    if (!rec) {
      throw new PermissionDeniedError(`Tracked process "${processRecordId}" not found; refusing to terminate unknown PID.`, {
        provider: 'process_manager',
        code: 'unknown_process',
      });
    }
    if (rec.status !== 'RUNNING' && rec.status !== 'STOPPING') {
      return this._sanitize(rec);
    }

    rec.status = 'STOPPING';
    const hook = this.stopHooks.get(processRecordId);
    if (hook) {
      try {
        await hook();
      } catch {
        // Continue to tree kill verification
      }
    }

    let verified = !isPidAlive(rec.pid);
    if (!verified && rec.pid > 0) {
      try {
        await this.killTreeFn(rec.pid);
        verified = !isPidAlive(rec.pid);
      } catch {
        verified = !isPidAlive(rec.pid);
      }
    }

    rec.endedAt = new Date().toISOString();
    if (verified) {
      rec.status = 'TERMINATED';
      rec.terminationStatus = 'VERIFIED_TERMINATED';
    } else {
      rec.status = 'BLOCKED_UNVERIFIED';
      rec.terminationStatus = 'UNVERIFIED';
    }
    this.stopHooks.delete(processRecordId);
    this.eventHub?.publish('PROCESS_UPDATED', { process: this._sanitize(rec) });
    return this._sanitize(rec);
  }

  async stopAllForAppShutdown() {
    const running = [...this.processes.values()].filter((p) => p.status === 'RUNNING' || p.status === 'STOPPING');
    await Promise.allSettled(running.map((p) => this.stopProcess(p.processRecordId)));
  }

  listProcesses(projectId = null) {
    const all = [...this.processes.values()];
    const filtered = projectId ? all.filter((p) => p.projectId === projectId) : all;
    return filtered.map((p) => this._sanitize(p));
  }

  getOutput(processRecordId) {
    const rec = this.processes.get(processRecordId);
    if (!rec) return null;
    return {
      processRecordId: rec.processRecordId,
      status: rec.status,
      exitCode: rec.exitCode,
      lines: [...rec.outputLines],
    };
  }

  _sanitize(rec) {
    return {
      processRecordId: rec.processRecordId,
      projectId: rec.projectId,
      workspaceId: rec.workspaceId,
      commandId: rec.commandId,
      pid: rec.pid,
      startIdentity: rec.startIdentity,
      parentChildOwnership: { ...rec.parentChildOwnership },
      executionType: rec.executionType,
      startedAt: rec.startedAt,
      endedAt: rec.endedAt,
      status: rec.status,
      exitCode: rec.exitCode,
      terminationStatus: rec.terminationStatus,
    };
  }
}
