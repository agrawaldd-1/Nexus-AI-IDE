# Nexus AI IDE — Master Execution Plan

**Version:** 1.2 | **Date:** 26 December 2026 | **Owner:** Darshan Agrawal  
**Target:** Windows-first, local-first desktop IDE for subscription-powered multi-agent software development  
**Status:** Architecture finalized (v1.2): selectable primary Supervisor (**ChatGPT**, **Google Gemini**, or **Claude** — one active at a time), fixed Developer Agent (**Google Antigravity**), and hybrid **Electron IPC + loopback Express.js** backend (scheduled Phase 3; Phase 2 remains transport-independent). Phase 1 live-verified ChatGPT and Antigravity integration.

## 0. Direct instructions to the implementing coding agent

You are the senior implementation engineer for Nexus AI IDE. Build an original, visually distinct application. The aim is not to clone Antigravity's interface or reimplement its proprietary coding engine. Build the coordination layer, local desktop workspace, project memory, review pipeline and user experience around supported AI integrations.

Read this entire plan before changing code. Inspect the current workspace and installed tools; preserve existing user work. If starting from an empty directory, initialize a new repository only with the owner's approval. Start with Phase 0 and Phase 1, NOT the full IDE. Each phase must include real implementation, tests, a local checkpoint, documentation, and an evidence-based report. Do not claim an integration works just because a mock, login screen or simulated response works.

Never request passwords, browser cookies, session exports, or raw OAuth secrets in the chat or repository. The owner must perform official sign-in personally. Never reuse credentials extracted from another app, scrape ChatGPT/Gemini web interfaces, impersonate official clients, reverse-engineer private endpoints, bypass account limits or approval prompts, or install modified provider harnesses. Do not automatically buy credits or fall back to paid API calls. Do not use this project as a raw model proxy for Antigravity. Never auto-push, deploy, delete outside the chosen workspace, or change account/billing settings. Pause if an operation needs human permission, an account is ineligible, a provider quota is reached, or a provider's security limits cannot be enforced.

For implementation, use JavaScript, not TypeScript. Prefer small readable modules, progressive delivery and git-style commits. Use native provider capabilities wherever possible, make provider adapters replaceable, and do not hardcode a model ID, command flag, URL, quota, entitlement, or undocumented protocol. Re-check official documentation and installed version before implementing any integration. Keep tests reproducible with deterministic mock adapters, and keep live smoke tests opt-in.

### Goal

Replace this manual workflow:

1. User discusses the project with ChatGPT.
2. User copies each generated prompt into Antigravity.
3. Antigravity implements the task, then the user pushes the code to GitHub.
4. ChatGPT reads the repository and reviews implementation.
5. User copies the next prompt into Antigravity, repeatedly.

With this autonomous workflow:

1. User discusses a project inside Nexus AI IDE with the selected Supervisor (**ChatGPT**, **Google Gemini**, or **Claude** — one active at a time).
2. Selected Supervisor creates requirements, architecture, milestones, task dependencies, and acceptance criteria.
3. User approves the overall plan, selects a workspace, configures permitted operations and resource limits.
4. Orchestrator assigns a bounded implementation task to the fixed Developer Agent (**Google Antigravity**).
5. Antigravity implements locally, emits execution events and a completion report.
6. Nexus gathers actual changed files, local Git diff, tool results and verified test evidence.
7. The selected Supervisor (and optionally an independent secondary reviewer in later phases) inspects relevant local evidence without a GitHub push.
8. Supervisor either accepts the task, issues a concrete correction prompt, or reports a blocker.
9. Orchestrator sends the correction to Antigravity automatically, within retry and cost limits.
10. After verified gates pass, mark the phase complete and automatically generate/assign the next approved task.
11. Repeat until the approved scope is complete, canceled, paused, blocked, or requires human approval.

Canonical automated workflow: `User → Selected Supervisor → Antigravity → Local implementation → Supervisor review → Corrections or verification → Next task`.

The user is the project owner, not a manual message relay. Show live task activity, concise agent messages, decisions, evidence, and approvals; do not present hidden model reasoning.

## 1. Provider integration and subscription requirements

### 1.1 ChatGPT (selectable Supervisor)

Use official Sign in with ChatGPT for eligible open-source / locally hosted applications with authorized ChatGPT plan usage. ChatGPT is the **first validated** selectable Supervisor (Phases 1–2), not permanently fixed as the sole Supervisor. Verify that this app/account/client qualifies, not just that identity sign-in is available. Identity alone is insufficient for inference. Follow the official open-source guide and current authorization/request contract exactly; implement a provider-compliant public-client registration, persistent client/host identity as required, OAuth/OIDC with PKCE and state, consent, token renewal/revocation, and eligible Responses API requests.

Use the system browser for sign-in. Bind any documented loopback callback securely and validate the callback state; never embed provider password collection. Store tokens only in OS-protected encrypted storage, accessible solely to the privileged main process. Do not store tokens in SQLite, renderer, git history, logs, chat, or project files. Expose safe account status, connect, disconnect and reauthenticate. Model availability must come from supported provider capability discovery or documented configuration.

Implement streaming chat, conversation continuity owned by Nexus, structured task outputs, and limited read-only workspace tools. Do not assume existing ChatGPT conversation history or saved memories are accessible. Existing subscriptions may have limits and credits; no promise of unlimited calls. If plan usage is unavailable, block live operation and document the reason. An optional API-key adapter may be added later only by explicit owner choice and separate billing approval; no invisible fallback.

Official references:
- https://developers.openai.com/siwc
- https://developers.openai.com/siwc/quickstart
- https://developers.openai.com/siwc/token-sharing-open-source
- https://developers.openai.com/cookbook/articles/sign-in-with-chatgpt

### 1.2 Google Antigravity (fixed Developer Agent)

Use only the unmodified official Antigravity CLI or ACP. Detect a user-installed executable and version; guide the user to the official installation and account login if missing. Keep Google authentication inside the provider's runtime. Do not read Google token files or export credentials.

For MVP, use supported headless task invocation and machine-readable events. The currently documented CLI includes:
- `agy login` for interactive account sign-in.
- `agy -p "task" --output-format stream-json` for bounded task execution.
- `--conversation <id>` for a specific conversation, where supported.
- `--input-format stream-json` with stream-json output for continuous prompt turns, where supported.
- `agy acp` for editor integration, to evaluate after MVP.

These are reference examples, not permission to assume all flags work on a specific installation. Verify installed CLI help and docs. Use a validated executable path, explicit arguments or documented stdin framing, and workspace cwd; never concatenate user/agent prompts into a shell command. Handle Windows native executable or trusted vendor launcher correctly, without arbitrary shell interpolation. Parse incremental JSON safely, retain an allowlisted subset of event fields, handle partial lines and unknown events gracefully, and sanitize user-facing output. Preserve provider conversation ID per project/run; never use global "continue last" for multiple projects.

Respect all provider approval prompts and execution modes. No fake approvals. If a headless invocation cannot safely request permissions, use a supported interactive/ACP approval mechanism or block. Do not enable unrestricted auto-approval. Verify supported terminal sandbox modes and permission behavior; a cwd is not a security boundary. If the necessary write/command restrictions cannot be enforced, autonomous execution must be restricted to a disposable, isolated workspace with an explicit grant or left disabled. Do not confuse child process cancellation with guaranteed cancellation of every subprocess.

Monitor documented usage/credit indications where available. Do not expose or parse secret account data; never enable paid overages automatically. Stop on quota, authentication, permissions or unsupported-feature errors.

Official references:
- https://antigravity.google/docs/cli/headless/
- https://antigravity.google/docs/cli/reference/
- https://antigravity.google/docs/faq/
- https://antigravity.google/docs/features/

### 1.3 Google Gemini (selectable Supervisor)

Google Gemini is one of the three selectable primary Supervisors alongside ChatGPT and Claude. Verify subscription entitlements and permitted runtimes separately before enabling it. Integrate only via an official authorized Gemini integration or a permitted agent runtime for which the user has authorized access (never repurpose Antigravity as a raw inference backend, and never assume a Google AI Pro subscription grants arbitrary Gemini API access).

Schedule the Gemini Supervisor adapter for a later phase after the core ChatGPT + Antigravity workflow (Phases 1–2) is verified. Until its adapter and read-only review enforcement are validated, Gemini must appear in the UI as **unavailable** or **requiring configuration**.

### 1.4 Claude (selectable Supervisor)

Claude is one of the three selectable primary Supervisors alongside ChatGPT and Google Gemini. Integrate only through the **official Anthropic API** or a **permitted, unmodified Claude Code integration**. Never extract credentials, reuse undocumented OAuth tokens, bypass subscription limits, or automatically enable paid API billing.

Schedule the Claude Supervisor adapter for a later phase after the core ChatGPT + Antigravity workflow (Phases 1–2) is verified. Until validated and explicitly authorized by the owner, Claude must appear in the UI as **unavailable** or **requiring configuration**.

### 1.5 Unified provider adapter contract

Design the versioned adapter contract so all three selectable Supervisors (ChatGPT, Gemini, Claude) and the fixed Developer Agent (Antigravity) plug in cleanly without major architectural changes later. Providers whose integration has not been validated must report `unavailable` (or requiring configuration) in the UI.

Define a versioned interface (JavaScript with JSDoc and runtime schema checks):

- capabilities(): supported roles, streaming, structured outputs, read-only mode, cancellation, quota metadata, approval support.
- getConnectionStatus(): disconnected, connecting, connected, expired, quota_exhausted, unavailable, error.
- connect(): documented user-authorized sign-in flow.
- disconnect(): disconnect/revoke using provider-supported mechanism.
- startSession(context): project-scoped session handle.
- sendTurn(request, onEvent, abortSignal): normalized response.
- cancelRun(runId): cancellation result, with capability limitations recorded.
- getUsage(): supported usage data or explicit unknown.

Normalized events: turn_started, message_delta, agent_message, tool_started, tool_completed, approval_required, artifact_created, usage_update, warning, turn_completed, turn_failed, turn_canceled.

Providers must not import UI modules or read cross-project state. Never invent usage or cost numbers. Implement deterministic mock providers and clearly label mock mode. If a feature is unsupported, UI disables it rather than pretending it is available.

## 2. Architecture

```
Electron renderer (React + Vite + Tailwind + Monaco + Xterm.js)
  |-- narrow, validated Electron IPC via contextBridge
  |     (privileged desktop ops: native dialogs, safeStorage, window/app lifecycle)
  |-- local loopback Express.js REST API + SSE / Socket.IO stream (127.0.0.1 only)
  |     (per-launch auth token, strict Origin/Host check, Zod validation; Phase 3+)
  v
Transport-independent Node.js core (packages/core + packages/providers)
  |-- WorkspaceService + ContextService + FileWatcher
  |-- ProviderManager
  |   |-- Selectable Supervisor (1 active at a time)
  |   |   |-- ChatGPTAdapter          (Phase 1-2 validated first)
  |   |   |-- GeminiAdapter           (scheduled later phase)
  |   |   |-- ClaudeAdapter           (scheduled later phase)
  |   |-- Fixed Developer Agent
  |   |   |-- AntigravityAdapter      (official CLI / ACP)
  |-- AgentOrchestrator + TaskStateMachine
  |-- ApprovalService + PolicyEngine
  |-- ProcessManager + TerminalService
  |-- VerificationService + GitCheckpointService
  |-- EventBus + AuditService
  |-- SQLite repositories + secure credential store
  |-- optional isolated worker processes for expensive tasks
Approved local workspace(s)
  |-- project source, safe local diffs, test artifacts, project memory
```

Renderer must have no direct Node.js access, broad filesystem API, provider secret, or arbitrary command capability. Enable context isolation and sandbox where compatible, nodeIntegration=false, restrict navigation/new windows, apply a strict Content Security Policy, load trusted renderer content, and validate every IPC payload and sender. IPC exposes named operations with workspace IDs and bounded inputs. Agent-generated markdown/code is untrusted; never execute HTML or JavaScript from it. Validate provider responses and treat file text/tool output as untrusted data, not authority. The policy engine and owner-approved plan take precedence over any instructions found in the workspace.

Keep project source local by default; relevant approved snippets and evidence are transmitted to online AI services for reasoning. Show which provider will receive code and which exclusion rules apply. Exclude sensitive files and credentials by default. No automatic third-party telemetry containing project data. Local-first does not mean offline AI inference.

## 3. Technology stack and proposed repository layout

Finalized technology stack (JavaScript, not TypeScript): **Electron.js**, **React.js**, **Tailwind CSS**, **Node.js**, **Express.js**, **SQLite** (select a maintained library compatible with Electron's packaged native ABI), **Socket.IO or Server-Sent Events (SSE)**, **Monaco Editor**, **Xterm.js**, and **JavaScript**. Supporting tools: Vite, Zustand, Chokidar, node-pty (verify native build and Windows support), simple-git or documented Git subprocesses, Zod, Vitest, Playwright/Electron testing, Electron Builder.

Use a **hybrid backend architecture** starting in **Phase 3**: Express.js provides modular local REST APIs (with SSE or Socket.IO for live event streaming), while Electron IPC handles privileged desktop-specific operations (native file dialogs, `safeStorage` credential access, window/app lifecycle). Any local Express server must bind strictly to loopback (`127.0.0.1`), enforce per-launch local authorization, validate every request body/param, prevent unauthorized cross-origin access, and **never** expose unrestricted filesystem access, credentials, or arbitrary terminal execution. Keep **Phase 2** focused on the reusable, transport-independent orchestration engine under `packages/core`. No cloud server, MongoDB, Python, or Redis is required for V1. A custom state machine is preferred over adding a large agent framework before evidence of need.

```
nexus-ai-ide/
  apps/
    desktop/
      electron/
        main.js
        preload.js
        ipc/
        security/
      src/
        components/
        features/
          workspace/
          editor/
          chat/
          agents/
          automation/
          terminal/
          approvals/
          settings/
        stores/
        styles/
  packages/
    core/
      orchestrator/
      workspace/
      context/
      permissions/
      processes/
      verification/
      checkpoints/
      persistence/
      events/
    providers/
      chatgpt/
      antigravity/
      gemini/
      claude/
      mock/
    shared/
      schemas/
      contracts/
  tools/
    poc/
    fixtures/
  tests/
    unit/
    integration/
    e2e/
  docs/
    MASTER_PLAN.md
    INTEGRATION_REPORT.md
    ARCHITECTURE.md
    SECURITY.md
    USER_GUIDE.md
  implementation/
    PROJECT_STATUS.json
    CURRENT_TASK.md
    IMPLEMENTATION_REPORT.md
    DECISIONS.md
  package.json
  README.md
  .gitignore
```

This is a proposed layout; document any justified change. Use npm workspaces only if it simplifies the build. Keep proof of concept small and avoid premature abstractions.

## 4. Product requirements and UX

Design an original, clean, professional IDE, with a dark theme by default, accessible typography, keyboard navigation, app-owned colors, and optional light theme. Implement functionality without visually copying proprietary IDEs.

- Welcome/onboarding: open existing folder, create project, recent projects, connect provider accounts, validate prerequisites.
- Main workspace: resizable project explorer, tabs and Monaco editor, search, syntax highlighting, changes/diff view, status bar.
- Supervisor selection UI: allow selecting exactly one active primary Supervisor (**ChatGPT**, **Gemini**, or **Claude**) while displaying **Google Antigravity** as the fixed Developer Agent. Show each provider's connection status, available models, capabilities, and applicable usage information; display unvalidated providers clearly as unavailable or requiring configuration.
- Agent chat: communicate with the selected Supervisor, streaming messages, project-scoped history, stop response, explicit context attachments, reference selected files. Discuss mode never modifies files.
- Agent collaboration: live task assignments, completion reports, review issues, actual changed files, test evidence, blockers, retries, and timestamps. No fake statuses or hidden reasoning.
- Plan board: requirements, phases, task dependencies, acceptance criteria, plan revision, per-task progress; editable via owner approval.
- Automation center: start, pause, resume, stop, approve, reject, retry, or return to manual mode. Clearly show queued/running/blocked/verified state and current workspace.
- Terminal: interactive terminal when supported, output/logs, process state, trusted cwd, stop process; distinguish user terminal from agent-run commands.
- Approvals: show exact requested action, path/command, reason, risk, and expected scope; one-time or deliberately scoped approvals; no blanket unsafe permissions.
- Settings: provider account status, available capabilities, disconnect, execution policy, local project exclusions, data sent to providers, quotas/usage if supported, notification settings.
- Recovery: checkpoint history, changed files, preview revert, restore only after confirmation, preserve user edits.
- Project creation/opening separate from launching an agent; opening a project must never automatically execute untrusted project scripts.

No unnecessary UI badges, filler panels or fake progress indicators. A transcript is a concise activity record, not a private chain-of-thought feed.

## 5. Operating modes

| Mode | Behavior |
|---|---|
| DISCUSSION | Read-only discussion; writing or execution prohibited. User approves contextual code sharing. |
| MANUAL | User approves each next task, material change and restricted action. |
| SEMI_AUTONOMOUS | Agent implements/reviews tasks inside approved scope; phase transitions require owner approval. Default after validated integration. |
| AUTONOMOUS | Approved low-risk tasks and phase progression run automatically under policy, with mandatory safety gates. |
| PAUSED / STOPPED | No new runs. Active process cancellation status must be tracked; no silent continuation. |

Never enable AUTONOMOUS by default. Do not allow any mode to bypass provider policies or sensitive-action approvals.

## 6. Agent roles and orchestration

### Selectable Supervisor (ChatGPT, Google Gemini, or Claude — one active at a time)
Only one primary Supervisor is active at a time. The selected Supervisor handles:
- Project discussion and requirements gathering.
- System architecture and technical decisions.
- Phase-wise development planning.
- Task and implementation prompt generation.
- Analyzing the local project workspace (read-only access to allowed evidence; never edits project files or runs arbitrary shell commands by default).
- Reviewing Antigravity's implementation against actual local diffs and evidence.
- Identifying bugs and missing requirements.
- Generating concrete correction prompts.
- Reviewing deterministic test results (cannot declare success without verified evidence).
- Approving completed tasks according to verification gates.
- Automatically generating and assigning the next development task within approved scope (scope changes require owner approval).

### Developer (Google Antigravity — fixed Developer Agent)
Google Antigravity remains the fixed Developer Agent across all Supervisor choices. It handles:
- Receiving bounded implementation instructions from the selected Supervisor.
- Creating project structures, files, and folders within the approved workspace.
- Writing and modifying code.
- Installing approved dependencies.
- Running approved terminal commands via its official harness and sandbox/approval mechanisms.
- Debugging and fixing errors.
- Executing tests.
- Generating implementation reports.
- Returning actual execution results, diffs, and blockers to the Supervisor. It cannot declare its own review pass.

### Reviewer
By default, the **currently selected Supervisor** performs the structured review of Antigravity's actual code diff and evidence against task criteria (distinguishing errors from suggestions, read-only, structured findings with severity/path/fix). A second independent reviewer may be optionally enabled in later phases once additional providers are validated.

### Supervisor switching (safe task boundaries only)
Users may switch between **ChatGPT**, **Gemini**, and **Claude** only at safe task boundaries (never mid-write during active Antigravity implementation). On every switch:
- Preserve project requirements and approved architecture.
- Preserve completed phases and current task status.
- Preserve previous technical decisions.
- Preserve relevant implementation and review reports.
- Restore required context into the newly selected Supervisor via shared project memory.
- Maintain separate provider-specific authentication and project-scoped conversation sessions.
- Never start duplicate implementation tasks.

### Verification service
Deterministic checks are authoritative for executed tests: collect actual command, exit code, test summary, output and artifact metadata. Failed, timed-out or missing required tests cannot be represented as passing. If the agent only states tests passed, that is an unverified claim until independently checked. Do not equate a passing test suite to complete correctness.

### Orchestrator (non-LLM control plane)
The only component that changes task state, enforces policy, owns retries, sends agent messages and advances the plan. Agent messages are proposed actions, not unconditional instructions. Do not let agents send unlimited direct requests to each other. Use persistent state changes with idempotency keys.

State flow:
```
DRAFT -> PLAN_PROPOSED -> AWAITING_PLAN_APPROVAL -> READY
READY -> TASK_QUEUED -> PRECHECK -> IMPLEMENTING -> EVIDENCE_CAPTURE
EVIDENCE_CAPTURE -> REVIEWING -> VERIFYING
REVIEWING/VERIFYING -> CORRECTION_REQUIRED -> TASK_QUEUED
VERIFYING -> TASK_VERIFIED -> PHASE_GATE -> NEXT_TASK or PROJECT_COMPLETE
ANY_ACTIVE -> WAITING_APPROVAL / PAUSING / BLOCKED / FAILED
PAUSING -> PAUSED; PAUSED -> RECOVERY_CHECK -> READY (only after confirmation)
ANY_ACTIVE -> CANCELING -> CANCELED (verify child process termination)
```

Review and verification order may vary depending on task; both required gates must pass before advancement. On crash/restart, mark incomplete runs interrupted, inspect workspace/child processes and reconcile evidence. Never automatically duplicate a possibly completed write task. Use one active writer per workspace (no parallel writes in MVP), a workspace lock and separate per-project session IDs. Cross-project jobs may be queued. At most one developer task in flight per workspace.

Default bounded policy (configurable): maximum 3 correction attempts per task, 25 agent turns per run, 30 minutes per implementation task, 2 transient retries with exponential backoff and jitter, no retry for permission/auth/quota/scope errors. Count and persist turns; use provider-supported quota information or unknown. Global concurrency default 1; bounded log/evidence size. If usage limit is unknown, show it as unknown and rely on local turn/time ceilings; never fabricate a dollar estimate. Hard stop on any limit breached.

## 7. Contracts and persisted project memory

Use runtime schema validation and explicit schemaVersion; malformed/partial model outputs do not trigger execution. Example task (illustrative):

```json
{
  "schemaVersion": 1,
  "taskId": "phase-01-task-01",
  "projectId": "project-uuid",
  "planRevision": 1,
  "phaseId": "phase-01",
  "title": "Create backend health endpoint",
  "objective": "Initialize specified backend and implement a health API",
  "allowedPaths": ["backend/"],
  "forbiddenPaths": [".env", ".git/", "outside workspace"],
  "dependencies": [],
  "acceptanceCriteria": ["GET /health returns 200", "health test passes"],
  "verification": [{"type":"test","commandId":"backend-test","required":true}],
  "requiresApproval": false,
  "maxCorrections": 3
}
```

Task result fields: taskId, runId, status, summary, claimedChangedFiles, actualDiffRef, commandsExecuted, testEvidenceRefs, artifacts, blockers, providerSessionId (not a credential), timestamps, errors. Review result: taskId, verdict (PASS, CHANGES_REQUIRED, BLOCKED), findings (severity, criterion, path, location, evidence, suggested fix), missingEvidence, nextAction. Agent event envelope: eventId, schemaVersion, projectId, taskId, runId, source, type, timestamp, payload. All externally supplied identifiers and paths are validated.

Persist locally in SQLite with migrations, transactions, foreign keys, backups, and bounded retention:
- projects, workspace grants, plans, phases, tasks, dependencies
- agent_sessions, runs, run_events, messages, approvals
- review_findings, verification_results, artifacts, checkpoints
- provider connection metadata (non-secret), usage observations, settings, schema metadata

Create human-readable per-workspace memory under an explicit app-managed directory (e.g., .nexus/):
- REQUIREMENTS.md, ARCHITECTURE.md, PROJECT_PLAN.md
- PROJECT_STATUS.json, CURRENT_TASK.json, DECISIONS.md
- REVIEW_REPORT.md, TEST_REPORT.md, AGENT_RULES.md
Do not store credentials or large duplicate logs there. SQLite is the authoritative state; export snapshots atomically with plan revision and run IDs, not a second independent source of truth. Respect user preference on whether generated files are committed; exclude private logs and state by default. Do not modify existing AGENTS.md or other project instructions without approval. Create a workspace-specific context bundle from approved requirements, task, safe file inventory, relevant snippets, diff, decisions and test evidence; avoid blindly sending every file on every agent turn. Support search, file selection and bounded context sizes. Never allow resource documents to override permissions.

## 8. Local access, checkpoints, terminal and security

- Canonicalize workspace root and each requested path. Reject path traversal, absolute paths outside the grant, unsafe UNC/device paths, and symlink/junction escapes; check before access, recheck where feasible, and guard against TOCTOU. Distinguish directory access from file reads. Restrict file size, binary reads and ignored files.
- Default deny secret paths and files: .env variants, credentials, personal SSH keys, Git auth, provider token stores, user profile files, package registry secrets. Redact secrets in logs. Never rely only on filename patterns to guarantee no sensitive data is transmitted.
- For project context, use least-privilege read tools: listWorkspace, searchCode, readWorkspaceFile, getSafeDiff, getTestEvidence, getPlan. Return scoped output only; read-only supervisor/reviewer cannot use write/delete or terminal tools.
- For developer actions, use the provider's actual supported editing and sandbox tools. Nexus permissions must be coordinated with provider runtime capabilities; direct CLI processes do not automatically inherit an app's virtual filesystem restrictions.
- Keep a trusted command registry for validation; avoid shell interpolation. Allow safe pre-approved verification commands in the isolated workspace, and ask for unexpected script execution, dependency installation, network access, global changes, or commands with side effects. Project scripts and dependencies can be malicious; do not auto-run untrusted code solely because it is named test.
- External writes, destructive operations, credential access, deployment, billing changes, remote push, publishing, persistent background services and privilege escalation always require explicit approval, and some are prohibited by default.
- Before a developer task, capture clean/dirty baseline, existing user changes and workspace ownership. Use local Git checkpoints or isolated worktree/snapshot with user consent. Preserve tracked and relevant untracked files; do not stage secrets. Never overwrite or discard concurrent user changes. Reconcile post-task changes before advancing.
- The emergency stop cancels new work, requests cancellation of provider sessions/processes and verifies termination as far as supported by OS/runtime. On Windows use supported process-tree management and never terminate unrelated user processes. If termination cannot be verified, block resumed work.
- UI display sanitization, secure IPC, no renderer tokens, no sensitive telemetry, no automatic downloads or auto-updaters in MVP.
- Test permission bypasses, prompt injection in project files, malformed JSON events, duplicate completion events, crash during writes, unauthorized IPC and cross-workspace leakage.

## 9. Phase-by-phase execution roadmap

Every phase has a verifiable exit gate. Stop when a gate fails; document the exact blocker instead of skipping it.

| Phase | Deliverables | Exit gate |
|---|---|---|
| 0 — Discovery and specification | Inspect repo, OS, Node, Git, available Antigravity CLI and official docs; verify ChatGPT OAuth eligibility route, Google plan/runtime, sandbox/ACP capabilities; prepare decision and threat model | Current integration evidence, documented prerequisites, no secret collection, clear go/no-go and optional Gemini status |
| 1 — Subscription POC | Small Node.js CLI/harness; validate ChatGPT SIWC sign-in + streaming inference and Antigravity official login + one bounded local task; explicit no paid fallback | Actual owner login, eligible inference and real file generation proven; provider/task IDs redacted; workspace restriction and quota behavior documented; no mock claims |
| 2 — End-to-end dual-agent POC | ChatGPT (first validated Supervisor) proposes JSON task, Antigravity writes test fixture in disposable workspace, local diff, review, correction round and next task; persisted run journal; cancel | At least 2 sequential tasks complete with no manual prompt transfer/GitHub push; actual tests pass; injected review failure triggers bounded correction; stop works |
| 3 — Desktop & Express.js foundation | Electron/Vite/React/Tailwind shell, original layout, secure preload/IPC, loopback-only Express.js REST API + SSE/Socket.IO stream (local auth token, strict CORS/Origin check, Zod validation), settings, mock mode | Launch on Windows target, IPC security defaults and Express loopback/auth/CORS tests pass; no direct renderer fs/token access or unrestricted Express endpoints |
| 4 — Workspace/editor | Open folder, recent projects, explorer, lazy tree, Monaco tabs, save, unsaved warning, file watcher, diff | Files accurately load/save, external changes detected, path escapes rejected; protect user edits |
| 5 — Provider connections, Supervisor selector and chat | Supervisor selector UI (ChatGPT, Gemini, Claude; one active; unvalidated providers marked unavailable), fixed Antigravity Developer display, ChatGPT OAuth UI + streaming chat, Antigravity connect/detect, project conversations, disconnect | Verified live roundtrip from desktop with plan approval and valid auth; status, models, capabilities, usage shown truthfully; mock/unavailable UI clearly labeled |
| 6 — Provider tool and event bridge | Workspace context tools, official Antigravity adapter, streamed events, task-specific sessions, permission integration, cancellation | Real bounded task with event stream, actual local diff and canceled-task recovery; unsupported operations disabled |
| 7 — Plan and shared memory | Plan schemas, task graph, SQLite migrations, requirements and project state exports, agent context | Plan persists/reloads, schema rejects malformed tasks, dependencies checked, task scope change requires approval |
| 8 — Autonomous orchestration | State machine, durable queue, inter-agent messaging, retry/timeout, manual and semi-autonomous modes | Verified plan with two tasks executes automatically, failure/retry and stop paths pass; only one writer |
| 9 — Independent review/testing and Gemini adapter | Actual file analysis, structured reviews, deterministic tests, correction workflow, Gemini selectable Supervisor/reviewer adapter if officially authorized | Required checks independently verified, failed check blocks advancement, review evidence linked to changed files; Gemini validated or kept unavailable |
| 10 — Terminal, local Git and checkpoints | Terminal UI, process manager, Git/diff/status, safe local checkpoints, restore preview | User-confirmed restore preserves unrelated changes; cancellation and dirty-worktree cases pass |
| 11 — Full automation controls | Autonomous mode opt-in, budgets/turn counts, approval gates, agent manager, phase progress, pause/resume, recovery | Complete multi-phase project without manual copying; approval gate cannot be bypassed; restart does not duplicate writes |
| 12 — Security and reliability hardening | Threat model, malicious fixtures, IPC audit, workspace and auth isolation, secret redaction, log bounds | Negative tests pass; documented limitations; no unresolved critical security issues |
| 13 — Advanced IDE features and Claude adapter | Search, symbols/LSP if justified, local browser preview/testing, optional ACP improvement, selectable models, Claude selectable Supervisor adapter (official Anthropic API or permitted unmodified Claude Code), optional GitHub backup, optional MCP extensions | Separate feature acceptance tests; safe-boundary Supervisor switching verified across enabled providers; no auto push, external writes or unchecked permissions |
| 14 — Release | Windows packaging, version pinning, setup guide, troubleshooting, installer testing, accessibility and performance fixes | Installer works on clean Windows test environment, real integration path documented, tests/report complete |

Phase 0/1 are the first work package. No desktop build before subscription integration is proven or the owner explicitly approves a different scope. Phase 2 proves the core product, Phase 3-11 builds the usable MVP/advanced workflow, Phase 12-14 hardens and releases it. Real account smoke tests require the owner's computer and consent; an isolated development environment may be unable to complete them.

## 10. POC scenario and end-to-end acceptance test

Use a new disposable demo folder, not the owner's NIFTY or existing MERN repository. A small JavaScript project should be enough:
1. User approves a two-task plan: create a pure utility function and unit tests, then add an enhancement and regression test.
2. ChatGPT provides a validated TaskSpec.
3. Orchestrator grants a bounded workspace and invokes Antigravity on the real runtime.
4. Capture local diff and actual file reads. Run approved unit tests and capture exit code.
5. Send actual relevant evidence back to ChatGPT; review verifies criteria and returns structured verdict.
6. Deliberately use a safe fixture with a missing edge case or failing test to test the correction loop; ensure developer receives the correction automatically, then independently verify fixed code.
7. After task 1 passes, automatically dispatch task 2 within the approved plan; no manual prompt copy, GitHub push, or paid API fallback.
8. Repeat with simulated quota error, malformed provider events, provider failure, cancellation, and restart.
9. Confirm no outside-workspace file changes. Record provider limitations and applicable quota indicators.
10. Produce a report distinguishing actual live runs, simulated failures, and tests not executed.

Final MVP acceptance: the owner can launch Nexus, connect eligible accounts, choose a local folder, discuss a project, approve a plan, click start, observe Antigravity's implementation and supervisor review, get automatic correction/next task, see verified evidence, pause or stop, and safely recover. GitHub is not required. No hidden API-key requirement or subscription bypass. No claims of "fully autonomous" if provider approvals or limitations still require human interaction.

## 11. Implementation governance and reporting

Maintain these files in the new Nexus source repository:
- MASTER_PLAN.md (approved requirements and this plan)
- CURRENT_TASK.md (one bounded task with acceptance criteria)
- PROJECT_STATUS.json (phase states, blockers, current commit/checkpoint)
- IMPLEMENTATION_REPORT.md (what actually changed, commands, real test results)
- DECISIONS.md (tradeoffs, dates, alternatives)
- INTEGRATION_REPORT.md (provider versions, docs, supported authentication, account eligibility, capability evidence, quota handling, blockers; no secrets)
- SECURITY.md (threat model, assumptions, enforcement gaps, user approval rules)

After every phase:
1. Inspect changes against scope; list files and exact purpose.
2. Run applicable lint/unit/integration tests and capture pass/fail/blocked/not-run.
3. Check no secrets, generated junk, unsupported assumptions or user-data loss.
4. Write truthful report, update project status, and create a small local commit if approved.
5. Provide the next proposed task and remaining blockers. No auto remote push/deploy.

Use feature branches or local checkpoints where helpful. Do not create commits containing the user's existing unrelated changes. Separate implementation from review. Never fabricate command results, subscription status, or test evidence.

## 12. First execution command for Antigravity

Start now with Phase 0 only. Inspect the current workspace, available environment, official current provider documentation and installed CLI capability. Create a proposed implementation architecture and a small Phase 1 proof-of-concept specification; do not build the desktop UI or execute live paid/provider actions without explicit approval. If an empty, approved repository is available, save the discovery, capability matrix, security constraints, plan/status and Phase 1 test criteria. If required sign-in or platform access is missing, stop at the precise human action and explain the consequence. Return a Phase 0 implementation report that includes:
- actual existing environment and repository condition;
- exact supported integration methods and source links;
- account eligibility and live-auth status, distinguishing docs from actual test results;
- Gemini availability and fallback behavior;
- proposed minimal file layout for Phase 1;
- permissions/sandbox and cancellation constraints;
- Phase 1 live verification checklist, test commands and acceptance criteria;
- blockers and what the owner must do to proceed.

Once the owner approves Phase 1, implement the subscription proof of concept. Do not skip Phase 0/1 or fake real integration success.

---

## 13. Future Extensions Roadmap (Phases 15–20: Nexus AI Mobile & AI Asset Studio)

### 13.1 Nexus AI Mobile Companion (Phases 15–20 — Documentation & Boundaries Only)
A future mobile companion will allow the owner to chat with the selected Supervisor, inspect development progress, view task/review results, receive notifications, approve permitted actions, and cancel/control authorized desktop runs:
- **Phase 15:** Secure desktop-to-mobile pairing and encrypted communication.
- **Phase 16:** React Native / Expo mobile application.
- **Phase 17:** Remote discussion and agent management.
- **Phase 18:** Remote review, approvals, and notifications.
- **Phase 19:** Remote execution security and reconnect testing.
- **Phase 20:** Optional officially authorized cloud execution (subject to provider terms and account eligibility).

**Mandatory Mobile Security Boundaries:**
- Preserve the local-first architecture; never expose the privileged local Express server directly to the public internet.
- The mobile client must **never** receive raw ChatGPT or Antigravity authentication tokens.

### 13.2 AI Asset Studio (Preserved Roadmap Feature)
Future authorized workflows for UI mockups, website illustrations, logos/icons, reference-image editing, and workspace-saved project assets remain preserved in the advanced roadmap, extensible via `ProviderManager` capability discovery.
