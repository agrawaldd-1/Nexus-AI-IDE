# Nexus AI IDE — Backup, Recovery & Rollback

## SQLite State & Migrations

- Application state, project plans, task revisions, runs, approvals, workspace locks, execution policies, and budgets are stored in SQLite (`nexus.db`) with versioned migrations (currently Schema v3).
- Legacy JSON state files are backed up automatically during migration.

## Interrupted-Run Recovery

- If Nexus AI IDE exits or crashes while a task or workspace lock is active, the interrupted state is persisted in SQLite (`recovery_records`).
- On relaunch, Nexus inspects process ownership and termination status before allowing recovery.
- Acknowledging a recovery prompt never blindly releases an uncertain workspace lock or requeues unrelated blocked tasks.

## Git Checkpoints

- `CheckpointService` creates deterministic Git-backed checkpoints (stash/commit refs) tagged to project runs and tasks.
- You can preview diffs and restore a checkpoint from the **Source Control** panel or **Agent Control** view.
