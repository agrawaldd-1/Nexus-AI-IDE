# Nexus AI IDE — Master Plan Index

**Canonical Specification:** [Nexus-AI-IDE-Master-Execution-Plan.md](../Nexus-AI-IDE-Master-Execution-Plan.md)  
**Version:** 1.2 | **Date:** 26 December 2026 | **Owner:** Darshan Agrawal  
**Target:** Windows-first, local-first desktop IDE for subscription-powered multi-agent software development  
**Current Status:** Phase 2 in progress on `feature/phase-2-autonomous-orchestration` (from reconciled baseline `f568489`). Architecture v1.2 includes hybrid Electron IPC + loopback Express.js backend scheduled for Phase 3.

> [!NOTE]
> This file is a concise pointer and roadmap tracker. The complete, authoritative specification remains in the root [Nexus-AI-IDE-Master-Execution-Plan.md](../Nexus-AI-IDE-Master-Execution-Plan.md) to avoid content drift.

## Project Objective

Replace manual prompt transfers and GitHub-push review loops with a local-first desktop IDE implementing:

`User → Selected Supervisor → Antigravity → Local implementation → Supervisor review → Corrections or verification → Next task`

1. **Selectable Primary Supervisor (one active at a time):** User chooses **ChatGPT**, **Google Gemini**, or **Claude** to handle discussion, requirements, architecture, planning, task/prompt generation, workspace analysis, implementation/test review, corrections, gate approval, and next-task assignment. Users may switch Supervisors at safe task boundaries while preserving shared project memory and separate per-provider auth/sessions.
2. **Fixed Developer Agent (Google Antigravity):** Unmodified official `agy` CLI / ACP receives bounded tasks, builds project structures, writes/modifies code, installs approved dependencies, runs approved commands, debugs/fixes errors, runs tests, and returns actual execution reports and diffs.
3. **Provider Readiness:** ChatGPT is the **first validated** Supervisor (Phases 1–2). Google Gemini and Claude Supervisor adapters are scheduled for later phases and remain marked **unavailable / requiring configuration** until validated through official methods.
4. A deterministic, non-LLM **Orchestrator** owns task state transitions, policy enforcement, retries, budgets, local verification, and approvals—without manual prompt copying or GitHub pushes.

## Non-Negotiable Constraints

- **Official integrations only:** No credential extraction, web scraping, private endpoint reverse-engineering, client impersonation, or bypassing provider prompts/limits.
- **No paid API fallback:** Never automatically purchase credits, enable overages (`useG1Credits: false`), or silently switch to paid API billing.
- **Implementation language:** JavaScript (ESM) with JSDoc and runtime schema validation (no TypeScript).
- **Local-first & least privilege:** Renderer has no Node.js, fs, token, or arbitrary shell access; tokens live only in OS-encrypted storage outside the workspace.
- **Human governance:** Owner approves Git init, project plans, elevated permissions, and phase progression before moving past Phase 0/1 gates.
- **Truthful reporting:** Clearly separate official documentation, locally observed read-only checks, live-tested results, and mocked/untested items.

## Phase Roadmap (Phases 0–14)

| Phase | Name | Primary Exit Gate | Status |
|---|---|---|---|
| **0** | Discovery and specification | Current integration evidence, prerequisites, threat model, go/no-go verdict, Gemini status | **Completed** (2026-12-26) |
| **1** | Subscription POC | Pure Node.js harness proving real ChatGPT SIWC sign-in/inference + Antigravity bounded local task, no paid fallback | **Completed** (2026-12-26) |
| **2** | End-to-end dual-agent POC | Transport-independent orchestrator: 2 sequential tasks between ChatGPT (first validated Supervisor) and Antigravity with local diff, review, correction loop, cancel | **In Progress** |
| **3** | Desktop & Express.js foundation | Electron + Vite + React + Tailwind shell, secure preload/IPC, loopback-only Express.js REST API + SSE/Socket.IO stream, local auth/CORS, settings, mock mode | Not Started |
| **4** | Workspace and editor | Folder open, explorer, Monaco tabs, save, watcher, diff, path-escape protection | Not Started |
| **5** | Provider connections, Supervisor selector and chat | Selector UI (ChatGPT/Gemini/Claude, one active; unvalidated marked unavailable), fixed Antigravity display, SIWC UI + chat | Not Started |
| **6** | Provider tool and event bridge | Context tools, Antigravity adapter/ACP evaluation, event stream, cancellation | Not Started |
| **7** | Plan and shared memory | Plan schemas, task graph, SQLite migrations, `.nexus/` snapshots, context bundle | Not Started |
| **8** | Autonomous orchestration | State machine, durable queue, retries/timeouts, manual & semi-autonomous modes | Not Started |
| **9** | Independent review, testing and Gemini adapter | Diff analysis, structured reviews, deterministic tests, Gemini Supervisor adapter if authorized | Not Started |
| **10** | Terminal, local Git and checkpoints | xterm.js/PTY terminal, process manager, safe local checkpoints, restore preview | Not Started |
| **11** | Full automation controls | Opt-in autonomous mode, budgets/turns, approval gates, pause/resume, recovery | Not Started |
| **12** | Security and reliability hardening | Threat model tests, malicious fixtures, IPC audit, secret redaction, log bounds | Not Started |
| **13** | Advanced IDE features and Claude adapter | Search, LSP (if justified), preview, ACP upgrade, Claude Supervisor adapter (official API / permitted Claude Code), optional MCP/GitHub | Not Started |
| **14** | Release | Windows packaging, clean-machine installer test, user/troubleshooting docs | Not Started |

## Related Governance Documents

- [INTEGRATION_REPORT.md](INTEGRATION_REPORT.md) — Verified environment, official provider contracts, capability matrix, and Go/No-Go verdict
- [ARCHITECTURE.md](ARCHITECTURE.md) — System design, adapter contract v1, state machine, and minimal Phase 1 file layout
- [SECURITY.md](SECURITY.md) — Threat model, credential storage, Windows sandbox gaps, and approval rules
- [PROJECT_STATUS.json](../implementation/PROJECT_STATUS.json) — Machine-readable phase, provider, environment, and blocker state
- [CURRENT_TASK.md](../implementation/CURRENT_TASK.md) — Proposed bounded Phase 1 POC task specification and acceptance criteria
- [IMPLEMENTATION_REPORT.md](../implementation/IMPLEMENTATION_REPORT.md) — Phase 0 execution evidence and truthful test status
- [DECISIONS.md](../implementation/DECISIONS.md) — Architectural Decision Records (ADRs)
