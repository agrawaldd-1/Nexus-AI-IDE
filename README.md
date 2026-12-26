# Nexus AI IDE

Local-first, subscription-powered multi-agent desktop IDE integrating **selectable primary Supervisors** (**ChatGPT**, **Google Gemini**, or **Claude** — one active at a time) with **Google Antigravity** as the **fixed Developer Agent** — without manual prompt transfers, GitHub pushes between agents, credential extraction, or paid API fallbacks.

---

## Current Status

- **Branch:** `feature/phase-6-live-desktop-agent-execution` (local commits only; awaiting owner review before push/merge or Phase 7)
- **Phase 0 (Discovery & Specification):** Completed (`main` baseline `8f3826f`)
- **Phase 1 (Subscription Integration POC):** Completed & live-verified (`f568489`, reconciled from `origin/main` @ `07e2b7e`)
- **Phase 2 (End-to-End Dual-Agent Orchestration POC):** Completed & live-verified (`8e9c592`)
- **Phase 3 (Desktop Shell & Loopback Express Backend):** Completed & live-verified (`c7183df`)
- **Phase 4 (Workspace, File Explorer, Search, Git Diff & Monaco Editor):** Completed & live-verified (`8b9cc7e`)
- **Phase 5 (Multi-Provider AI Connections & Streaming Discussion):** Completed & live-verified (`4752a8a`, `21b63b8`)
- **Phase 6 (Live Desktop Agent Execution & Orchestration Bridge):** Completed & live-verified on Electron `45.8.2`
- **Phase 7 (Plan Graph, SQLite Migrations & Shared Memory):** Proposed — awaiting owner approval
- **Gemini / Claude Supervisor Adapters:** Deferred (`unavailable` / requiring configuration until Phases 9 & 13)

---

## Architecture & Agent Roles

- **Selectable Supervisor (1 active at a time):** **ChatGPT** (live-verified via official Sign in with ChatGPT PKCE + DPAPI), **Google Gemini** (Phase 9), **Claude** (Phase 13). Handles project discussion, architecture, task generation, evidence review, correction prompts, and verification gates.
- **Fixed Developer Agent:** **Google Antigravity** (`agy.exe` CLI). Handles bounded local code generation, edits, tests, and implementation reports. *(Live desktop dispatch activates in Phase 6; Phase 5 exposes read-only CLI detection, version, auth status, and quota reporting.)*
- **Hybrid Desktop Backend:**
  - **Electron (`apps/desktop/electron/`):** `nodeIntegration: false`, `contextIsolation: true`, `sandbox: true`, strict CSP, and Zod-validated `window.nexus` preload IPC. Keeps backend auth tokens strictly in the main process.
  - **Express.js (`packages/server/`):** Binds exclusively to `127.0.0.1` on an ephemeral port with per-launch `x-nexus-auth` authorization, strict `Host`/`Origin` validation, and authenticated SSE streaming (`/api/events`).
  - **Core Engine (`packages/core/`):** Deterministic `AutonomousOrchestrator`, fail-closed Git evidence collector, safe local checkpoints, `WorkspaceService`, `file-ops.js`, Chokidar `WorkspaceFileWatcher`, `ConversationStore`, `buildDiscussionContext`, and `ChatService`.

---

## Implemented Capabilities (Phases 0–5)

- **Official Subscription Auth:** Sign in with ChatGPT (OAuth/OIDC + PKCE + JWKS + Windows DPAPI storage outside the repo) and unmodified `agy.exe` CLI detection/status/quota checks.
- **Local Workspace & Monaco Editor:** Native folder picker, empty project creation, recent project history, lazy File Explorer, safe create/save/rename/trash delete, `mtimeMs` external conflict detection, bounded file/content search, read-only Git status + Monaco DiffEditor, and multi-tab Monaco editing with local Vite workers.
- **Read-Only AI Discussion:** Streaming ChatGPT responses rendered via pure-React `SafeMarkdown` (zero `dangerouslySetInnerHTML`), discovered eligible model selection, persistent conversation history with interrupted-stream recovery, and explicit Workspace Context selection (files, active tab, read-only Git diff, and capability-checked PNG/JPEG/WebP attachments).
- **Security Guardrails:** Traversal/UNC/symlink escape rejection, default secret exclusions (`.env*`, `.pem`, `.key`, `id_rsa`, `.npmrc`), sensitive-data redaction preserving `error.code`, and strictly read-only Discussion mode.

---

## Technology Stack

- **Desktop & Frontend:** Electron, React, Vite, Tailwind CSS, Zustand, Monaco Editor, Lucide Icons (JavaScript ESM, no TypeScript)
- **Backend & Core:** Node.js, Express.js, Server-Sent Events (SSE), Chokidar, Zod
- **Testing:** Vitest (unit & integration), Playwright + Electron (E2E)

---

## Quick Start (Windows 11)

> **PowerShell Note:** Invoke `npm.cmd`, `npx.cmd`, and `node` directly (Windows PowerShell execution policy blocks `npm.ps1`).

```powershell
# 1. Install dependencies
npm.cmd install

# 2. Build the React + Monaco desktop bundle
npm.cmd run desktop:build

# 3. Launch Nexus AI IDE
npm.cmd run desktop:start
```

---

## Testing & Verification

```powershell
# Deterministic unit, security & Express integration suite (66 tests across 12 files)
npm.cmd test

# Desktop E2E smoke tests (requires desktop:build)
node tests/e2e/desktop-phase3.mjs
node tests/e2e/desktop-phase4.mjs
node tests/e2e/desktop-phase5.mjs
node tests/e2e/desktop-phase6.mjs

# Phase 1 opt-in CLI smoke tests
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

---

## Repository Layout

```text
nexus-ai-ide/
├── apps/desktop/
│   ├── electron/          # Main process, preload bridge, IPC handlers, window security
│   └── src/               # React UI (Home, Workspace/Monaco, Discussion, Agent Control, Plan, Settings)
├── packages/
│   ├── core/              # Orchestrator, workspace/file ops, watcher, git read, persistence, chat
│   ├── providers/         # ProviderManager, ChatGPT SIWC, Antigravity CLI, Mock adapter
│   ├── server/            # Loopback Express app, auth/origin middleware, SSE hub, Zod schemas
│   └── shared/            # Contracts, errors, redaction, schemas
├── tests/                 # Unit, integration, and Electron E2E tests
├── tools/poc/             # Phase 1 & Phase 2 opt-in live POC runners
├── docs/                  # Architecture, integration, security, master plan, user guide
└── implementation/        # Status JSON, current task, implementation report, ADRs
```

---

## Documentation

- [docs/USER_GUIDE.md](docs/USER_GUIDE.md) — Setup, build, launch, test, and usage instructions
- [Nexus-AI-IDE-Master-Execution-Plan.md](Nexus-AI-IDE-Master-Execution-Plan.md) — Canonical master plan (v1.2)
- [docs/MASTER_PLAN.md](docs/MASTER_PLAN.md) — Roadmap index (Phases 0–14)
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — Hybrid Electron IPC + Express.js architecture & selectable Supervisors
- [docs/INTEGRATION_REPORT.md](docs/INTEGRATION_REPORT.md) — Phases 1–5 live verification results & quota observations
- [docs/SECURITY.md](docs/SECURITY.md) — Threat model, DPAPI storage, Express.js loopback rules, redaction & sandbox findings
- [implementation/PROJECT_STATUS.json](implementation/PROJECT_STATUS.json) — Machine-readable phase & provider status
- [implementation/CURRENT_TASK.md](implementation/CURRENT_TASK.md) — Phases 3–5 summary & proposed Phase 6 plan
- [implementation/IMPLEMENTATION_REPORT.md](implementation/IMPLEMENTATION_REPORT.md) — Combined Phases 3–5 evidence report
- [implementation/DECISIONS.md](implementation/DECISIONS.md) — Architectural Decision Records (`ADR-001`–`ADR-015`)
