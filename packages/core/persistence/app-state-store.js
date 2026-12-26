import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';

export const APP_STATE_VERSION = 1;

export const AppStateSchema = z.object({
  schemaVersion: z.literal(APP_STATE_VERSION),
  recentWorkspaces: z
    .array(
      z.object({
        id: z.string().min(1),
        name: z.string().min(1),
        path: z.string().min(1),
        lastOpenedAt: z.string().min(1),
      }),
    )
    .default([]),
  activeWorkspaceId: z.string().nullable().default(null),
  settings: z
    .object({
      theme: z.enum(['dark', 'light']).default('dark'),
      defaultSupervisor: z.enum(['chatgpt', 'gemini', 'claude']).default('chatgpt'),
      fontSize: z.number().int().min(11).max(22).default(13),
      tabSize: z.number().int().min(2).max(8).default(2),
      wordWrap: z.enum(['off', 'on']).default('off'),
      autosave: z.boolean().default(false),
      compactMode: z.boolean().default(false),
      showRightPanel: z.boolean().default(true),
      explorerWidth: z.number().int().min(180).max(480).default(260),
    })
    .default({}),
  workspaceTabLayouts: z
    .record(
      z.string(),
      z.object({
        openTabs: z.array(z.string()).default([]),
        activeTab: z.string().nullable().default(null),
      }),
    )
    .default({}),
  updatedAt: z.string().min(1),
});

export function getDefaultAppStateDir() {
  if (process.env.LOCALAPPDATA) {
    return path.join(process.env.LOCALAPPDATA, 'NexusAIIDE', 'app-state');
  }
  return path.join(os.homedir(), '.nexus-ai-ide', 'app-state');
}

function createDefaultState() {
  return AppStateSchema.parse({
    schemaVersion: APP_STATE_VERSION,
    updatedAt: new Date().toISOString(),
  });
}

/**
 * Versioned local persistence designed for clean SQLite migration in Phase 7.
 * Never stores provider credentials or tokens.
 */
export class AppStateStore {
  /**
   * @param {string} [stateDir]
   */
  constructor(stateDir = getDefaultAppStateDir()) {
    this.stateDir = path.resolve(stateDir);
    fs.mkdirSync(this.stateDir, { recursive: true });
    this.statePath = path.join(this.stateDir, 'state.json');
    this.recoveredFromCorruption = false;
    this.state = this._loadOrInit();
  }

  _loadOrInit() {
    if (!fs.existsSync(this.statePath)) {
      const fresh = createDefaultState();
      this._atomicWrite(fresh);
      return fresh;
    }
    try {
      const raw = JSON.parse(fs.readFileSync(this.statePath, 'utf8'));
      return AppStateSchema.parse(raw);
    } catch {
      this.recoveredFromCorruption = true;
      const backupPath = `${this.statePath}.corrupt-${Date.now()}`;
      try {
        fs.renameSync(this.statePath, backupPath);
      } catch {
        // Ignore backup rename failure.
      }
      const fresh = createDefaultState();
      this._atomicWrite(fresh);
      return fresh;
    }
  }

  _atomicWrite(data) {
    const tmp = `${this.statePath}.${crypto.randomUUID()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmp, this.statePath);
  }

  getState() {
    return structuredClone(this.state);
  }

  update(mutator) {
    const draft = structuredClone(this.state);
    mutator(draft);
    draft.schemaVersion = APP_STATE_VERSION;
    draft.updatedAt = new Date().toISOString();
    const validated = AppStateSchema.parse(draft);
    this._atomicWrite(validated);
    this.state = validated;
    return this.getState();
  }
}
