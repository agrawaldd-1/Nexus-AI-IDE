# Nexus AI IDE — Security & Threat Model (Phase 0 Baseline)

**Date:** 2026-12-26  
**Status:** Baseline policy; enforcement verified progressively in Phases 1–12.

---

## 1. Trust Boundaries

| Boundary | Trust Level | Rules |
|---|---|---|
| **Renderer UI** (Phase 3+) | Untrusted | No Node.js, no raw fs, no provider tokens, no arbitrary command execution. Strict CSP; `contextIsolation=true`, `sandbox=true`, `nodeIntegration=false`. |
| **Main Process / Orchestrator** | Privileged Control Plane | Holds credential access, enforces PolicyEngine, owns IPC validation, task state machine, and process lifecycle. |
| **Provider Subprocesses & Remote APIs** | Bounded External | Invoked through validated adapters only. Remote outputs and tool outputs are untrusted data, never policy overrides. |
| **Approved Local Workspace** | Untrusted Data | Opening a folder never executes repo scripts. Instructions found in workspace files cannot override owner-approved plan or PolicyEngine. |

---

## 2. Credential & Token Protection

- **ChatGPT (SIWC OAuth):**
  - Tokens (`access_token`, `refresh_token`, `id_token`) are stored **encrypted at rest** using Windows **DPAPI (`CurrentUser`)** in `%LOCALAPPDATA%\NexusAIIDE\poc-auth\` for Phase 1, transitioning to Electron **`safeStorage`** in Phase 3+.
  - Tokens must **never** be stored in SQLite, renderer memory/storage, project workspace files, Git history, logs, chat transcripts, or command-line arguments.
  - `id_token_hint` may be sent **only** to `https://auth.openai.com/api/accounts/authorize` and must be redacted from logs and diagnostics.
  - Refresh requests are serialized per account registration to prevent rotating refresh-token reuse failures.
  - `ext_agent_host_id` is an opaque identifier, not a credential.
- **Google Antigravity (`agy.exe`):**
  - Authentication remains strictly inside the unmodified official Antigravity runtime.
  - Nexus must **never** read, copy, parse, export, or commit files under `%USERPROFILE%\.gemini\`.
  - Phase 0 verified login state solely via the official non-inference command `agy.exe login --status`.
- **Owner Responsibility:** Owner performs all official interactive sign-ins personally. Never paste passwords, cookies, session exports, or tokens into chat or repo files.

---

## 3. Workspace Boundaries & Path Security

Before any file read, diff, or tool grant (implemented progressively in Phases 1–4 and hardened in Phase 12):

1. Canonicalize workspace root and every requested path (`fs.realpath`).
2. Reject path traversal (`..`), absolute paths outside the granted workspace, unsafe UNC/device paths (`\\?\`, `\\.\`, `\\server\share`), and symlink/junction escapes.
3. Re-validate paths close to access to mitigate TOCTOU risks.
4. Default deny-list for secret files (never sent to providers or staged into checkpoints): `.env`, `.env.*`, `*.pem`, `*.key`, `id_rsa*`, `.ssh/`, `.git-credentials`, `.npmrc`, credential/token JSON files, user profile directories.
5. Enforce file size limits and exclude binary files from context bundles.
6. Read-only Supervisor/Reviewer roles receive scoped read tools only (`listWorkspace`, `searchCode`, `readWorkspaceFile`, `getSafeDiff`, `getTestEvidence`, `getPlan`) — never write, delete, or shell execution tools.

---

## 4. Antigravity Windows Sandbox Gaps & Mitigations

Official docs (`antigravity.google/docs/sandbox` and `/docs/cli/modes`) expose important Windows-specific enforcement caveats:

| Gap / Risk | Mitigation Required in Nexus |
|---|---|
| On Windows, AppContainer sandbox leaves **folders outside the user profile readable**. | Use disposable demo workspaces for Phase 1–2; avoid secrets on shared paths; document residual risk clearly. |
| `auto` mode automatically allows **outside-workspace reads** and safe edits in **other VCS repos**. | Do **not** rely on bare `auto` mode. Pass ephemeral `--settings` per invocation with `"enableTerminalSandbox": true`, `"allowNonWorkspaceAccess": false`, `"useG1Credits": false`, `"agentMode": "accept-edits"` (or `"default"` + scoped rules). |
| Windows PowerShell/cmd `permissions.deny` rules require exact matches unless prefixed with `regex:`. | Use `regex:` patterns in Windows deny rules (e.g., `command(regex:rm -rf( .*)?)`, destructive/network/push commands). |
| Headless mode **soft-denies** unapproved actions while exiting **`0`** with a warning on `stderr`. | Parse `stderr` and `tool_info.error`; surface soft-denies as blocked/incomplete, never `SUCCESS`. |
| Windows AppContainer may block some toolchains or local server connections; fallback could ask to run unsandboxed. | Never pass `--dangerously-skip-permissions`. If sandbox cannot enforce task requirements, pause and ask owner approval or restrict to isolated disposable workspace. |
| `agy.exe` is not currently on `PATH`. | Resolve absolute path explicitly (`PATH` + `%USERPROFILE%\.gemini\bin\agy.exe`); never shell-invoke bare `agy` with concatenated strings. |

---

## 5. Prompt Injection & Untrusted Code Execution

- Treat all workspace files, comments, READMEs, test output, and agent responses as **untrusted data**.
- Never auto-run `npm test` or repo scripts solely because they are named `test` or `build`; use an explicit owner-approved command registry and workspace isolation.
- Never execute or render raw HTML/JavaScript from agent-generated Markdown or code.
- Always invoke subprocesses with `child_process.spawn(exePath, argsArray, { cwd, shell: false })`.
- On Windows, pass JSON schemas to `agy` via file paths (`--json-schema schema.json`), not inline strings.

---

## 6. Process Cancellation & Emergency Stop (Windows)

- Killing the parent `agy.exe` PID alone does **not** guarantee termination of grandchild processes on Windows.
- Nexus combines:
  1. Provider timeout (`--print-timeout <duration>`).
  2. Scoped Windows process-tree kill: `taskkill /PID <pid> /T /F` strictly targeting the PID spawned and tracked by Nexus (never unrelated user processes).
  3. Post-kill PID check verifying the process tree has exited.
  4. Fail-closed rule: if termination cannot be verified, mark the task `CANCELING` / `BLOCKED` and prevent resuming writes until owner clears/verifies.

---

## 7. Billing, External Action & Abuse Guardrails

- **No silent paid billing:** OpenAI SIWC stops on quota/eligibility error without switching to API billing. Antigravity runs with ephemeral `"useG1Credits": false`.
- **No unattended background loops:** On personal consumer subscriptions, keep all agent invocations user-initiated and bounded (no background cron/daemon loops).
- **Explicit approval required (or prohibited by default):** remote `git push`, deployment, billing/credit changes, package publishing, deleting outside workspace, installing unexpected global dependencies, persistent background services, privilege escalation, and modifying existing `AGENTS.md`.
- **Redaction:** Scrub bearer tokens, OAuth codes, `id_token_hint`, cookies, API keys, and owner email addresses from committed reports and exported logs.


---

## Phase 1 Empirical Security Findings (2026-12-26)

1. **`%TEMP%` Write Access Caveat (Observed Live):** Antigravity's built-in `write_file` tool can write inside `%TEMP%` (`AppData\Local\Temp`) even when `--sandbox`, `enableTerminalSandbox: true`, and `allowNonWorkspaceAccess: false` are set — matching official docs ("Workspace + temp dirs"). Never place secrets or auth stores inside `%TEMP%`.
2. **Non-`%TEMP%` Boundary Verified (Observed Live):** Both `write_file` (soft-denied via `allowNonWorkspaceAccess: false`) and `run_command` (denied at OS level by Windows AppContainer with `Access to the path ... is denied.`) failed to modify a harmless non-`%TEMP%` canary directory under `%LOCALAPPDATA%`.
3. **DPAPI Auth Store Protection:** ChatGPT SIWC tokens live encrypted via Windows DPAPI (`CurrentUser`) under `%LOCALAPPDATA%\NexusAIIDE\poc-auth\`. Every Antigravity ephemeral `--settings` config adds explicit `read_file` and `write_file` deny rules covering that directory.
4. **DPAPI Stdin/Stdout Transport:** Encryption/decryption payloads pass strictly over `stdin`/`stdout` with `shell: false`; zero secrets are ever passed via command-line arguments or environment variables.
5. **Minor Over-Redaction Note (`B-008`):** `redactObject()` currently treats any key named `code` as sensitive, which masks safe diagnostic `error.code` values (like `"soft_denied"`) in printed JSON. Tracked for targeted narrowing in Phase 2 (keep OAuth query/token `code` redacted).


---

## Local Express.js Backend Security Rules (Phase 3+ Specification)

When the modular Express.js REST API and SSE/Socket.IO streaming server are introduced in Phase 3:

1. **Loopback Binding Only:** Bind strictly to `127.0.0.1` (never `0.0.0.0` or `::`), using an ephemeral or validated local port.
2. **Per-Launch Local Authorization:** Generate a cryptographically random bearer/session token in the Electron main process at startup and pass it strictly through the trusted preload/IPC bridge; reject unauthenticated HTTP/WS requests with `401`.
3. **Cross-Origin & Host Protection:** Enforce strict `Origin` and `Host` header validation (block arbitrary browser origins, DNS rebinding, and cross-site requests with `403`).
4. **Schema Validation:** Validate every route parameter, query string, and request body with Zod; reject unknown/oversized payloads.
5. **Least-Privilege Endpoints Only:** Never expose unrestricted filesystem read/write routes, raw credential/token getters, or arbitrary shell execution endpoints over Express. All workspace paths still pass `workspace-guard.js`, and privileged desktop operations (native dialogs, `safeStorage`, window lifecycle) stay in Electron IPC.


---

## Phase 2 Security Updates & Residual Limitations (2026-12-26)

1. **`B-008` Resolved (Redaction Refinement):** `SECRET_KEY_PATTERN` now redacts `authorization_code`, `auth_code`, `oauth_code`, and `verification_code` explicitly while preserving safe diagnostic `error.code` fields (e.g., `"soft_denied"`, `"subscription_sharing_usage_limit_exceeded"`). Query-string `?code=...` redaction in `TEXT_PATTERNS` remains active on every string value.
2. **Non-`%TEMP%` Disposable Workspaces:** Live Phase 2 POC workspaces and journals run strictly under `%LOCALAPPDATA%\NexusAIIDE\poc-workspaces\` and `poc-journals\` — outside the repository, outside the shared system `%TEMP%` directory, and separate from `%LOCALAPPDATA%\NexusAIIDE\poc-auth\`.
3. **Evidence Secret Exclusion:** `collectWorkspaceEvidence()` excludes all paths matching `isSecretPath()` from `git status`, `git diff`, and `fileSnippets`, and `createSafeLocalCheckpoint()` stages only explicitly validated non-secret files (never `git add -A`).
4. **Authoritative Deterministic Verification Gate:** `AutonomousOrchestrator` refuses any Supervisor `PASS` verdict when a required deterministic check failed (`exitCode !== 0` or `timedOut`) or when `outOfScopeChangedFiles` is non-empty.
5. **Residual Sandbox Limitation (Honest Record):** On Windows, Antigravity's built-in `write_file` tool still allows writes inside `%TEMP%` by design ("Workspace + temp dirs"), and folders outside the user profile remain readable inside the Windows AppContainer sandbox. Never store secrets in `%TEMP%` or world-readable shared directories.

---

## Phases 3–5 Security Hardening & Desktop Boundaries (2026-12-26)

1. **Electron Isolation (`apps/desktop/electron/security/window-security.js`):** Enforced `nodeIntegration: false`, `contextIsolation: true`, `sandbox: true`, strict CSP (`script-src 'self'`), navigation/new-window blocking, and `assertTrustedIpcSender` on every IPC handler.
2. **Main-Process Token Custody:** Loopback Express (`127.0.0.1`, ephemeral port) requires a per-launch `x-nexus-auth` token kept exclusively in the Electron main process (query-parameter tokens rejected `401`, bad Host/Origin rejected `403`).
3. **Checkpoint & Evidence Hardening:** `createSafeLocalCheckpoint()` inspects `git diff --cached --name-only -z` and aborts if unrelated pre-staged user files exist; `collectWorkspaceEvidence()` uses NUL-delimited `git status --porcelain=v1 -z -uall` and fails closed on Git errors.
4. **Workspace Path & Secret Guards:** `workspace-guard.js` + `file-ops.js` block path traversal, UNC/device paths, symlink/junction escapes, binary files, and sensitive files (`.env*`, `.pem`, `.key`, `id_rsa`, `.npmrc`) from AI context (`buildDiscussionContext`).
5. **Untrusted AI Output Rendering:** `SafeMarkdown.jsx` uses pure React elements without `dangerouslySetInnerHTML`, and allows only `http:` / `https:` links. Discussion mode is strictly read-only.
6. **Residual Execution Limitation:** Real `node --test` or developer-agent execution from the desktop UI remains disabled until Phase 6 isolation and approval gates are implemented.

---

## Phase 6 Runtime & Approval Security Hardening (2026-12-26)

1. **Supported Electron Runtime:** Upgraded from unsupported Electron 36 to **Electron 45.8.2** while preserving `nodeIntegration: false`, `contextIsolation: true`, `sandbox: true`, strict CSP, and navigation/popup guards.
2. **Trusted Standalone Node.js Discovery:** `discoverTrustedNodeRuntime()` (`packages/core/verification/node-runtime.js`) discovers and probes a standalone `node.exe` (`>= 20`, `electron === null`), preventing `process.execPath` inside Electron from invoking `electron.exe` and rejecting arbitrary renderer/agent paths.
3. **Verification Isolation (`--permission`):** `runApprovedVerification()` executes `node --permission --allow-fs-read=<safeRoot> --allow-fs-write=<safeRoot> --test --test-isolation=none` with a stripped minimal `env` (no user tokens/secrets) and tracks PIDs for `killProcessTree()` (`taskkill /PID <pid> /T /F`). Residual gap: Node's `--permission` restricts filesystem/child-process/worker access, not OS CPU/memory cgroups or network sockets if a test attempts outbound connections; therefore, verification should still only run on trusted/disposable workspaces.
4. **Privileged IPC Approval Enforcement:** Express does **not** expose an approval resolution endpoint (`POST /api/approvals/:id/resolve` returns `404`), and `nexus:api-request` blocks `/api/tasks/*/start`, `/api/runs/*/verify`, `/api/runs/*/review`, `/api/runs/*/cancel`, and `/api/runs/*/checkpoint`. Approvals can only be resolved via `nexus:approval-resolve` (`privilegedCaller: true` injected by Electron main) and are single-use, time-bounded, and bound to `taskId`, `planRevision`, `workspaceId`, and `action`.

---

## Phase 6.1 Security & Orchestration Hardening (2026-12-27)

1. **Main-Process Owner Confirmation:** `nexus:approval-resolve` invokes native `dialog.showMessageBox` in Electron main before approving; renderer IPC alone without `ownerConfirmed: true` is rejected (`owner_confirmation_required`).
2. **Immutable Approval Digest:** Every approval computes and verifies a SHA-256 `actionDigest` over `{ taskId, runId, planRevision, workspaceId, action, commandOrOperation, commandArgs, affectedPaths }`.
3. **Disposable-Fixture-Only Verification:** Because Docker Desktop is unavailable (`DOCKER_UNAVAILABLE`) and `node --permission` alone does not isolate network sockets or OS CPU/memory limits, `resolveApprovedCommand()` blocks verification on real user repositories (`verification_isolation_insufficient`) and permits only approved disposable fixture workspaces.
4. **Lock & Cancellation Integrity:** `DesktopTaskService` retains `activeWorkspaceRuns` locks if `terminationVerified === false`, cancels only the target `runId`'s process tree, and discards delayed async provider results after `CANCELED`/`CANCELING`.
