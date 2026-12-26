# Nexus AI IDE — Architecture

**Version:** 0.1 (Phase 0 Baseline) | **Date:** 2026-12-26  
**Language:** JavaScript (ESM) with JSDoc + Runtime Schema Validation (Zod)

---

## 1. High-Level Target System Architecture (Phase 3+)

```text
Electron Renderer (React + Vite + Tailwind + Monaco Editor + xterm.js)
  │  (contextIsolation=true, sandbox=true, nodeIntegration=false, strict CSP)
  ▼  narrow, validated IPC via contextBridge (named ops + workspaceId + bounded payloads)
Electron Main Process / Privileged Core
  ├── WorkspaceService + ContextService + FileWatcher (Chokidar)
  ├── ProviderManager
  │   ├── ChatGPTAdapter          (SIWC OAuth + PKCE + /v1/responses SSE)
  │   ├── AntigravityAdapter      (official agy.exe headless / ACP in Phase 6+)
  │   ├── GeminiReviewerAdapter   (optional / disabled until Phase 9 validation)
  │   └── MockProviderAdapters    (deterministic unit/CI tests)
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

Every provider adapter (`chatgpt`, `antigravity`, `gemini`, `mock`) implements this JavaScript contract with JSDoc types and Zod runtime validation. Adapters must never import UI modules or read cross-project state.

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

- **UI / Desktop:** Electron, React, Vite, Tailwind CSS, Monaco Editor, Zustand, Chokidar, xterm.js, Vitest, Playwright/Electron, Electron Builder.
- **SQLite Strategy (mitigates missing MSVC Build Tools / Python):**
  - Evaluate Node 26's built-in `node:sqlite` (zero native build) vs maintained prebuilt Electron-ABI-compatible SQLite package during Phase 3/7 setup before adding `node-gyp` dependencies.
- **Terminal PTY Strategy (Phase 10):**
  - `node-pty` on Windows commonly requires Visual Studio Build Tools (MSVC) and Python when prebuilt binaries do not match the exact Electron ABI. Flagged as a Phase 10 prerequisite in `PROJECT_STATUS.json` (not needed for Phases 1–9).
- **Subprocess / Tooling Rule on Windows:**
  - Always invoke `npm.cmd`, `npx.cmd`, `node.exe`, `git.exe`, and `agy.exe` directly via `child_process.spawn` with explicit `argv` arrays rather than PowerShell `.ps1` shims, due to the host's effective `Restricted` PowerShell execution policy.
