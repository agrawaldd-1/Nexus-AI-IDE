# Nexus AI IDE

Local-first, subscription-powered multi-agent desktop IDE integrating **selectable primary Supervisors** (**ChatGPT**, **Google Gemini**, or **Claude** — one active at a time) with **Google Antigravity** as the **fixed Developer Agent** — without manual prompt transfers, GitHub pushes, credential extraction, or paid API fallbacks.

## Current Status

- **Phase 0 (Discovery & Specification):** Completed (`main` baseline `8f3826f`)
- **Phase 1 (Subscription Integration POC):** Completed & live-verified (reconciled baseline `f568489` from `origin/main` @ `07e2b7e`)
- **Phase 2 (End-to-End Dual-Agent Orchestration POC):** Completed & live-verified (`8e9c592`)
- **Phase 3 (Electron Shell & Loopback Express Backend):** Completed & live-verified (`c7183df`)
- **Phase 4 (Workspace, Explorer, Search, Git Diff & Monaco Editor):** Completed & live-verified (`8b9cc7e`)
- **Phase 5 (Multi-Provider AI Connections & Streaming Discussion):** **Completed & Live-Verified** on branch `feature/phase-3-5-desktop-workspace-ai-chat` (awaiting owner review before push/merge or Phase 6)
- **Gemini / Claude Supervisor Adapters:** Deferred (`unavailable` / requiring configuration until later phases)

## Quick Commands (Windows PowerShell)

Use `npm.cmd` or `node.exe` (system PowerShell execution policy blocks `npm.ps1`).

```powershell
# Build desktop UI & launch Electron IDE
npm.cmd run desktop:build
npm.cmd run desktop:start

# Run all deterministic unit & integration tests (62 tests across 11 files)
npm.cmd test

# Desktop E2E smoke tests (requires desktop:build)
node tests/e2e/desktop-phase3.mjs
node tests/e2e/desktop-phase4.mjs
node tests/e2e/desktop-phase5.mjs

# Phase 1 opt-in live smoke tests
node tools/poc/phase1-smoke.js chatgpt-login
node tools/poc/phase1-smoke.js chatgpt-models
node tools/poc/phase1-smoke.js chatgpt-roundtrip
node tools/poc/phase1-smoke.js agy-status
node tools/poc/phase1-smoke.js agy-usage
node tools/poc/phase1-smoke.js agy-task
node tools/poc/phase1-smoke.js agy-sandbox-test
node tools/poc/phase1-smoke.js agy-soft-deny-test
node tools/poc/phase1-smoke.js agy-cancel

# Phase 2 opt-in live dual-agent POC (non-%TEMP% disposable workspace)
node tools/poc/phase2-dual-agent.js run
node tools/poc/phase2-dual-agent.js cancel-test
```

## Documentation

- [docs/USER_GUIDE.md](docs/USER_GUIDE.md) — Setup, build, launch, test, and usage instructions
- [Nexus-AI-IDE-Master-Execution-Plan.md](Nexus-AI-IDE-Master-Execution-Plan.md) — Canonical master plan (v1.2)
- [docs/MASTER_PLAN.md](docs/MASTER_PLAN.md) — Roadmap index (Phases 0–14)
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — Hybrid Electron IPC + Express.js architecture & selectable Supervisors
- [docs/INTEGRATION_REPORT.md](docs/INTEGRATION_REPORT.md) — Phase 1–5 live verification results & quota observations
- [docs/SECURITY.md](docs/SECURITY.md) — Threat model, DPAPI storage, Express.js loopback rules, redaction & sandbox findings
- [implementation/PROJECT_STATUS.json](implementation/PROJECT_STATUS.json) — Machine-readable phase & provider status
- [implementation/CURRENT_TASK.md](implementation/CURRENT_TASK.md) — Phases 3–5 summary & proposed Phase 6 plan
- [implementation/IMPLEMENTATION_REPORT.md](implementation/IMPLEMENTATION_REPORT.md) — Combined Phases 3–5 evidence report
- [implementation/DECISIONS.md](implementation/DECISIONS.md) — Architectural Decision Records (`ADR-001`–`ADR-015`)
