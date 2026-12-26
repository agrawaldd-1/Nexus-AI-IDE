import React, { useState } from 'react';
import { useAppStore } from '../stores/app-store.js';
import { ProvidersPage } from '../features/providers/ProvidersPage.jsx';

export function SettingsPage() {
  const { settings, updateSettings, providers, backendStatus, appInfo } = useAppStore();
  const [tab, setTab] = useState('providers');
  const [statusMsg, setStatusMsg] = useState(null);

  const handlePatch = async (patch) => {
    setStatusMsg(null);
    try {
      await updateSettings(patch);
      setStatusMsg('Settings updated.');
    } catch (err) {
      setStatusMsg(err?.message ?? 'Failed to update settings.');
    }
  };

  return (
    <div className="mx-auto max-w-5xl space-y-5">
      <div className="flex items-center gap-2 border-b border-[var(--nexus-border)] pb-3">
        <button
          type="button"
          onClick={() => setTab('providers')}
          className={`rounded px-3 py-1.5 text-xs font-medium ${
            tab === 'providers'
              ? 'bg-[var(--nexus-accent)] text-[#0A1017]'
              : 'bg-[var(--nexus-panel)] text-[var(--nexus-muted)] hover:text-[#F1F5F9]'
          }`}
        >
          AI Providers &amp; Supervisor
        </button>
        <button
          type="button"
          onClick={() => setTab('general')}
          className={`rounded px-3 py-1.5 text-xs font-medium ${
            tab === 'general'
              ? 'bg-[var(--nexus-accent)] text-[#0A1017]'
              : 'bg-[var(--nexus-panel)] text-[var(--nexus-muted)] hover:text-[#F1F5F9]'
          }`}
        >
          General &amp; System
        </button>
      </div>

      {tab === 'providers' ? (
        <ProvidersPage />
      ) : (
        <>
          <section className="rounded-lg border border-[var(--nexus-border)] bg-[var(--nexus-panel)] p-4 space-y-4">
        <h1 className="text-sm font-semibold">Application Settings</h1>

        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block space-y-1.5 text-xs">
            <span className="text-[var(--nexus-muted)]">Theme</span>
            <select
              value={settings.theme}
              onChange={(e) => handlePatch({ theme: e.target.value })}
              className="w-full rounded border border-[var(--nexus-border)] bg-[var(--nexus-bg)] px-2.5 py-1.5 text-xs"
            >
              <option value="dark">Dark (Default)</option>
              <option value="light">Light</option>
            </select>
          </label>

          <label className="block space-y-1.5 text-xs">
            <span className="text-[var(--nexus-muted)]">Default Supervisor</span>
            <select
              value={settings.defaultSupervisor}
              onChange={(e) => handlePatch({ defaultSupervisor: e.target.value })}
              className="w-full rounded border border-[var(--nexus-border)] bg-[var(--nexus-bg)] px-2.5 py-1.5 text-xs"
            >
              <option value="chatgpt">ChatGPT (Validated)</option>
              <option value="gemini" disabled>
                Google Gemini (Unavailable — Phase 9)
              </option>
              <option value="claude" disabled>
                Claude (Unavailable — Phase 13)
              </option>
            </select>
          </label>

          <label className="block space-y-1.5 text-xs">
            <span className="text-[var(--nexus-muted)]">Editor Font Size</span>
            <input
              type="number"
              min={11}
              max={22}
              value={settings.fontSize}
              onChange={(e) => handlePatch({ fontSize: Number(e.target.value) })}
              className="w-full rounded border border-[var(--nexus-border)] bg-[var(--nexus-bg)] px-2.5 py-1.5 text-xs"
            />
          </label>
        </div>

        {statusMsg && <p className="text-xs text-[var(--nexus-accent)]">{statusMsg}</p>}
      </section>

      <section className="rounded-lg border border-[var(--nexus-border)] bg-[var(--nexus-panel)] p-4">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-[var(--nexus-muted)]">
          Provider &amp; Backend Status
        </h2>
        <div className="mt-3 space-y-2 text-xs">
          <div className="flex justify-between rounded bg-[var(--nexus-bg)] px-3 py-2">
            <span>Express Loopback Server</span>
            <span className="font-mono">
              {backendStatus?.connected ? `127.0.0.1:${backendStatus.port} (Authenticated)` : 'Offline'}
            </span>
          </div>
          <div className="flex justify-between rounded bg-[var(--nexus-bg)] px-3 py-2">
            <span>App Version</span>
            <span className="font-mono">{appInfo?.version ?? '0.2.0'}</span>
          </div>
          {providers.map((p) => (
            <div key={p.id} className="flex justify-between rounded bg-[var(--nexus-bg)] px-3 py-2">
              <span>
                {p.name} <span className="text-[var(--nexus-muted)]">({p.role})</span>
              </span>
              <span className="font-mono capitalize">{p.connectionStatus ?? p.status}</span>
            </div>
          ))}
        </div>
      </section>
        </>
      )}
    </div>
  );
}
