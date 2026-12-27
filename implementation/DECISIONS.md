# Nexus AI IDE — Architectural Decision Records (ADRs)

All Phase 0 decisions recorded on **2026-12-26**.

---

## ADR-001: Implement OpenAI SIWC Protocol Directly (Do Not Vendor DevKit)
- **Status:** Accepted
- **Context:** OpenAI publishes `openai/sign-in-with-chatgpt-devkit` with `@siwc/local` and `@siwc/react`. Inspection of its `README.md` shows it is licensed under the **Sign-in with ChatGPT DevKit Noncommercial License v1.0** and its reference app (`Paste Perfect`) targets macOS.
- **Decision:** Implement the documented, open OAuth 2.0 + PKCE (`S256`) + OIDC Dynamic Public Client Registration + `POST /v1/responses` SSE protocol directly in Nexus JavaScript (`packages/providers/chatgpt/`), using `jose` for RS256 JWKS verification and standard Node.js `http`/`crypto`/`fetch`. Use the official DevKit only as conceptual reference.
- **Alternatives Considered:** Vendoring `@siwc/local` (rejected due to noncommercial license constraints and macOS assumptions); unofficial cookie/web scraping (strictly prohibited).
- **Consequences:** Slightly more auth/refresh code to maintain and unit-test, but full license clarity, Windows-native credential protection, and clean replacement boundaries.

## ADR-002: Antigravity CLI Headless `stream-json` for Phase 1–2; Evaluate `agy acp` in Phase 6+
- **Status:** Accepted
- **Context:** Local `agy.exe` v`1.6.4` supports both headless print mode (`-p`, `--output-format stream-json`, `--input-format stream-json`, `--conversation <id>`, `--sandbox`, `--settings`) and ACP (`agy acp --process-per-session --sandbox`). Headless mode soft-denies approval-requiring actions with exit `0` + `stderr` notice, whereas ACP provides native Allow/Deny cards, live diffs, and `/usage` without consuming a model turn.
- **Decision:** Start Phase 1–2 POC with headless `stream-json` plus ephemeral `--settings` (`useG1Credits: false`, `enableTerminalSandbox: true`, `allowNonWorkspaceAccess: false`, `agentMode: "accept-edits"`, Windows `regex:` deny rules) and explicit soft-deny detection. Target `agy acp --process-per-session --sandbox` for Phase 6+ desktop interactive approvals.
- **Alternatives Considered:** Jumping straight to ACP in Phase 1 (adds JSON-RPC client complexity before validating subscription auth and sandbox basics); using `--dangerously-skip-permissions` (strictly rejected).
- **Consequences:** Minimal, fast-to-validate Phase 1 adapter with clear upgrade path for desktop UX.

## ADR-003: Disable and Defer Gemini Secondary Reviewer for MVP (Phases 1–2)
*(Extended by **ADR-010**: Google Gemini and Claude are now selectable primary Supervisors alongside ChatGPT, scheduled for later phases after Phases 1–2.)*
- **Status:** Accepted
- **Context:** Official migration docs confirm legacy `gemini-cli` has been succeeded by Antigravity CLI (`agy`). Personal Google AI Pro/Ultra plans do not include free standalone Gemini Developer API (`GEMINI_API_KEY`) access.
- **Decision:** Mark Gemini reviewer **disabled/deferred** for Phases 1–2. MVP operates with ChatGPT (Supervisor/Reviewer) + Antigravity (Developer). In Phase 9, evaluate a separate read-only `agy` reviewer session (`--mode plan` + explicit write/command deny rules verified via negative test) or owner-approved API key billing.
- **Alternatives Considered:** Assuming AI Pro grants free Gemini API key access (factually false); unverified read-only reviewer claim (rejected).
- **Consequences:** Keeps MVP truthful and unblocked while preserving a clean adapter slot for Phase 9.

## ADR-004: Windows DPAPI Encrypted Storage for Phase 1; Electron `safeStorage` for Phase 3+
- **Status:** Accepted
- **Context:** ChatGPT SIWC tokens must never be saved in plaintext workspace files, SQLite, logs, or renderer memory. Phase 1 has no Electron runtime yet.
- **Decision:** Store Phase 1 ChatGPT credential records encrypted with Windows DPAPI (`CurrentUser` scope) under `%LOCALAPPDATA%\NexusAIIDE\poc-auth\` (outside the workspace). In Phase 3+, transition to Electron `safeStorage` in the privileged main process.
- **Alternatives Considered:** Plaintext JSON in user profile (insufficient protection on Windows); pulling in `keytar`/native addon in Phase 1 (unnecessary native build risk given missing MSVC Build Tools).
- **Consequences:** Zero native addon compilation needed in Phase 1; strong OS-user-scoped encryption at rest.

## ADR-005: Defer `git init` and Avoid PowerShell `.ps1` Shims
- **Status:** Accepted
- **Context:** Master Plan Section 0 requires owner approval before initializing a new Git repository. On this host, PowerShell execution policy is `Undefined` across all scopes (effective `Restricted`), which blocks `npm.ps1`.
- **Decision:** Leave `.git` uninitialized until explicit owner approval. Invoke `npm.cmd`, `npx.cmd`, `node.exe`, `git.exe`, and `agy.exe` directly via `child_process.spawn` with explicit `argv` arrays (`shell: false`), never relying on PowerShell `.ps1` shims.
- **Alternatives Considered:** Running `git init` proactively (violates Master Plan Section 0); modifying system PowerShell policy automatically (out of scope, requires owner consent).
- **Consequences:** Clean governance boundary and reliable Windows subprocess execution without weakening system policy.

## ADR-006: Mitigate Missing MSVC Build Tools / Python Before Phases 3–10
- **Status:** Accepted
- **Context:** Host has no Visual Studio Build Tools (`vswhere`/`cl`/`msbuild`/`cmake`) and no Python installation. This does not affect Phase 1–2 (pure Node.js JS), but can affect native Electron addons (`better-sqlite3` if no prebuilt binary matches, and `node-pty` in Phase 10).
- **Decision:** Record as deferred blocker `B-006`. For SQLite (Phase 3/7), evaluate Node 26 built-in `node:sqlite` or prebuilt Electron-ABI packages first. Document MSVC Build Tools + Python installation as an owner prerequisite prior to Phase 10 (`node-pty`).
- **Alternatives Considered:** Installing heavy C++ build tools now (unnecessary for Phase 0/1).
- **Consequences:** Keeps Phase 1 lightweight and avoids surprise build failures later.


## ADR-007: Pipe DPAPI Payloads and Browser URLs Strictly via `stdin`
- **Date:** 2026-12-26 | **Status:** Accepted
- **Context:** Passing OAuth URLs, `id_token_hint`, or base64 token blobs via PowerShell `argv` exposes them to process listings and risks `&`/quoting corruption.
- **Decision:** Both `dpapi-store.js` and `openSystemBrowser()` invoke `powershell.exe -NoProfile -NonInteractive -Command` with `shell: false` and pass payloads strictly over `stdin` (reading DPAPI output over `stdout`).
- **Consequences:** Zero secrets in `argv` or environment variables; no shell-escaping bugs.

## ADR-008: Add Explicit `poc-auth` Deny Rules to Antigravity Ephemeral Settings
- **Date:** 2026-12-26 | **Status:** Accepted
- **Context:** Although Windows AppContainer blocks `run_command` writes outside workspace and `allowNonWorkspaceAccess: false` soft-denies non-`%TEMP%` `write_file`, Nexus's DPAPI credential store deserves explicit defense-in-depth protection.
- **Decision:** `buildEphemeralSettings()` injects `read_file(<poc-auth>)` and `write_file(<poc-auth>)` into `permissions.deny` on every `agy.exe` invocation.
- **Consequences:** Explicit policy barrier protecting ChatGPT token blobs from the coding agent runtime.

## ADR-009: Treat `%TEMP%` as Writable by Antigravity `write_file`
- **Date:** 2026-12-26 | **Status:** Accepted
- **Context:** Live Phase 1 testing confirmed `agy`'s built-in `write_file` overwrote a canary inside `%TEMP%`, whereas both `write_file` and `run_command` were blocked on a non-`%TEMP%` sibling directory under `%LOCALAPPDATA%`.
- **Decision:** Document `%TEMP%` as an allowed scratch boundary (matching official docs). Never place secrets, credentials, or production repositories inside `%TEMP%`, and run outside-workspace negative security tests against non-`%TEMP%` paths.
- **Consequences:** Accurate threat model and reliable Phase 2/12 security tests.


## ADR-010: Multi-Provider Selectable Supervisor (ChatGPT, Gemini, Claude) with Fixed Antigravity Developer Agent
- **Date:** 2026-12-26 | **Status:** Accepted
- **Context:** The owner finalized the agent architecture so **ChatGPT** is no longer permanently assumed to be the sole primary Supervisor. Users must be able to select **ChatGPT**, **Google Gemini**, or **Claude** as the single active primary Supervisor while **Google Antigravity** remains the fixed Developer Agent.
- **Decision:**
  1. Support three selectable Supervisors (**ChatGPT**, **Google Gemini**, **Claude**) — exactly **one active** per project at a time — handling discussion, requirements, architecture, planning, task/prompt generation, workspace analysis, review of Antigravity's code and tests, correction prompts, gate approval, and next-task assignment.
  2. Keep **Google Antigravity** as the **fixed Developer Agent** across all Supervisor choices.
  3. Permit Supervisor switching only at **safe task boundaries** (never mid-write), preserving requirements, approved architecture, completed phases, current task status, technical decisions, and implementation/review reports via shared project memory, with separate per-provider auth and conversation sessions, never starting duplicate implementation tasks.
  4. Enforce official-only integrations: ChatGPT (SIWC + eligible plan usage), Gemini (official authorized integration or permitted runtime), Claude (official Anthropic API or permitted unmodified Claude Code), Antigravity (unmodified CLI or ACP). No credential extraction, undocumented OAuth reuse, limit bypass, or automatic paid API billing. Unvalidated providers appear **unavailable / requiring configuration**.
  5. Keep Phase 1 focused strictly on ChatGPT + Antigravity (already completed & live-verified) and Phase 2 on their autonomous dual-agent communication. Schedule Gemini (Phase 9) and Claude (Phase 13) adapters later. Phase 1's `ProviderAdapter v1` contract already supports all three Supervisors without breaking changes.
- **Consequences:** Future-proof, vendor-neutral supervision layer; zero churn to Phase 1 code or completed verification gates.


## ADR-011: Hybrid Electron IPC + Loopback Express.js Backend (Scheduled for Phase 3)
- **Date:** 2026-12-26 | **Status:** Accepted
- **Context:** The owner finalized the full technology stack to include **Express.js** alongside Electron.js, React.js, Tailwind CSS, Node.js, SQLite, Socket.IO/SSE, Monaco Editor, Xterm.js, and JavaScript.
- **Decision:** Adopt a hybrid backend starting in **Phase 3**: Express.js provides modular local REST APIs + SSE/Socket.IO event streaming, while Electron IPC handles privileged desktop operations (native dialogs, `safeStorage`, window/app lifecycle). Bind Express strictly to `127.0.0.1` with per-launch local authorization, strict Origin/Host checks, Zod validation, and zero unrestricted filesystem/credential/terminal routes. Keep **Phase 2** focused on the transport-independent orchestration engine under `packages/core/`.
- **Alternatives Considered:** IPC-only backend (diverges from finalized Express.js stack); exposing Express on all interfaces or without auth (rejected for severe local-machine security risk).
- **Consequences:** Clean API boundaries, testable headless orchestration in Phase 2, and easy reuse by both Electron IPC and Express routes in Phase 3.


## ADR-012: Per-Task Local Checkpointing, Deterministic Verification Gate Override & JSONL Run Journal
- **Date:** 2026-12-26 | **Status:** Accepted
- **Context:** During Live Phase 2 Run 1, ChatGPT strictly rejected Task 2 because Task 1's verified files remained untracked in `git status` and missing from `git diff`. Additionally, Phase 2 required crash-resilient state recovery and protection against erroneous Supervisor `PASS` verdicts.
- **Decision:**
  1. Support optional `autoCheckpointOnVerify` using `createSafeLocalCheckpoint()`, which stages ONLY explicitly validated non-secret relative paths (never `git add -A`, never pushes) so sequential tasks see clean per-task diffs.
  2. Report `trackedModifiedFiles` and `untrackedNewFiles` separately in the evidence bundle alongside `fileSnippets` so reviewers clearly distinguish newly created files from edits to tracked files.
  3. Enforce an authoritative deterministic verification gate in `AutonomousOrchestrator`: if any `required: true` verification check fails or `outOfScopeChangedFiles` is non-empty, `PASS` is overridden/blocked.
  4. Persist redacted run events, agent messages, verification results, and reviews to an append-only JSONL journal (`run-journal.jsonl`) with atomic `project-state.json` snapshots; on restart, reconcile in-flight states to `BLOCKED` (`recoveryRequired: true`) so write tasks are never duplicated automatically.
- **Consequences:** Clean task-scoped review evidence, zero accidental secret staging, and fail-closed crash recovery — proven live in Phase 2 Run 2 (`PROJECT_COMPLETE`).


## ADR-013: Main-Process Token Custody & Narrow Preload Bridge
- **Date:** 2026-12-26 | **Status:** Accepted
- **Context:** Phase 3 introduced the loopback Express backend (`127.0.0.1`) with per-launch bearer authorization (`x-nexus-auth`).
- **Decision:** Keep the `x-nexus-auth` token strictly inside the Electron main process. Renderer code invokes named `window.nexus` preload methods (`apiRequest`, `workspace*`, `fs*`, `git*`), which are Zod-validated in `register-ipc.js` and forwarded by the main process. SSE events are bridged from main to renderer over `nexus:event`.
- **Consequences:** Renderer XSS or untrusted Markdown cannot exfiltrate or reuse the backend bearer token directly.


## ADR-014: Local-Only Monaco Workers & Pure React SafeMarkdown
- **Date:** 2026-12-26 | **Status:** Accepted
- **Context:** Phase 4 required Monaco Editor and Phase 5 required Markdown rendering of untrusted AI responses under a strict CSP (`script-src 'self'`).
- **Decision:** Bundle Monaco language/editor workers locally via Vite `?worker` imports (`monaco-workers.js`) with zero CDN scripts. Render AI Markdown in `SafeMarkdown.jsx` using pure React elements (no `dangerouslySetInnerHTML`, no raw HTML execution, only `http:`/`https:` links).
- **Consequences:** Strict CSP remains intact without `unsafe-eval` or remote script origins.


## ADR-015: Versioned JSON Local Persistence Prepared for SQLite Migration
- **Date:** 2026-12-26 | **Status:** Accepted
- **Context:** Phases 4–5 needed persistent workspace state, tab layout, and multi-turn AI conversations before the full SQLite database schema phase.
- **Decision:** Persist versioned JSON stores (`%LOCALAPPDATA%\NexusAIIDE\app-state\state.json` and `%LOCALAPPDATA%\NexusAIIDE\conversations\conversations.json`) via atomic temp-file renames, corruption backup recovery, and startup reconciliation of interrupted `streaming` messages. Keep provider DPAPI credentials isolated in `%LOCALAPPDATA%\NexusAIIDE\poc-auth\`.
- **Consequences:** Crash-safe local persistence today with clean service boundaries (`AppStateStore`, `ConversationStore`) ready for SQLite in Phase 7.


## ADR-016: Electron 45.8.2 & Node.js `--permission` Verification Isolation
- **Date:** 2026-12-26 | **Status:** Accepted
- **Context:** Electron 36 reached end-of-support, `process.execPath` inside Electron points to `electron.exe`, and allowlisted `node --test` needed filesystem/process isolation.
- **Decision:** Upgrade to Electron `45.8.2`, probe standalone `node.exe` via `discoverTrustedNodeRuntime()`, and run verification under `node --permission --allow-fs-read=<safeRoot> --allow-fs-write=<safeRoot> --test --test-isolation=none` with stripped `env` and Windows process-tree tracking.
- **Consequences:** Supported Electron runtime, zero accidental Electron-as-Node test execution, and enforceable FS/child-process boundaries on Node 26.


## ADR-017: Privileged IPC-Only Approval Resolution & Single-Use Binding
- **Date:** 2026-12-26 | **Status:** Accepted
- **Context:** Renderer-supplied booleans or HTTP endpoints cannot safely authorize developer execution or verification commands.
- **Decision:** `ApprovalService` enforces single-use, time-bounded approvals bound to `taskId`, `planRevision`, `workspaceId`, and `action`, resolvable solely via `nexus:approval-resolve` (`privilegedCaller: true` injected in Electron main).
- **Consequences:** Generic `nexus:api-request` and loopback Express cannot bypass or replay approvals.


## ADR-018: Mobile Companion (Phases 15–20) & AI Asset Studio Boundaries
- **Date:** 2026-12-26 | **Status:** Accepted
- **Context:** Roadmap updated to include a future React Native/Expo mobile companion while preserving local-first security and AI Asset Studio extensibility.
- **Decision:** Document Phases 15–20 in `Nexus-AI-IDE-Master-Execution-Plan.md` with strict prohibitions on exposing loopback Express publicly or sending raw provider tokens to mobile clients.
- **Consequences:** Clear security boundaries before mobile implementation begins.


## ADR-019: Authoritative State Machine, Owner Dialog Confirmation & Disposable-Fixture Verification (Phase 6.1)
- **Date:** 2026-12-27 | **Status:** Accepted
- **Context:** Phase 6 security review identified gaps in state-transition enforcement, renderer-only IPC approvals, stale verification checks, cancellation lock races, and `node --permission` sufficiency for untrusted code.
- **Decision:** Enforce `ALLOWED_RUN_TRANSITIONS`, `verifiedEvidenceDigest` freshness, `actionDigest` + native `dialog.showMessageBox` owner confirmation, per-`runId` process tracking with lock retention on unverified termination, and disposable-fixture-only verification until OS/container sandboxing is available.
- **Consequences:** Fail-closed orchestration and honest isolation enforcement without weakening existing Phase 1–6 integrations.



---

## ADR-011: Built-in `node:sqlite` (`DatabaseSync`) for Authoritative Local Persistence (Phase 7)
- **Context:** Electron 45.8.2 embeds Node `v24.24.0` and the host runs Node `v26.15.1`. Both ship `node:sqlite` (`DatabaseSync`) natively.
- **Decision:** Use `node:sqlite` with WAL mode (`journal_mode = WAL`), `foreign_keys = ON`, explicit `transaction()` helpers, and versioned migrations in `packages/core/persistence/migrations.js`. Keep all OAuth/refresh tokens in Windows DPAPI (`safeStorage` / `dpapi-store.js`), never in SQLite.
- **Trade-offs:** Eliminates native C++ compilation (`better-sqlite3` / `node-gyp`) and Electron ABI mismatch risks across Windows upgrades while maintaining synchronous transactional guarantees.

## ADR-012: SQLite-Backed `TaskQueue` & `AutonomousWorkflowEngine` (Phase 8)
- **Context:** Multi-task autonomous execution requires durable queueing, idempotency, single-writer concurrency, and restart recovery without silent re-execution.
- **Decision:** Persist `task_queue`, `operation_intents`, `recovery_records`, and `run_events` (with monotonic `seq`) in SQLite; enforce `concurrency = 1` per project, `max_corrections = 3`, `PHASE_GATE` stops, and `BLOCKED` recovery reconciliation on startup.

## ADR-013: `VerificationAdapterRegistry`, `ReviewEngine` & Honest `GeminiSupervisorAdapter` (Phase 9)
- **Context:** Supervisors must not override failed tests, stale evidence, or acceptance-test weakening, and Gemini must only be enabled via an official authorized runtime.
- **Decision:** Enforce deterministic completion gates in `ReviewEngine`, detect `.skip` / deleted assertions in `VerificationAdapterRegistry`, and implement `GeminiSupervisorAdapter` using `where.exe gemini` discovery — reporting `unavailable` when no official CLI/runtime is installed on the host.


## Phase 10–14 Architectural Decisions (2026-12-27)

- **ADR-10-01 (`node-pty` + `@xterm/xterm`):** Selected `node-pty@1.1.0` with prebuilt Windows ConPTY/WinPTY binaries (`npmRebuild: false` + `asarUnpack: ["node_modules/node-pty/**/*"]`) to avoid requiring MSVC Build Tools / Python on the host while keeping manual terminals strictly isolated from AI verification.
- **ADR-10-02 (`CheckpointService`):** Implemented Git-backed workspace checkpoints (`refs/nexus-checkpoints/*` / stash-based) so autonomous runs and manual refactors can be previewed and restored safely without altering main branch history.
- **ADR-11-01 (`ExecutionPolicyService` & SQLite v3):** Persisted per-project `execution_policies` and `execution_budgets` in SQLite (`nexus.db`) Migration v3; opt-in `AUTONOMOUS` mode requires privileged `nexus:policy-approve` confirmation and enforces server-side task, correction, runtime, and cost budgets.
- **ADR-12-01 (`SecurityAuditService`):** Added live `GET /api/security/audit` reporting real runtime posture (loopback binding, DPAPI storage, `BLOCKED_ISOLATION_UNAVAILABLE` when Docker is absent, and zero paid API fallbacks).
- **ADR-13-01 (`ClaudeSupervisorAdapter` & `AssetStudioService`):** Registered `ClaudeSupervisorAdapter` using `where.exe claude` fail-closed discovery (`unavailable` when absent); `AssetStudioService` validates uploads and rejects executable MIME types/extensions.
- **ADR-14-01 (`electron-builder` Beta Packaging):** Configured `electron-builder --win --x64` for `0.2.0-beta.1` (`BETA_RELEASE` / `DESKTOP_PREVIEW`, unsigned NSIS installer), wiring `app.getVersion()` from Electron `main.js` into `/api/app/info`.
