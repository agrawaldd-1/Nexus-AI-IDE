# Current Task

**Active Branch:** `feature/phase-6-1-security-hardening`
**Current Status:** Phases 7, 8, and 9 are **COMPLETED** and verified locally.
**Next Proposed Phase:** **Phase 10 — Interactive Terminal (PTY), Advanced Workspace Tooling & Pre-Phase-10 Hardening** (Awaiting Owner Approval).

## Completed in Preflight + Phases 7–9
- **Preflight Security Hardening:** Privileged `FixtureRegistry`, full SHA-256 `snapshotDigest` + `verificationSpecId` + `specDigest` freshness rechecks, and `DurableLockManager` (`BLOCKED_UNVERIFIED` recovery).
- **Phase 7:** `node:sqlite` (`NexusDatabase`) schema v1, idempotent legacy JSON migrator, `PlanService` DAG validation & immutable revisions, `ProjectMemoryService` + atomic `.nexus/` `MemoryExportService`, and upgraded `ProjectPlanPage.jsx`.
- **Phase 8:** SQLite `TaskQueue` (DAG readiness, concurrency=1, idempotency, transient retries, restart reconciliation), `AgentProtocolBus` (validated/redacted `run_events` with `seq` replay), `AutonomousWorkflowEngine` (mode controls, bounded corrections, auto next-task unlock, phase gates), and upgraded `AgentControlPage.jsx`.
- **Phase 9:** `VerificationAdapterRegistry` (Node ready, Python/Java unavailable, acceptance-test weakening detection), `ReviewEngine` (5-level severity, `EvidenceManifest` attribution, authoritative deterministic gates), `GeminiSupervisorAdapter` (runtime CLI discovery — honestly `unavailable` on this host), and `SupervisorSwitchService` (safe-boundary switching).

## Proposed Phase 10 Plan
1. Integrated interactive terminal (PTY) via `node-pty` + `xterm.js` with strict workspace CWD and command audit logging.
2. Live Monaco DiffEditor review drawer with inline line-level finding annotations and one-click correction dispatch.
3. Optional container/OS sandbox integration when Docker Desktop or Windows AppContainer is enabled.
4. Full SQLite backup/restore UI and retention management.
