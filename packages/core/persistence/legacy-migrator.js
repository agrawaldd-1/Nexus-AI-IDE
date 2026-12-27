import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function getDefaultLegacyPaths() {
  const base =
    process.env.NEXUS_APP_DATA_DIR ||
    path.join(process.env.LOCALAPPDATA || os.homedir(), 'NexusAIIDE');
  return {
    appStateFile: path.join(base, 'app-state', 'state.json'),
    conversationsFile: path.join(base, 'conversations', 'conversations.json'),
    desktopRunsFile: path.join(base, 'desktop-runs', 'desktop-runs.json'),
    locksFile: path.join(base, 'desktop-runs', 'workspace-locks.json'),
    backupRoot: path.join(base, 'backups'),
  };
}

/**
 * Idempotently migrate legacy Phase 3-6 JSON stores into SQLite.
 * Preserves legacy files in a timestamped backup directory before importing.
 * Interrupted approvals are never recreated as Approved.
 */
export function migrateLegacyJsonToSqlite(nexusDb, customPaths = {}) {
  const paths = { ...getDefaultLegacyPaths(), ...customPaths };
  const alreadyDone = nexusDb
    .prepare('SELECT value_json FROM app_settings WHERE key = ?')
    .get('legacy_json_migrated_v1');

  if (alreadyDone) {
    return { migrated: false, reason: 'already_migrated' };
  }

  const backupDir = path.join(paths.backupRoot, `pre-sqlite-${Date.now()}`);
  const existingFiles = [
    paths.appStateFile,
    paths.conversationsFile,
    paths.desktopRunsFile,
    paths.locksFile,
  ].filter((f) => f && fs.existsSync(f));

  if (existingFiles.length > 0) {
    fs.mkdirSync(backupDir, { recursive: true });
    for (const file of existingFiles) {
      fs.copyFileSync(file, path.join(backupDir, path.basename(file)));
    }
  }

  const now = new Date().toISOString();
  const counts = { projects: 0, conversations: 0, messages: 0, tasks: 0, runs: 0, locks: 0 };

  nexusDb.transaction(() => {
    // 1. AppStateStore (recentWorkspaces, settings, tabLayouts)
    if (paths.appStateFile && fs.existsSync(paths.appStateFile)) {
      const appState = JSON.parse(fs.readFileSync(paths.appStateFile, 'utf8'));
      if (appState.settings) {
        nexusDb
          .prepare(
            'INSERT OR IGNORE INTO app_settings (key, value_json, updated_at) VALUES (?, ?, ?)',
          )
          .run('ui_settings', JSON.stringify(appState.settings), now);
      }
      for (const ws of appState.recentWorkspaces ?? []) {
        if (!ws?.id || !ws?.path) continue;
        nexusDb
          .prepare(
            `INSERT OR IGNORE INTO projects
             (project_id, name, workspace_path, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?)`,
          )
          .run(ws.id, ws.name || path.basename(ws.path), ws.path, ws.lastOpenedAt || now, now);
        counts.projects += 1;

        const layout = appState.tabLayouts?.[ws.id];
        if (layout) {
          nexusDb
            .prepare(
              `INSERT OR IGNORE INTO editor_sessions (project_id, open_tabs_json, active_tab, updated_at)
               VALUES (?, ?, ?, ?)`,
            )
            .run(ws.id, JSON.stringify(layout.openTabs ?? []), layout.activeTab ?? null, now);
        }
      }
    }

    // 2. ConversationStore (reconcile any interrupted streaming messages)
    if (paths.conversationsFile && fs.existsSync(paths.conversationsFile)) {
      const convData = JSON.parse(fs.readFileSync(paths.conversationsFile, 'utf8'));
      for (const c of convData.conversations ?? []) {
        if (!c?.id) continue;
        nexusDb
          .prepare(
            `INSERT OR IGNORE INTO conversations
             (conversation_id, workspace_id, title, provider_id, model_id, status, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            c.id,
            c.workspaceId ?? null,
            c.title || 'Discussion',
            c.providerId || 'chatgpt',
            c.modelId ?? null,
            c.status === 'streaming' ? 'idle' : c.status || 'idle',
            c.createdAt || now,
            c.updatedAt || now,
          );
        counts.conversations += 1;

        for (const m of c.messages ?? []) {
          if (!m?.id) continue;
          const msgStatus = m.status === 'streaming' ? 'interrupted' : m.status || 'completed';
          nexusDb
            .prepare(
              `INSERT OR IGNORE INTO messages
               (message_id, conversation_id, role, content, attachments_json, status, run_id, error, timestamp)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            )
            .run(
              m.id,
              c.id,
              m.role,
              m.content ?? '',
              JSON.stringify(m.attachments ?? []),
              msgStatus,
              m.runId ?? null,
              m.error ?? null,
              m.timestamp || now,
            );
          counts.messages += 1;
        }
      }
    }

    // 3. DesktopTaskService runs & tasks (reconcile interrupted runs; never auto-recreate Approved approvals)
    if (paths.desktopRunsFile && fs.existsSync(paths.desktopRunsFile)) {
      const runsData = JSON.parse(fs.readFileSync(paths.desktopRunsFile, 'utf8'));
      for (const t of runsData.tasks ?? []) {
        if (!t?.taskId || !t?.workspaceId) continue;
        // Ensure parent project row exists for FK integrity
        nexusDb
          .prepare(
            `INSERT OR IGNORE INTO projects
             (project_id, name, workspace_path, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?)`,
          )
          .run(
            t.workspaceId,
            path.basename(t.workspacePath || t.workspaceId),
            t.workspacePath || t.workspaceId,
            t.createdAt || now,
            now,
          );
        nexusDb
          .prepare(
            `INSERT OR IGNORE INTO tasks
             (task_id, project_id, plan_revision, task_revision, phase_id, title, objective,
              allowed_paths_json, forbidden_paths_json, max_corrections, attempts, status, latest_run_id, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            t.taskId,
            t.workspaceId,
            t.planRevision ?? 1,
            1,
            t.phaseId || 'phase-06',
            t.title,
            t.objective,
            JSON.stringify(t.allowedPaths ?? ['.']),
            JSON.stringify(t.forbiddenPaths ?? ['.env', '.git/']),
            t.maxCorrections ?? 3,
            t.attempts ?? 0,
            t.status || 'PROPOSED',
            t.latestRunId ?? null,
            t.createdAt || now,
            now,
          );
        counts.tasks += 1;
      }

      for (const r of runsData.runs ?? []) {
        if (!r?.runId) continue;
        const safeStatus = ['IMPLEMENTING', 'VERIFYING', 'REVIEWING', 'CANCELING'].includes(r.status)
          ? 'BLOCKED'
          : r.status;
        nexusDb
          .prepare(
            `INSERT OR IGNORE INTO runs
             (run_id, task_id, project_id, workspace_id, workspace_path, supervisor_id, developer_id,
              attempt, status, verified_evidence_digest, termination_verified, recovery_required, error, payload_json, started_at, ended_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            r.runId,
            r.taskId,
            r.workspaceId,
            r.workspaceId,
            r.workspacePath,
            r.supervisorId || 'chatgpt',
            r.developerId || 'antigravity',
            r.attempt ?? 1,
            safeStatus,
            r.verifiedEvidenceDigest ?? null,
            r.terminationVerified === null || r.terminationVerified === undefined
              ? null
              : r.terminationVerified
                ? 1
                : 0,
            safeStatus === 'BLOCKED' ? 1 : r.recoveryRequired ? 1 : 0,
            r.error ?? null,
            JSON.stringify(r),
            r.startedAt || now,
            r.endedAt ?? null,
          );
        counts.runs += 1;
      }
    }

    // 4. Durable workspace locks (reconcile ACTIVE -> BLOCKED_UNVERIFIED)
    if (paths.locksFile && fs.existsSync(paths.locksFile)) {
      const lockData = JSON.parse(fs.readFileSync(paths.locksFile, 'utf8'));
      for (const l of lockData.locks ?? []) {
        if (!l?.workspaceId) continue;
        const status = l.status === 'ACTIVE' ? 'BLOCKED_UNVERIFIED' : l.status;
        nexusDb
          .prepare(
            `INSERT OR IGNORE INTO workspace_locks
             (workspace_id, workspace_path, run_id, task_id, owner_token, pids_json, status, termination_verified, recovery_required, reason, acquired_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            l.workspaceId,
            l.workspacePath,
            l.runId,
            l.taskId,
            l.ownerToken || crypto.randomUUID(),
            JSON.stringify(l.pids ?? []),
            status,
            l.terminationVerified === null || l.terminationVerified === undefined
              ? null
              : l.terminationVerified
                ? 1
                : 0,
            status === 'BLOCKED_UNVERIFIED' ? 1 : l.recoveryRequired ? 1 : 0,
            l.reason ?? null,
            l.acquiredAt || now,
          );
        counts.locks += 1;
      }
    }

    nexusDb
      .prepare('INSERT INTO app_settings (key, value_json, updated_at) VALUES (?, ?, ?)')
      .run(
        'legacy_json_migrated_v1',
        JSON.stringify({ completedAt: now, backupDir: existingFiles.length ? backupDir : null, counts }),
        now,
      );
  });

  return { migrated: true, backupDir: existingFiles.length ? backupDir : null, counts };
}
