# Current Task — Phase 1 Proof of Concept

**Status:** `IN_PROGRESS`  
**Branch:** `feature/phase-1-subscription-integration` (from `main` @ `8f3826f1b3a20b83b3d7fdd06524460382f7087d`)  
**Preceding Phase:** Phase 0 — Discovery and Specification (`COMPLETED`, 2026-12-26)  
**Owner Authorization:** Approved (2026-12-26) — local commits only; no merge/push until confirmed.

---

## Objective

Build a minimal, pure-Node.js (ESM JavaScript) subscription integration proof of concept validating that **both** primary providers work live through officially supported subscription flows on this Windows 11 machine, with zero paid API fallback and zero desktop UI scaffolding.

## In Scope

1. Initialize minimal root `package.json` (`"type": "module"`, dependencies: `zod`, `jose`, devDependency: `vitest`) and `.gitignore`.
2. Implement Provider Adapter v1 contract + Zod event schemas (`packages/shared/`).
3. Implement **ChatGPT SIWC Adapter** (`packages/providers/chatgpt/`):
   - OIDC discovery, persistent `ext_agent_host_id` (`urn:ietf:params:oauth:jwk-thumbprint:...` or `urn:uuid:...`).
   - Dynamic public client registration (`dynamic_agent_client` -> save issued `client_id`), `127.0.0.1` loopback callback, PKCE `S256`, `state`/`nonce`.
   - JWKS RS256 ID-token validation + mandatory `chatgpt.tokens.use.direct` scope check.
   - Windows DPAPI (`CurrentUser`) encrypted credential store in `%LOCALAPPDATA%\NexusAIIDE\poc-auth\` (outside workspace).
   - `GET /v1/models` (`visibility === "list"`), `POST /v1/responses` (`store: false`, `stream: true`) waiting for `response.completed`, serialized refresh, revocation, and structured error mapping.
4. Implement **Antigravity CLI Adapter** (`packages/providers/antigravity/`):
   - Safe executable detector (`PATH` + `C:\Users\DELL\.gemini\bin\agy.exe`) and version check.
   - Direct `spawn(argv, cwd, { shell: false })` with ephemeral `--settings` (`enableTerminalSandbox: true`, `allowNonWorkspaceAccess: false`, `useG1Credits: false`, `agentMode: "accept-edits"`, Windows `regex:` deny rules), `--sandbox`, `--print-timeout`, `--conversation <id>`.
   - Incremental NDJSON `stream-json` parser capturing allowlisted events + soft-deny detection (`stderr` / `tool_info.error`).
   - Windows process-tree cancellation (`taskkill /PID <pid> /T /F` strictly on Nexus PID + post-kill verification).
5. Implement deterministic mock providers (`packages/providers/mock/`).
6. Implement opt-in live smoke runner (`tools/poc/phase1-smoke.js`) producing redacted evidence output.
7. Write deterministic unit tests (`tests/unit/`).

## Out of Scope (Non-Goals)

- No Electron, React, Vite, Tailwind, Monaco, xterm.js, or SQLite.
- No Phase 2 dual-agent autonomous loop yet.
- No Gemini reviewer integration (disabled for Phase 1–2 MVP).
- No `git push`, no paid API keys, no `--dangerously-skip-permissions`, no touching `~/.gemini/` credential files.

## Proposed Minimal File Layout

See [docs/ARCHITECTURE.md](../docs/ARCHITECTURE.md#4-proposed-minimal-file-layout-for-phase-1-poc) for the complete file tree.

## Phase 1 Verification Checklist & Commands

Use `npm.cmd` (or `node.exe`) because PowerShell execution policy currently blocks `npm.ps1`.

### 1. Deterministic Unit Tests (Automated — No Live Auth Needed)
```powershell
npm.cmd test
```
Expected: All unit tests in `tests/unit/siwc-auth.test.js`, `tests/unit/antigravity-parser.test.js`, and `tests/unit/dpapi-store.test.js` pass.

### 2. Opt-In Live Smoke Tests (Requires Owner Presence & Consent)
```powershell
# A. ChatGPT SIWC interactive sign-in (opens system browser; owner consents to ChatGPT plan usage)
node tools/poc/phase1-smoke.js chatgpt-login

# B. ChatGPT model discovery + streaming /v1/responses roundtrip (confirms response.completed)
node tools/poc/phase1-smoke.js chatgpt-roundtrip

# C. Antigravity executable check + login status + quota check (no file writes)
node tools/poc/phase1-smoke.js agy-status

# D. Antigravity bounded file-creation task in a NEW disposable folder with --sandbox & useG1Credits:false
node tools/poc/phase1-smoke.js agy-task

# E. Antigravity process-tree cancellation verification
node tools/poc/phase1-smoke.js agy-cancel
```

## Phase 1 Exit Gate Acceptance Criteria

1. Owner personally completes SIWC browser login; issued `client_id` stored encrypted outside workspace; `id_token` verified against JWKS; `chatgpt.tokens.use.direct` confirmed in granted scopes.
2. `GET /v1/models` returns account-specific model list (`visibility === "list"`); `POST /v1/responses` streams and completes with `response.completed` using ChatGPT Plus plan usage (no API key, no paid fallback).
3. SIWC error/quota handling verified (deterministic tests + recorded live behavior/limits link).
4. Antigravity adapter detects `agy.exe` v`1.6.4`, verifies `login --status` exit `0`, and records `agy usage --json` output shape.
5. One bounded `agy` task in a disposable folder creates the expected file, emits valid `stream-json` events, captures local diff, respects `useG1Credits: false`, and verifies sandbox/soft-deny behavior (no outside-workspace modifications).
6. Process cancellation terminates the spawned `agy.exe` process tree cleanly and confirms PID exit.
7. Deterministic unit tests pass; redacted Phase 1 report distinguishes live tests, simulated failures, and untested items.
8. Zero secrets, tokens, or raw emails committed or written to logs/reports.
