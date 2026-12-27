# Nexus AI IDE — Autonomous Orchestration & Policy Guide

## Workflow Modes

Nexus AI IDE enforces deterministic state transitions through `AutonomousWorkflowEngine` and `ExecutionPolicyService`:

1. **Discussion (`DISCUSSION`):** Read-only conversation with the selected Supervisor. No file writes or task dispatches occur.
2. **Manual (`MANUAL`):** Supervisor proposes tasks; every dispatch, verification, and phase transition requires explicit owner approval.
3. **Semi-Autonomous (`SEMI_AUTONOMOUS`):** Queued tasks prepare automatically, while sensitive execution, phase transitions, and high-risk actions require confirmation.
4. **Autonomous (`AUTONOMOUS`, opt-in):** Bounded autonomous progression within configured task, correction, runtime, and cost budgets. Requires explicit trusted confirmation to enable.

## Execution Budgets & Safety Gates

- **Max Tasks per Run / Max Corrections per Task:** Enforced server-side (default max 3 correction cycles per task).
- **Durable SQLite Persistence:** Plans, tasks, revisions, runs, approvals, workspace locks, and execution budgets are persisted in SQLite (`nexus.db`) across restarts.
- **Verification Isolation Gate:** Without verified OS/container isolation (`DOCKER_UNAVAILABLE`), live autonomous verification is restricted to registered, trusted disposable fixtures (`BLOCKED_ISOLATION_UNAVAILABLE` on arbitrary real repositories).
- **Trusted Native Confirmation:** Enabling autonomous mode or approving sensitive dispatches binds approvals to exact run IDs, task revisions, workspace identities, and immutable action digests.
