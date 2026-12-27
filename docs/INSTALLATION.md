# Nexus AI IDE — Installation Guide (v0.2.0-beta.1)

**Release Classification:** `BETA_RELEASE` / `DESKTOP_PREVIEW` (Windows x64)

## System Requirements

- **Operating System:** Windows 10 or Windows 11 (x64)
- **Node.js (for project verification / development):** Node.js 24+ or 26+ (LTS/Current)
- **Git:** Git for Windows (`git.exe` in `PATH`) for repository status, diff, and checkpoint features
- **Optional Provider CLIs:**
  - Google Antigravity CLI (`agy.exe`, tested with v1.6.4) for Developer execution
  - Google Gemini CLI / Anthropic Claude Code CLI (currently `unavailable` unless officially installed and validated)
- **Container Isolation (Optional):** Docker Desktop (currently `DOCKER_UNAVAILABLE` on unconfigured hosts; real-project autonomous execution remains `BLOCKED_ISOLATION_UNAVAILABLE`)

## Installing via Windows NSIS Installer

1. Locate `Nexus-AI-IDE-Setup-0.2.0-beta.1.exe` in the `release/` build output directory.
2. Note on Code Signing: This beta installer is **unsigned** (no code signing certificate configured). Windows SmartScreen may display a prompt on first launch; verify the SHA-256 checksum before proceeding.
3. Run the installer and follow the NSIS setup wizard (allows choosing the installation directory and creating Desktop / Start Menu shortcuts).
4. Launch **Nexus AI IDE** from the Start Menu or Desktop shortcut.

## Running from Source (Development)

```powershell
npm.cmd install
npm.cmd run desktop:build
npm.cmd run desktop:start
```

## Uninstalling

Use **Settings → Apps → Installed apps → Nexus AI IDE → Uninstall**, or run the uninstaller in the installation folder. User data and SQLite state in `%APPDATA%\nexus-ai-ide` are preserved unless manually removed.
