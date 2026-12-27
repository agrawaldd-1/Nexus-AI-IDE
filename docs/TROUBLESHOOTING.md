# Nexus AI IDE — Troubleshooting

## Installer / Startup Issues

- **Windows SmartScreen warning:** The `0.2.0-beta.1` installer is unsigned. Verify the SHA-256 hash before running.
- **Backend startup failed dialog:** Check if antivirus or firewall software is blocking local loopback (`127.0.0.1`) ephemeral ports.

## Provider Issues

- **ChatGPT shows Disconnected or Expired:** Reconnect via **Settings → AI Accounts → Connect ChatGPT**. If token refresh fails, disconnect and sign in again.
- **Antigravity CLI not detected:** Verify `agy.exe` is installed and accessible via `PATH` or standard installation paths.
- **Gemini or Claude marked Unavailable:** Neither CLI is installed/validated on this host. Nexus intentionally keeps them unavailable rather than using unofficial workarounds.

## Verification & Execution Issues

- **`BLOCKED_ISOLATION_UNAVAILABLE`:** Docker/OS container isolation is not available on this host. Live automated verification is restricted to registered disposable test fixtures to protect real user repositories.
- **Terminal fails to spawn:** Ensure `powershell.exe` or `cmd.exe` is available and that `node-pty` prebuilt binaries are intact (`asarUnpack` in packaged builds).
