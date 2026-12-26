import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ProjectRunStateSchema, TASK_CONTRACT_VERSION } from '../../shared/schemas/tasks.js';
import { redactObject } from '../../shared/security/redaction.js';
import { ACTIVE_IN_FLIGHT_STATES, RUN_STATES } from './state-machine.js';

/**
 * Append-only redacted JSONL run journal plus atomic project-state.json snapshot.
 * Enables crash/restart recovery without duplicating possibly-completed write tasks.
 */
export class RunJournal {
  /**
   * @param {string} stateDir
   */
  constructor(stateDir) {
    this.stateDir = path.resolve(stateDir);
    fs.mkdirSync(this.stateDir, { recursive: true });
    this.journalPath = path.join(this.stateDir, 'run-journal.jsonl');
    this.statePath = path.join(this.stateDir, 'project-state.json');
  }

  /**
   * Append a redacted JSONL record.
   * @param {string} kind
   * @param {object} payload
   */
  append(kind, payload) {
    const entry = redactObject({
      journalId: crypto.randomUUID(),
      schemaVersion: TASK_CONTRACT_VERSION,
      kind,
      timestamp: new Date().toISOString(),
      payload,
    });
    fs.appendFileSync(this.journalPath, `${JSON.stringify(entry)}\n`, 'utf8');
    return entry;
  }

  /**
   * Atomically persist validated ProjectRunState.
   * @param {object} state
   */
  saveState(state) {
    const validated = ProjectRunStateSchema.parse({
      ...state,
      schemaVersion: TASK_CONTRACT_VERSION,
      updatedAt: new Date().toISOString(),
    });
    const safe = redactObject(validated);
    const tmpPath = `${this.statePath}.${crypto.randomUUID()}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(safe, null, 2), 'utf8');
    fs.renameSync(tmpPath, this.statePath);
    this.append('state_snapshot', { status: safe.status, currentTaskId: safe.currentTaskId, activeRunId: safe.activeRunId });
    return safe;
  }

  /**
   * Load persisted ProjectRunState if present.
   * @returns {object|null}
   */
  loadState() {
    if (!fs.existsSync(this.statePath)) return null;
    const raw = JSON.parse(fs.readFileSync(this.statePath, 'utf8'));
    return ProjectRunStateSchema.parse(raw);
  }

  /**
   * Read all valid JSONL journal entries.
   * @returns {Array<object>}
   */
  readEntries() {
    if (!fs.existsSync(this.journalPath)) return [];
    const lines = fs.readFileSync(this.journalPath, 'utf8').split(/\r?\n/);
    const out = [];
    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        out.push(JSON.parse(line));
      } catch {
        // Ignore truncated trailing line on abrupt crash.
      }
    }
    return out;
  }

  /**
   * On restart, mark any in-flight active state as BLOCKED with recoveryRequired=true
   * so Nexus never automatically duplicates a possibly-completed write task.
   */
  reconcileInterruptedState() {
    const state = this.loadState();
    if (!state) return null;

    if (ACTIVE_IN_FLIGHT_STATES.has(state.status)) {
      const previousStatus = state.status;
      const reconciled = this.saveState({
        ...state,
        status: RUN_STATES.BLOCKED,
        recoveryRequired: true,
        taskStates: {
          ...state.taskStates,
          ...(state.currentTaskId
            ? {
                [state.currentTaskId]: {
                  ...(state.taskStates[state.currentTaskId] ?? {}),
                  status: 'interrupted',
                  previousStatus,
                  recoveryNote: 'Interrupted before completion; inspect workspace diff before resuming.',
                },
              }
            : {}),
        },
      });
      this.append('recovery_check', {
        previousStatus,
        newStatus: RUN_STATES.BLOCKED,
        currentTaskId: state.currentTaskId,
        activeRunId: state.activeRunId,
      });
      return reconciled;
    }

    return state;
  }
}
