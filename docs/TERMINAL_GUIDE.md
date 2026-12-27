# Nexus AI IDE — Integrated Terminal & Process Guide

## Integrated Terminal

Nexus AI IDE includes a multi-tab integrated terminal powered by `@xterm/xterm` and `node-pty`.

### Supported Shells (Windows)
- **PowerShell** (`powershell.exe`, respecting your existing Windows execution policy)
- **Command Prompt** (`cmd.exe`)
- **Git Bash** (when installed in standard locations)

### Capabilities
- Multiple terminal tabs with rename, close, clear, and resize (`FitAddon`)
- Full ANSI color support and scrollback buffer
- In-terminal output search (`SearchAddon`)
- Working directory anchored to the currently approved project root
- Exit-code reporting and process-exit notifications
- **Security Boundary:** Manual terminal sessions are strictly isolated from AI-controlled verification commands. Opening a project never auto-executes commands.

## Process Manager

The **Processes** tab in the bottom workspace panel allows you to:
- Start approved project dev/build/test scripts
- Stream live stdout/stderr output
- Inspect PID, status, and exit codes
- Terminate process trees cleanly (`Stop`)

## Source Control & Safe Checkpoints

The **Source Control** panel provides:
- Staged, unstaged, and untracked file status (`git status`)
- Unified diff preview before staging or committing
- **Safe Checkpoints:** Create Git-backed workspace checkpoints (`CheckpointService`) before autonomous runs or manual refactors, and restore to a prior checkpoint with explicit confirmation.
