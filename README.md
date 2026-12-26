# Nexus AI IDE

Local-first, subscription-powered multi-agent desktop IDE integrating **ChatGPT Plus** (discussion, planning, supervision, review) and **Google Antigravity** (coding & implementation) through officially supported subscription flows — without manual prompt transfers, GitHub pushes, credential extraction, or paid API fallbacks.

## Current Status

- **Phase 0 (Discovery & Specification):** Completed (`main` baseline `8f3826f1b3a20b83b3d7fdd06524460382f7087d`)
- **Phase 1 (Subscription Integration POC):** **Completed & Live-Verified** on branch `feature/phase-1-subscription-integration` (awaiting owner review before Phase 2 / merge / push)
- **Gemini Reviewer:** Disabled / deferred until Phase 9
- **Desktop UI (Electron/React/Vite/Monaco):** Not started (Phase 3+)

## Phase 1 Quick Commands (Windows PowerShell)

Use `npm.cmd` or `node.exe` (system PowerShell execution policy blocks `npm.ps1`).

```powershell
# Run deterministic unit tests (offline/mock + local DPAPI roundtrip)
npm.cmd test

# Opt-in live smoke tests (require owner accounts)
node tools/poc/phase1-smoke.js chatgpt-login
node tools/poc/phase1-smoke.js chatgpt-models
node tools/poc/phase1-smoke.js chatgpt-roundtrip
node tools/poc/phase1-smoke.js chatgpt-disconnect
node tools/poc/phase1-smoke.js agy-status
node tools/poc/phase1-smoke.js agy-usage
node tools/poc/phase1-smoke.js agy-task
node tools/poc/phase1-smoke.js agy-sandbox-test
node tools/poc/phase1-smoke.js agy-soft-deny-test
node tools/poc/phase1-smoke.js agy-cancel
```

## Documentation

- [Nexus-AI-IDE-Master-Execution-Plan.md](Nexus-AI-IDE-Master-Execution-Plan.md) — Canonical master plan
- [docs/MASTER_PLAN.md](docs/MASTER_PLAN.md) — Roadmap index
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — System architecture & adapter contract v1
- [docs/INTEGRATION_REPORT.md](docs/INTEGRATION_REPORT.md) — Live provider verification & capability matrix
- [docs/SECURITY.md](docs/SECURITY.md) — Threat model, DPAPI storage, and Windows sandbox findings
- [implementation/PROJECT_STATUS.json](implementation/PROJECT_STATUS.json) — Machine-readable phase & provider status
- [implementation/CURRENT_TASK.md](implementation/CURRENT_TASK.md) — Phase 1 summary & proposed Phase 2 plan
- [implementation/IMPLEMENTATION_REPORT.md](implementation/IMPLEMENTATION_REPORT.md) — Detailed Phase 0–1 evidence report
- [implementation/DECISIONS.md](implementation/DECISIONS.md) — Architectural Decision Records
