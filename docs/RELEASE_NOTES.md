# Nexus AI IDE — Release Notes (v0.2.0-beta.1)

**Release Classification:** `BETA_RELEASE` / `DESKTOP_PREVIEW`  
**Target Platform:** Windows x64 (`Nexus-AI-IDE-Setup-0.2.0-beta.1.exe`)

## Highlights (Phases 10–14)

- **Phase 10 — Integrated Terminal, Process Manager, Git & Checkpoints:** Multi-tab `xterm.js` + `node-pty` terminal (PowerShell / cmd.exe), background dev process manager, detailed Git status/diff panel, and Git-backed safe workspace checkpoints.
- **Phase 11 — Execution Policy & Durable Budgets:** SQLite Migration v3 (`execution_policies`, `execution_budgets`), 7 workflow modes including opt-in `AUTONOMOUS` mode with trusted confirmation, and budget enforcement in `AutonomousWorkflowEngine`.
- **Phase 12 — Security Audit & Threat Model:** Live `GET /api/security/audit` endpoint, 22-threat security matrix (`docs/SECURITY_THREAT_MODEL.md`), and negative-test verification.
- **Phase 13 — Claude Provider Discovery, Asset Studio & Sandboxed Preview:** Fail-closed Claude adapter (`unavailable` when CLI absent), Asset Studio service rejecting executable uploads, and sandboxed browser Preview page.
- **Phase 14 — Windows Packaging & Packaged E2E:** `electron-builder` NSIS installer (`0.2.0-beta.1`, unsigned) and packaged-app E2E verification (`tests/e2e/desktop-phase14.mjs`).

## Known Limitations

- **OS/Container Isolation:** `DOCKER_UNAVAILABLE` on host; real-project autonomous verification remains `BLOCKED_ISOLATION_UNAVAILABLE` (disposable fixtures only).
- **Gemini & Claude Supervisors:** Remain `unavailable` until official CLI/runtime integrations are installed and validated.
- **Code Signing:** Beta installer is unsigned.
