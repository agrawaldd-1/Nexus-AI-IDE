/**
 * Versioned SQLite migrations for Nexus AI IDE (Phases 7-9).
 * Never stores OAuth tokens, refresh tokens, passwords, or raw provider secrets.
 */

export const MIGRATIONS = [
  {
    version: 1,
    name: 'initial_nexus_schema_v1',
    up(db) {
      db.exec(`
        -- Projects & Workspaces
        CREATE TABLE IF NOT EXISTS projects (
          project_id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          workspace_path TEXT NOT NULL UNIQUE,
          archived INTEGER NOT NULL DEFAULT 0,
          active_plan_id TEXT,
          active_plan_revision INTEGER NOT NULL DEFAULT 0,
          operating_mode TEXT NOT NULL DEFAULT 'SEMI_AUTONOMOUS',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS workspace_grants (
          grant_id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,
          canonical_root TEXT NOT NULL,
          is_disposable_fixture INTEGER NOT NULL DEFAULT 0,
          granted_at TEXT NOT NULL,
          revoked_at TEXT
        );

        CREATE TABLE IF NOT EXISTS workspace_locks (
          workspace_id TEXT PRIMARY KEY,
          workspace_path TEXT NOT NULL,
          run_id TEXT NOT NULL,
          task_id TEXT NOT NULL,
          owner_token TEXT NOT NULL,
          pids_json TEXT NOT NULL DEFAULT '[]',
          status TEXT NOT NULL,
          termination_verified INTEGER,
          recovery_required INTEGER NOT NULL DEFAULT 0,
          reason TEXT,
          acquired_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS project_settings (
          project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,
          key TEXT NOT NULL,
          value_json TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          PRIMARY KEY (project_id, key)
        );

        -- Planning & Task Dependency Graph
        CREATE TABLE IF NOT EXISTS plans (
          plan_id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,
          title TEXT NOT NULL,
          objective TEXT NOT NULL,
          current_revision INTEGER NOT NULL DEFAULT 1,
          status TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS plan_revisions (
          plan_id TEXT NOT NULL REFERENCES plans(plan_id) ON DELETE CASCADE,
          revision INTEGER NOT NULL,
          spec_json TEXT NOT NULL,
          status TEXT NOT NULL,
          approved_at TEXT,
          created_at TEXT NOT NULL,
          PRIMARY KEY (plan_id, revision)
        );

        CREATE TABLE IF NOT EXISTS phases (
          phase_id TEXT PRIMARY KEY,
          plan_id TEXT NOT NULL REFERENCES plans(plan_id) ON DELETE CASCADE,
          plan_revision INTEGER NOT NULL,
          ordinal INTEGER NOT NULL,
          title TEXT NOT NULL,
          objective TEXT NOT NULL,
          status TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS tasks (
          task_id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,
          plan_id TEXT REFERENCES plans(plan_id) ON DELETE CASCADE,
          plan_revision INTEGER NOT NULL DEFAULT 1,
          task_revision INTEGER NOT NULL DEFAULT 1,
          phase_id TEXT NOT NULL,
          title TEXT NOT NULL,
          objective TEXT NOT NULL,
          allowed_paths_json TEXT NOT NULL,
          forbidden_paths_json TEXT NOT NULL,
          risk TEXT NOT NULL DEFAULT 'medium',
          max_corrections INTEGER NOT NULL DEFAULT 3,
          attempts INTEGER NOT NULL DEFAULT 0,
          status TEXT NOT NULL,
          latest_run_id TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS task_revisions (
          task_id TEXT NOT NULL REFERENCES tasks(task_id) ON DELETE CASCADE,
          task_revision INTEGER NOT NULL,
          plan_revision INTEGER NOT NULL,
          spec_json TEXT NOT NULL,
          created_at TEXT NOT NULL,
          PRIMARY KEY (task_id, task_revision)
        );

        CREATE TABLE IF NOT EXISTS task_dependencies (
          task_id TEXT NOT NULL REFERENCES tasks(task_id) ON DELETE CASCADE,
          depends_on_task_id TEXT NOT NULL REFERENCES tasks(task_id) ON DELETE CASCADE,
          project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,
          PRIMARY KEY (task_id, depends_on_task_id)
        );

        CREATE TABLE IF NOT EXISTS acceptance_criteria (
          criterion_id TEXT PRIMARY KEY,
          task_id TEXT NOT NULL REFERENCES tasks(task_id) ON DELETE CASCADE,
          description TEXT NOT NULL,
          satisfied INTEGER NOT NULL DEFAULT 0
        );

        CREATE TABLE IF NOT EXISTS verification_specs (
          verification_spec_id TEXT PRIMARY KEY,
          task_id TEXT NOT NULL REFERENCES tasks(task_id) ON DELETE CASCADE,
          command_id TEXT NOT NULL,
          target_file TEXT,
          required INTEGER NOT NULL DEFAULT 1
        );

        -- Execution, Durable Queue & Recovery
        CREATE TABLE IF NOT EXISTS runs (
          run_id TEXT PRIMARY KEY,
          task_id TEXT NOT NULL,
          project_id TEXT NOT NULL,
          workspace_id TEXT NOT NULL,
          workspace_path TEXT NOT NULL,
          supervisor_id TEXT NOT NULL,
          developer_id TEXT NOT NULL,
          attempt INTEGER NOT NULL,
          status TEXT NOT NULL,
          verified_evidence_digest TEXT,
          termination_verified INTEGER,
          recovery_required INTEGER NOT NULL DEFAULT 0,
          error TEXT,
          payload_json TEXT NOT NULL,
          started_at TEXT NOT NULL,
          ended_at TEXT
        );

        CREATE TABLE IF NOT EXISTS run_attempts (
          attempt_id TEXT PRIMARY KEY,
          run_id TEXT NOT NULL REFERENCES runs(run_id) ON DELETE CASCADE,
          task_id TEXT NOT NULL,
          attempt_number INTEGER NOT NULL,
          status TEXT NOT NULL,
          started_at TEXT NOT NULL,
          ended_at TEXT
        );

        CREATE TABLE IF NOT EXISTS run_events (
          seq INTEGER PRIMARY KEY AUTOINCREMENT,
          event_id TEXT NOT NULL UNIQUE,
          run_id TEXT,
          task_id TEXT,
          project_id TEXT,
          event_type TEXT NOT NULL,
          payload_json TEXT NOT NULL,
          timestamp TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS task_queue (
          queue_item_id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL,
          workspace_id TEXT NOT NULL,
          task_id TEXT NOT NULL,
          task_revision INTEGER NOT NULL DEFAULT 1,
          plan_revision INTEGER NOT NULL DEFAULT 1,
          priority INTEGER NOT NULL DEFAULT 100,
          state TEXT NOT NULL,
          idempotency_key TEXT NOT NULL UNIQUE,
          retry_count INTEGER NOT NULL DEFAULT 0,
          claim_owner TEXT,
          claim_expires_at TEXT,
          scheduled_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS operation_intents (
          intent_id TEXT PRIMARY KEY,
          run_id TEXT NOT NULL,
          task_id TEXT NOT NULL,
          operation_type TEXT NOT NULL,
          status TEXT NOT NULL,
          payload_json TEXT NOT NULL,
          created_at TEXT NOT NULL,
          completed_at TEXT
        );

        CREATE TABLE IF NOT EXISTS process_ownership (
          pid INTEGER NOT NULL,
          run_id TEXT NOT NULL,
          kind TEXT NOT NULL,
          started_at TEXT NOT NULL,
          ended_at TEXT,
          PRIMARY KEY (pid, run_id)
        );

        CREATE TABLE IF NOT EXISTS recovery_records (
          recovery_id TEXT PRIMARY KEY,
          run_id TEXT NOT NULL,
          workspace_id TEXT NOT NULL,
          reason TEXT NOT NULL,
          resolved INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          resolved_at TEXT
        );

        -- AI Integration & Project Memory (Zero secrets stored)
        CREATE TABLE IF NOT EXISTS conversations (
          conversation_id TEXT PRIMARY KEY,
          workspace_id TEXT,
          title TEXT NOT NULL,
          provider_id TEXT NOT NULL,
          model_id TEXT,
          status TEXT NOT NULL DEFAULT 'idle',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS messages (
          message_id TEXT PRIMARY KEY,
          conversation_id TEXT NOT NULL REFERENCES conversations(conversation_id) ON DELETE CASCADE,
          role TEXT NOT NULL,
          content TEXT NOT NULL,
          attachments_json TEXT NOT NULL DEFAULT '[]',
          status TEXT NOT NULL DEFAULT 'completed',
          run_id TEXT,
          error TEXT,
          timestamp TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS agent_sessions (
          session_id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL,
          provider_id TEXT NOT NULL,
          provider_conversation_id TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS provider_connections (
          provider_id TEXT PRIMARY KEY,
          role TEXT NOT NULL,
          connection_status TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS provider_capabilities (
          provider_id TEXT PRIMARY KEY,
          capabilities_json TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS usage_observations (
          observation_id TEXT PRIMARY KEY,
          provider_id TEXT NOT NULL,
          run_id TEXT,
          usage_json TEXT NOT NULL,
          observed_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS project_memory_entries (
          memory_id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,
          category TEXT NOT NULL,
          title TEXT NOT NULL,
          content TEXT NOT NULL,
          provenance TEXT NOT NULL,
          plan_revision INTEGER NOT NULL DEFAULT 1,
          source_run_id TEXT,
          approved_fact INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        -- Verification, Approvals, Reviews & Checkpoints
        CREATE TABLE IF NOT EXISTS approvals (
          approval_id TEXT PRIMARY KEY,
          task_id TEXT NOT NULL,
          run_id TEXT,
          plan_revision INTEGER NOT NULL,
          requesting_agent TEXT NOT NULL,
          workspace_id TEXT NOT NULL,
          workspace_path TEXT NOT NULL,
          action TEXT NOT NULL,
          affected_paths_json TEXT NOT NULL,
          command_or_operation TEXT NOT NULL,
          command_args_json TEXT NOT NULL,
          action_digest TEXT NOT NULL,
          reason TEXT NOT NULL,
          risk TEXT NOT NULL,
          status TEXT NOT NULL,
          owner_confirmed INTEGER NOT NULL DEFAULT 0,
          confirmation_method TEXT NOT NULL DEFAULT 'none',
          created_at TEXT NOT NULL,
          expires_at TEXT NOT NULL,
          resolved_at TEXT,
          consumed_at TEXT
        );

        CREATE TABLE IF NOT EXISTS review_results (
          review_id TEXT PRIMARY KEY,
          run_id TEXT NOT NULL,
          task_id TEXT NOT NULL,
          project_id TEXT NOT NULL,
          reviewer_provider TEXT NOT NULL,
          verdict TEXT NOT NULL,
          summary TEXT NOT NULL,
          evidence_digest TEXT,
          payload_json TEXT NOT NULL,
          reviewed_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS review_findings (
          finding_id TEXT PRIMARY KEY,
          review_id TEXT NOT NULL REFERENCES review_results(review_id) ON DELETE CASCADE,
          severity TEXT NOT NULL,
          criterion TEXT NOT NULL,
          path TEXT NOT NULL,
          evidence TEXT NOT NULL,
          suggested_fix TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS verification_results (
          verification_id TEXT PRIMARY KEY,
          verification_spec_id TEXT,
          run_id TEXT NOT NULL,
          task_id TEXT NOT NULL,
          command_id TEXT NOT NULL,
          spec_digest TEXT,
          snapshot_digest TEXT,
          exit_code INTEGER,
          passed INTEGER NOT NULL,
          timed_out INTEGER NOT NULL DEFAULT 0,
          payload_json TEXT NOT NULL,
          verified_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS evidence_manifests (
          manifest_id TEXT PRIMARY KEY,
          run_id TEXT NOT NULL,
          task_id TEXT NOT NULL,
          snapshot_digest TEXT NOT NULL,
          payload_json TEXT NOT NULL,
          collected_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS artifacts (
          artifact_id TEXT PRIMARY KEY,
          run_id TEXT NOT NULL,
          task_id TEXT NOT NULL,
          kind TEXT NOT NULL,
          path TEXT NOT NULL,
          digest TEXT,
          created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS checkpoints (
          checkpoint_id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL,
          run_id TEXT NOT NULL,
          task_id TEXT NOT NULL,
          git_sha TEXT,
          staged_files_json TEXT NOT NULL,
          created_at TEXT NOT NULL
        );

        -- Application Settings & Editor Sessions
        CREATE TABLE IF NOT EXISTS app_settings (
          key TEXT PRIMARY KEY,
          value_json TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS editor_sessions (
          project_id TEXT PRIMARY KEY REFERENCES projects(project_id) ON DELETE CASCADE,
          open_tabs_json TEXT NOT NULL DEFAULT '[]',
          active_tab TEXT,
          updated_at TEXT NOT NULL
        );

        -- Frequent Query Indexes
        CREATE INDEX IF NOT EXISTS idx_tasks_project ON tasks(project_id, status);
        CREATE INDEX IF NOT EXISTS idx_runs_project ON runs(project_id, started_at);
        CREATE INDEX IF NOT EXISTS idx_run_events_run ON run_events(run_id, seq);
        CREATE INDEX IF NOT EXISTS idx_queue_state ON task_queue(state, priority);
        CREATE INDEX IF NOT EXISTS idx_messages_conv ON messages(conversation_id, timestamp);
        CREATE INDEX IF NOT EXISTS idx_approvals_ws ON approvals(workspace_id, status);
        CREATE INDEX IF NOT EXISTS idx_memory_project ON project_memory_entries(project_id, category);
      `);
    },
  },
  {
    version: 2,
    name: 'desktop_tasks_executable_state_v2',
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS desktop_tasks (
          task_id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL,
          plan_revision INTEGER NOT NULL DEFAULT 1,
          status TEXT NOT NULL,
          attempts INTEGER NOT NULL DEFAULT 0,
          payload_json TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_desktop_tasks_project ON desktop_tasks(project_id, status);
      `);
    },
  },
  {
    version: 3,
    name: 'execution_policies_and_budgets_v3',
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS execution_policies (
          policy_id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL,
          plan_revision INTEGER NOT NULL,
          revision INTEGER NOT NULL DEFAULT 1,
          owner_approved INTEGER NOT NULL DEFAULT 0,
          payload_json TEXT NOT NULL,
          created_at TEXT NOT NULL,
          expires_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_exec_policies_project ON execution_policies(project_id, revision DESC);

        CREATE TABLE IF NOT EXISTS execution_budgets (
          project_id TEXT PRIMARY KEY,
          tasks_executed INTEGER NOT NULL DEFAULT 0,
          corrections_used INTEGER NOT NULL DEFAULT 0,
          retries_used INTEGER NOT NULL DEFAULT 0,
          turns_used INTEGER NOT NULL DEFAULT 0,
          elapsed_ms INTEGER NOT NULL DEFAULT 0,
          updated_at TEXT NOT NULL
        );
      `);
    },
  },
];

/**
 * Run pending SQLite migrations transactionally.
 * Never performs destructive fallbacks.
 * @param {import('./database.js').NexusDatabase} nexusDb
 */
export function runMigrations(nexusDb) {
  nexusDb.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL
    );
  `);

  const appliedRows = nexusDb.prepare('SELECT version FROM schema_migrations').all();
  const applied = new Set(appliedRows.map((r) => r.version));

  for (const mig of MIGRATIONS) {
    if (applied.has(mig.version)) continue;
    nexusDb.transaction(() => {
      mig.up(nexusDb);
      nexusDb
        .prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)')
        .run(mig.version, mig.name, new Date().toISOString());
    });
  }
}
