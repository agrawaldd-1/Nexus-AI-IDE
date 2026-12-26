# Nexus AI IDE — Architecture

**Version:** 0.3 (Selectable Supervisor + Hybrid Express.js Backend) | **Date:** 2026-12-26  
**Language:** JavaScript (ESM) with JSDoc + Runtime Schema Validation (Zod)

---

## 1. High-Level Target System Architecture (Phase 3+)

```text
Electron Renderer (React.js + Vite + Tailwind CSS + Monaco Editor + Xterm.js)
  ├── narrow, validated Electron IPC via contextBridge
  │     (privileged desktop ops: native dialogs, safeStorage, window/app lifecycle)
  └── local loopback Express.js REST API + SSE / Socket.IO (127.0.0.1 only — Phase 3+)
        (per-launch auth token, strict Origin/Host check, Zod validation; no raw fs/shell/tokens)
  ▼
Transport-Independent Node.js Core (packages/core + packages/providers)
  ├── WorkspaceService + ContextService + FileWatcher (Chokidar)
  ├── ProviderManager
  │   ├── Selectable Supervisor (1 active at a time)
  │   │   ├── ChatGPTAdapter          (SIWC OAuth + PKCE + /v1/responses SSE — validated Phase 1)
  │   │   ├── GeminiAdapter           (scheduled later phase; unavailable until validated)
  │   │   └── ClaudeAdapter           (scheduled later phase; unavailable until validated)
  │   ├── Fixed Developer Agent
  │   │   └── AntigravityAdapter      (official agy.exe headless / ACP Phase 6+)
  │   └── MockProviderAdapters        (deterministic unit/CI tests)
  ├── AgentOrchestrator + TaskStateMachine  (non-LLM control plane)
  ├── ApprovalService + PolicyEngine
  ├── ProcessManager + TerminalService      (node-pty in Phase 10+)
  ├── VerificationService + GitCheckpointService
  ├── EventBus + AuditService               (secret redaction + bounded logs)
  └── Persistence Layer
      ├── SQLite (authoritative project/task/run state)
      └── OS Credential Store (DPAPI in Phase 1; Electron safeStorage in Phase 3+)
  ▼
Approved Local Workspace(s)
  ├── Project source & local Git diffs (no GitHub push required)
  └── .nexus/ atomic human-readable snapshots (derived from SQLite)
```

---

## 2. Unified Provider Adapter Contract (v1)

Every provider adapter (`chatgpt`, `gemini`, `claude`, `antigravity`, `mock`) implements this JavaScript contract with JSDoc types and Zod runtime validation. Phase 1's `packages/shared/contracts/provider-adapter.js` (`ProviderAdapter v1`) already supports all three selectable Supervisors and the fixed Developer Agent without breaking changes. Adapters must never import UI modules or read cross-project state.

### Selectable Supervisor & Safe-Boundary Switching

- **Single active Supervisor invariant:** Exactly one primary Supervisor (`activeSupervisorProvider` in SQLite, values: `'chatgpt' | 'gemini' | 'claude'`) is active per project at a time. `google antigravity` (`'antigravity'`) remains the fixed Developer Agent.
- **UI readiness rule:** Any Supervisor provider whose integration is not yet validated reports `unavailable` (or requiring configuration) in the UI rather than simulating availability.
- **Safe switching boundaries:** Switching Supervisors is permitted only in non-writing states: `DRAFT`, `PLAN_PROPOSED`, `AWAITING_PLAN_APPROVAL`, `READY`, `PAUSED`, `PHASE_GATE`, or `PROJECT_COMPLETE`. Switching is blocked during `PRECHECK`, `IMPLEMENTING`, `EVIDENCE_CAPTURE`, or `VERIFYING` to prevent duplicate implementation tasks or split state.
- **Context preservation on switch:** The Orchestrator reconstructs a bounded context bundle for the newly selected Supervisor from shared project memory (`REQUIREMENTS.md`, `ARCHITECTURE.md`, `PROJECT_PLAN.md`, `PROJECT_STATUS.json`, `CURRENT_TASK.json`, `DECISIONS.md`, `REVIEW_REPORT.md`, `TEST_REPORT.md`, and current safe `git diff`).
- **Session & auth isolation:** Each provider maintains separate encrypted credentials and separate project-scoped conversation session IDs. No conversation state or token is shared across providers.
- **Phase schedule:** Phase 1–2 validate ChatGPT (first selectable Supervisor) + Antigravity (fixed Developer). `packages/providers/gemini/` and `packages/providers/claude/` are deferred to later phases (Phases 9 and 13) without modifying the Phase 1 adapter contract.

### Methods
- `capabilities()` — returns `{ roles, streaming, structuredOutputs, readOnlyMode, cancellation, quotaMetadata, approvalSupport }`.
- `getConnectionStatus()` — returns one of: `disconnected`, `connecting`, `connected`, `expired`, `quota_exhausted`, `unavailable`, `error`.
- `connect()` — launches the documented, owner-authorized sign-in flow.
- `disconnect()` — revokes/clears session using provider-supported mechanism while keeping non-secret registration metadata where required.
- `startSession(context)` — creates/resumes a project-scoped session handle (no global "continue last").
- `sendTurn(request, onEvent, abortSignal)` — streams normalized events and resolves with a validated terminal response envelope.
- `cancelRun(runId)` — attempts bounded cancellation and reports whether child-process termination was verified.
- `getUsage()` — returns provider-supported usage metadata or explicit `{ status: "unknown" }` (never fabricated dollar or quota estimates).

### Normalized Events
`turn_started`, `message_delta`, `agent_message`, `tool_started`, `tool_completed`, `approval_required`, `artifact_created`, `usage_update`, `warning`, `turn_completed`, `turn_failed`, `turn_canceled`.

---

## 3. Orchestration State Machine & Bounded Policy

Only the non-LLM `AgentOrchestrator` may mutate task state, enforce policy, dispatch turns, manage retries, and advance phases. Agent outputs are treated as proposals, not unconditional authority.

```text
DRAFT -> PLAN_PROPOSED -> AWAITING_PLAN_APPROVAL -> READY
READY -> TASK_QUEUED -> PRECHECK -> IMPLEMENTING -> EVIDENCE_CAPTURE
EVIDENCE_CAPTURE -> REVIEWING -> VERIFYING
REVIEWING / VERIFYING -> CORRECTION_REQUIRED -> TASK_QUEUED
VERIFYING -> TASK_VERIFIED -> PHASE_GATE -> NEXT_TASK | PROJECT_COMPLETE
ANY_ACTIVE -> WAITING_APPROVAL | PAUSING | BLOCKED | FAILED
PAUSING -> PAUSED -> RECOVERY_CHECK -> READY (after confirmation)
ANY_ACTIVE -> CANCELING -> CANCELED (verify child process termination)
```

### Default Bounded Limits (Configurable)
- Max correction attempts per task: **3**
- Max agent turns per run: **25**
- Max implementation task wall time: **30 minutes**
- Transient retries: **2** (exponential backoff + jitter; **0** retries for auth/permission/quota/scope errors)
- Global concurrency / writers per workspace: **1** (single active writer + workspace lock)
- Paid overage / API fallback: **Disabled**

### Persistence Ownership
- **SQLite (Phase 7+):** Authoritative store for projects, workspace grants, plans, phases, tasks, dependencies, agent sessions, runs, events, messages, approvals, review findings, verification results, artifacts, checkpoints, non-secret provider metadata, usage observations, settings.
- **`.nexus/` snapshots:** Atomic human-readable exports (`REQUIREMENTS.md`, `ARCHITECTURE.md`, `PROJECT_PLAN.md`, `PROJECT_STATUS.json`, `CURRENT_TASK.json`, `DECISIONS.md`, `REVIEW_REPORT.md`, `TEST_REPORT.md`, `AGENT_RULES.md`) generated from SQLite with plan revision and run IDs. Never store credentials or large raw logs here.

---

## 4. Proposed Minimal File Layout for Phase 1 POC

Phase 1 is strictly a small pure-Node.js ESM JavaScript harness with **no** Electron, React, Vite, Tailwind, SQLite, or TypeScript.

```text
package.json                           # Minimal root manifest ("type": "module", scripts, zod, jose, vitest)
.gitignore                             # Ignore node_modules, .env*, poc-tmp/, logs/, local auth/secrets
packages/
  shared/
    contracts/
      provider-adapter.js              # ProviderAdapter v1 JSDoc typedefs + normalized event constants
    schemas/
      events.js                        # Zod runtime validators for normalized events, status & envelopes
  providers/
    chatgpt/
      siwc-auth.js                     # OIDC discovery, PKCE S256, dynamic_agent_client, 127.0.0.1 callback,
                                       # JWKS/ID-token & chatgpt.tokens.use.direct validation, refresh mutex, revoke
      dpapi-store.js                   # Windows DPAPI CurrentUser encrypted storage outside workspace
                                       # (%LOCALAPPDATA%\NexusAIIDE\poc-auth\)
      responses-client.js              # GET /v1/models + POST /v1/responses SSE (store:false, stream:true) + error mapping
      index.js                         # ChatGPTAdapter implementing ProviderAdapter v1
    antigravity/
      binary-detector.js               # Safe executable discovery (PATH + %USERPROFILE%\.gemini\bin\agy.exe) & version check
      stream-parser.js                 # Incremental NDJSON parser, allowlisted fields, soft-deny & error detection
      process-runner.js                # Direct spawn(argv, cwd) without shell, ephemeral --settings, --sandbox,
                                       # --print-timeout, Windows taskkill /PID <pid> /T /F + PID verification
      index.js                         # AntigravityAdapter implementing ProviderAdapter v1
    mock/
      index.js                         # Deterministic mock adapters for offline unit/CI tests
tools/
  poc/
    phase1-smoke.js                    # Opt-in live CLI runner: chatgpt-login | chatgpt-roundtrip | agy-status |
                                       # agy-task | agy-cancel | all (outputs redacted evidence transcript)
tests/
  unit/
    siwc-auth.test.js                  # PKCE, state/nonce, scope gate, refresh serialization, error mapping
    antigravity-parser.test.js         # Partial NDJSON, malformed lines, soft-deny detection, argv safety
    dpapi-store.test.js                # Encrypt/decrypt roundtrip + workspace-isolation path assertion
```

### Phase 1 Dependencies (Minimal)
- Runtime: `zod` (schema validation), `jose` (RS256 JWKS / ID-token verification). Built-in Node.js `node:crypto`, `node:http`, `node:child_process`, `node:fs`, and `fetch` handle PKCE, loopback callback, spawning, and SSE streaming.
- Dev/Test: `vitest` (deterministic unit tests).

---

## 5. Technology Stack & Windows Native-Addon Strategy (Phase 3+)

- **Finalized Technology Stack:** Electron.js, React.js, Tailwind CSS, Node.js, **Express.js** (scheduled Phase 3), **SQLite**, **Socket.IO or Server-Sent Events (SSE)**, Monaco Editor, Xterm.js, JavaScript (plus Vite, Zustand, Chokidar, Zod, Vitest, Playwright/Electron, Electron Builder).
- **Hybrid Backend Separation (Phase 3+):** Express.js serves modular REST APIs + live event streaming (SSE/Socket.IO) strictly bound to `127.0.0.1` with per-launch authorization and strict origin/CORS checks. Electron IPC handles privileged desktop operations (native dialogs, `safeStorage`, window/app lifecycle). Neither exposes unrestricted filesystem, credential, or terminal endpoints. Phase 2 keeps `packages/core/` completely transport-independent so both IPC and Express call the same orchestrator and verification services.
- **SQLite Strategy (mitigates missing MSVC Build Tools / Python):**
  - Evaluate Node 26's built-in `node:sqlite` (zero native build) vs maintained prebuilt Electron-ABI-compatible SQLite package during Phase 3/7 setup before adding `node-gyp` dependencies.
- **Terminal PTY Strategy (Phase 10):**
  - `node-pty` on Windows commonly requires Visual Studio Build Tools (MSVC) and Python when prebuilt binaries do not match the exact Electron ABI. Flagged as a Phase 10 prerequisite in `PROJECT_STATUS.json` (not needed for Phases 1–9).
- **Subprocess / Tooling Rule on Windows:**
  - Always invoke `npm.cmd`, `npx.cmd`, `node.exe`, `git.exe`, and `agy.exe` directly via `child_process.spawn` with explicit `argv` arrays rather than PowerShell `.ps1` shims, due to the host's effective `Restricted` PowerShell execution policy.

---

## Phases 3–5 Desktop, Workspace & Discussion Architecture

```text
apps/desktop/
├── electron/ (main.js, preload.cjs, security/window-security.js, ipc/register-ipc.js)
└── src/ (React 19, Tailwind v4, Zustand stores, MonacoEditorView + local workers, WorkspacePage, DiscussionPage, ProvidersPage, SafeMarkdown)

packages/
├── server/ (app.js, server.js, middleware/*, schemas/api-schemas.js, services/{backend-services.js, event-hub.js})
├── core/
│   ├── persistence/app-state-store.js (%LOCALAPPDATA%\NexusAIIDE\app-state\state.json)
│   ├── workspace/{workspace-service.js, file-ops.js, file-watcher.js, git-read-service.js}
│   └── chat/{conversation-store.js, context-builder.js, chat-service.js}
└── providers/manager.js (ChatGPT SIWC, Antigravity CLI read-only status, deferred Gemini/Claude)
```

- **Communication Flow:** Renderer (`window.nexus`) -> Zod-validated IPC (`register-ipc.js`) -> Electron Main -> Loopback Express (`127.0.0.1` + `x-nexus-auth`) -> `ProviderManager` / `ChatService` / `SseEventHub` -> Main SSE Bridge -> `nexus:event` -> Zustand stores (`app-store`, `workspace-store`, `chat-store`).
- **Workspace & Editor Flow:** Privileged `WorkspaceService` + `file-ops.js` + `WorkspaceFileWatcher` (Chokidar) + `git-read-service.js` enforce canonical root & secret exclusions before Monaco renders/saves files or diffs.

---

## Phase 6 Live Desktop Execution & Future Mobile Companion Boundary (2026-12-26)

- **Privileged Control Plane:** `ApprovalService` (`packages/core/permissions/approval-service.js`) + `DesktopTaskService` (`packages/core/orchestrator/desktop-task-service.js`) manage `TaskSpec` proposals, single-use revision-bound approvals, Antigravity execution, isolated `node --permission --test --test-isolation=none` verification, deterministic Supervisor review gates, bounded corrections, and `desktop-runs.json` / `.jsonl` crash recovery.
- **Future Mobile Companion Boundary (Phases 15–20):** Any future React Native / Expo companion must pair over an authenticated relay/tunnel without ever receiving raw provider OAuth/DPAPI tokens or exposing the loopback Express server to the public internet.
