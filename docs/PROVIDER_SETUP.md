# Nexus AI IDE — Provider Setup Guide

Nexus AI IDE uses officially supported, subscription-based provider integrations. It never extracts credentials from third-party apps or enables automatic paid API fallback.

## 1. ChatGPT (Primary Selectable Supervisor — Validated)

- **Method:** Official Sign in with ChatGPT (OAuth 2.0 / OIDC with PKCE + loopback callback + dynamic public client registration).
- **Storage:** Tokens encrypted via Windows DPAPI outside the repository.
- **Setup:** Open **Settings → AI Accounts → Connect ChatGPT**, complete sign-in in your system browser, and return to the IDE.

## 2. Google Antigravity (Fixed Developer Agent — Validated)

- **Method:** Official unmodified local `agy.exe` CLI (tested with v1.6.4).
- **Setup:** Ensure Antigravity CLI is installed and authenticated on your machine. Nexus detects `agy.exe` automatically and reports its connection status and version.
- **Restrictions:** Paid overages and automatic credit purchases remain disabled. Workspace paths are explicitly passed without shell interpolation.

## 3. Google Gemini (Selectable Supervisor — Currently Unavailable)

- **Status:** `unavailable` on hosts without an officially installed and validated Gemini CLI/runtime.
- **Behavior:** Reported honestly in the UI and `/api/providers` endpoint; cannot be selected as active Supervisor until validated.

## 4. Anthropic Claude (Selectable Supervisor — Currently Unavailable)

- **Status:** `unavailable` on hosts without an officially installed and validated Claude Code CLI (`claude`).
- **Behavior:** Registered in `ProviderManager` with fail-closed discovery (`packages/providers/claude/index.js`); never falls back to unconfigured API keys.
