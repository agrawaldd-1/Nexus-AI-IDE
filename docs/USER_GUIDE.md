# Nexus AI IDE — User Guide (Phases 3–5)

## 1. System Requirements (Windows 11)
- **OS:** Windows 11 Pro 64-bit (Build 26300 verified)
- **Node.js:** v26.15.1 (or compatible Node 20+ LTS)
- **Git:** 2.x (`git` on `PATH` for read-only diff and checkpoint features)
- **ChatGPT Subscription:** Eligible ChatGPT Plus/Pro/Team account via official Sign in with ChatGPT (SIWC)
- **Google Antigravity:** Locally installed unmodified `agy.exe` (e.g., `%USERPROFILE%\.gemini\bin\agy.exe`)

> **PowerShell Note:** On Windows systems where PowerShell execution policy blocks `.ps1` shims, invoke `npm.cmd`, `npx.cmd`, and `node` directly.

---

## 2. Installing, Building & Launching
```powershell
npm.cmd install
npm.cmd run desktop:build
npm.cmd run desktop:start
```
- `desktop:build` bundles the React + Tailwind + Monaco frontend (including local Monaco web workers) into `apps/desktop/dist/`.
- `desktop:start` launches the hardened Electron desktop application and starts the authenticated loopback Express backend (`127.0.0.1:<ephemeral-port>`).

---

## 3. Running Tests
- **Deterministic Unit & Integration Suite (62 tests across 11 files):**
  ```powershell
  npm.cmd test
  ```
- **Desktop End-to-End Smoke Tests (requires `npm.cmd run desktop:build` first):**
  - Phase 3 Shell & Express Security: `node tests/e2e/desktop-phase3.mjs`
  - Phase 4 Workspace & Monaco Editor: `node tests/e2e/desktop-phase4.mjs`
  - Phase 5 Live ChatGPT Discussion & Recovery: `node tests/e2e/desktop-phase5.mjs`

---

## 4. Using the IDE
1. **Home:** Open an existing local folder, create a new empty project folder, or reopen a recent workspace.
2. **Workspace & Monaco Editor:** Browse files lazily in the left Explorer, edit across multiple tabs (`Ctrl+S` to save), search file names or content, and inspect read-only Git changes with Monaco's Diff Editor. External edits trigger non-destructive conflict prompts.
3. **Settings -> AI Providers & Supervisor:**
   - View **ChatGPT** connection status, discovered eligible models, and connect/reauthenticate/disconnect controls.
   - View **Google Antigravity** CLI detection (`agy.exe` path, version, auth status, and supported quota summary). Antigravity is the **Fixed Developer Agent** (live desktop task dispatch arrives in Phase 6).
   - **Google Gemini** and **Claude** remain honestly marked **Unavailable** until their official integrations are validated in later phases.
4. **Discussion (Read-Only):**
   - Start or search project discussions, pick a discovered ChatGPT model, select explicit workspace files or read-only Git diff in the right **Workspace Context** panel, and stream responses in real time.
   - Discussion mode is **strictly read-only** — it never edits files, runs terminal commands, or launches Antigravity.
   - To start a coding task, click **Create implementation task** in Discussion to generate a validated `TaskSpec` proposal, then review and approve it in **Agent Control** or **Approvals**.
5. **Agent Control (Live Execution, Verification & Review):**
   - Approve pending **Developer Task Dispatch** requests to launch Antigravity inside the active workspace.
   - Approve **Isolated Verification** (`node --permission --test --test-isolation=none`) after file changes are collected.
   - Run **Supervisor Review (ChatGPT)** against actual local diffs and test results, approve bounded corrections if requested, or click **Stop Run** to cancel active execution safely.

---

## 5. Security & Recovery
- **Credentials:** ChatGPT tokens are encrypted with Windows DPAPI under `%LOCALAPPDATA%\NexusAIIDE\poc-auth\` and never exposed to the React renderer or Express responses.
- **Sensitive Files:** `.env*`, private keys, SSH credentials, and `.npmrc` are blocked from AI context by default.
- **State Recovery:** Corrupted `state.json` files are backed up automatically and reset cleanly. Interrupted streaming chat messages are marked `interrupted` on restart so you can retry safely.
