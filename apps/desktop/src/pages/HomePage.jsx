import React from 'react';
import { FolderPlus, FolderOpen, Cpu, ShieldCheck, ArrowRight } from 'lucide-react';
import { useAppStore } from '../stores/app-store.js';

export function HomePage() {
  const { appInfo, providers, backendStatus, setActiveNav } = useAppStore();

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <section className="rounded-lg border border-[var(--nexus-border)] bg-[var(--nexus-panel)] p-5">
        <h1 className="text-lg font-semibold text-[var(--nexus-text)]">Nexus AI IDE</h1>
        <p className="mt-1 text-xs text-[var(--nexus-muted)]">
          Local-first, subscription-powered multi-agent desktop IDE. Phase 3 Desktop &amp; Express
          Backend Foundation is active (live workspace editing and live AI chat arrive in Phases 4–5).
        </p>

        <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <button
            type="button"
            disabled
            title="Scheduled for Phase 4"
            className="flex flex-col items-start gap-2 rounded-md border border-[var(--nexus-border)] bg-[var(--nexus-elevated)]/50 p-3.5 text-left opacity-65 cursor-not-allowed"
          >
            <FolderPlus size={18} className="text-[var(--nexus-accent)]" />
            <div className="text-xs font-semibold">New Project</div>
            <div className="text-[11px] text-[var(--nexus-muted)]">Scheduled for Phase 4</div>
          </button>

          <button
            type="button"
            disabled
            title="Scheduled for Phase 4"
            className="flex flex-col items-start gap-2 rounded-md border border-[var(--nexus-border)] bg-[var(--nexus-elevated)]/50 p-3.5 text-left opacity-65 cursor-not-allowed"
          >
            <FolderOpen size={18} className="text-[var(--nexus-accent)]" />
            <div className="text-xs font-semibold">Open Folder</div>
            <div className="text-[11px] text-[var(--nexus-muted)]">Scheduled for Phase 4</div>
          </button>

          <button
            type="button"
            onClick={() => setActiveNav('settings')}
            className="flex flex-col items-start gap-2 rounded-md border border-[var(--nexus-border)] bg-[var(--nexus-elevated)] p-3.5 text-left hover:border-[var(--nexus-accent)]"
          >
            <Cpu size={18} className="text-[var(--nexus-supervisor)]" />
            <div className="flex w-full items-center justify-between text-xs font-semibold">
              <span>Provider Setup</span>
              <ArrowRight size={13} />
            </div>
            <div className="text-[11px] text-[var(--nexus-muted)]">
              Inspect Supervisor &amp; Antigravity status
            </div>
          </button>

          <button
            type="button"
            onClick={() => setActiveNav('agent-control')}
            className="flex flex-col items-start gap-2 rounded-md border border-[var(--nexus-border)] bg-[var(--nexus-elevated)] p-3.5 text-left hover:border-[var(--nexus-accent)]"
          >
            <ShieldCheck size={18} className="text-[var(--nexus-developer)]" />
            <div className="flex w-full items-center justify-between text-xs font-semibold">
              <span>Mock Agent Demo</span>
              <ArrowRight size={13} />
            </div>
            <div className="text-[11px] text-[var(--nexus-muted)]">
              Preview bounded orchestration timeline
            </div>
          </button>
        </div>
      </section>

      <div className="grid gap-4 md:grid-cols-2">
        <section className="rounded-lg border border-[var(--nexus-border)] bg-[var(--nexus-panel)] p-4">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-[var(--nexus-muted)]">
            Recent Projects
          </h2>
          <p className="mt-3 text-xs text-[var(--nexus-muted)]">
            No workspace opened yet. Project history and local Monaco editing will be enabled in Phase 4.
          </p>
        </section>

        <section className="rounded-lg border border-[var(--nexus-border)] bg-[var(--nexus-panel)] p-4">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-[var(--nexus-muted)]">
            Application &amp; Provider Summary
          </h2>
          <dl className="mt-3 space-y-2 text-xs">
            <div className="flex justify-between">
              <dt className="text-[var(--nexus-muted)]">Version / Phase</dt>
              <dd className="font-mono">
                {appInfo?.version ?? '0.2.0'} ({appInfo?.phase ?? 'phase-3'})
              </dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-[var(--nexus-muted)]">Express Loopback</dt>
              <dd className="font-mono">
                {backendStatus?.connected
                  ? `${backendStatus.host}:${backendStatus.port}`
                  : 'Disconnected'}
              </dd>
            </div>
            {providers.map((p) => (
              <div key={p.id} className="flex justify-between">
                <dt className="text-[var(--nexus-muted)]">{p.name}</dt>
                <dd className="font-mono capitalize">{p.connectionStatus}</dd>
              </div>
            ))}
          </dl>
        </section>
      </div>
    </div>
  );
}
