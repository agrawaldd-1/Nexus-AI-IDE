# Nexus AI IDE — Master Plan Index

**Canonical Specification:** [Nexus-AI-IDE-Master-Execution-Plan.md](../Nexus-AI-IDE-Master-Execution-Plan.md)  
**Version:** 1.0 | **Date:** 26 December 2026 | **Owner:** Darshan Agrawal  
**Target:** Windows-first, local-first desktop IDE for subscription-powered multi-agent software development  
**Current Status:** Phase 0 completed; awaiting owner approval for Git initialization and Phase 1 POC.

> [!NOTE]
> This file is a concise pointer and roadmap tracker. The complete, authoritative specification remains in the root [Nexus-AI-IDE-Master-Execution-Plan.md](../Nexus-AI-IDE-Master-Execution-Plan.md) to avoid content drift.

## Project Objective

Replace manual prompt transfers and GitHub-push review loops between ChatGPT and Google Antigravity with a local-first desktop IDE where:

1. **ChatGPT** (via official Sign in with ChatGPT plan usage) acts as primary discussion partner, supervisor, planner, and reviewer with read-only workspace evidence access.
2. **Google Antigravity** (via unmodified official `agy` CLI / ACP) acts as the bounded coding and implementation agent inside approved local workspaces.
3. **Gemini** serves as an optional secondary independent reviewer only where authorized and verified (currently disabled/deferred for Phase 1–2 MVP).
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
| **1** | Subscription POC | Pure Node.js harness proving real ChatGPT SIWC sign-in/inference + Antigravity bounded local task, no paid fallback | **Proposed / Awaiting Approval** |
| **2** | End-to-end dual-agent POC | 2 sequential tasks with local diff, review, bounded correction loop, cancel, no manual relay | Not Started |
| **3** | Desktop foundation | Electron + Vite + React + Tailwind shell, secure preload/IPC, settings, mock mode | Not Started |
| **4** | Workspace and editor | Folder open, explorer, Monaco tabs, save, watcher, diff, path-escape protection | Not Started |
| **5** | Provider connections and chat | SIWC account UI + streaming chat, Antigravity detect/connect, disconnect | Not Started |
| **6** | Provider tool and event bridge | Context tools, Antigravity adapter/ACP evaluation, event stream, cancellation | Not Started |
| **7** | Plan and shared memory | Plan schemas, task graph, SQLite migrations, `.nexus/` snapshots, context bundle | Not Started |
| **8** | Autonomous orchestration | State machine, durable queue, retries/timeouts, manual & semi-autonomous modes | Not Started |
| **9** | Independent review and testing | Diff analysis, structured reviews, deterministic tests, optional Gemini reviewer | Not Started |
| **10** | Terminal, local Git and checkpoints | xterm.js/PTY terminal, process manager, safe local checkpoints, restore preview | Not Started |
| **11** | Full automation controls | Opt-in autonomous mode, budgets/turns, approval gates, pause/resume, recovery | Not Started |
| **12** | Security and reliability hardening | Threat model tests, malicious fixtures, IPC audit, secret redaction, log bounds | Not Started |
| **13** | Advanced IDE features | Search, LSP (if justified), preview, ACP upgrade, optional MCP/GitHub backup | Not Started |
| **14** | Release | Windows packaging, clean-machine installer test, user/troubleshooting docs | Not Started |

## Related Governance Documents

- [INTEGRATION_REPORT.md](INTEGRATION_REPORT.md) — Verified environment, official provider contracts, capability matrix, and Go/No-Go verdict
- [ARCHITECTURE.md](ARCHITECTURE.md) — System design, adapter contract v1, state machine, and minimal Phase 1 file layout
- [SECURITY.md](SECURITY.md) — Threat model, credential storage, Windows sandbox gaps, and approval rules
- [PROJECT_STATUS.json](../implementation/PROJECT_STATUS.json) — Machine-readable phase, provider, environment, and blocker state
- [CURRENT_TASK.md](../implementation/CURRENT_TASK.md) — Proposed bounded Phase 1 POC task specification and acceptance criteria
- [IMPLEMENTATION_REPORT.md](../implementation/IMPLEMENTATION_REPORT.md) — Phase 0 execution evidence and truthful test status
- [DECISIONS.md](../implementation/DECISIONS.md) — Architectural Decision Records (ADRs)
