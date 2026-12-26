import React, { useState } from 'react';
import { FolderPlus, FolderOpen, Cpu, ShieldCheck, ArrowRight } from 'lucide-react';
import { useAppStore } from '../stores/app-store.js';
import { useWorkspaceStore } from '../stores/workspace-store.js';

export function HomePage() {
  const { appInfo, providers, backendStatus, setActiveNav } = useAppStore();
  const {
    activeWorkspace,
    recentWorkspaces,
    openWorkspaceDialog,
    openWorkspaceByPath,
    createEmptyProject,
  } = useWorkspaceStore();
  const [creating, setCreating] = useState(false);
  const [folderName, setFolderName] = useState('');

  const handleOpenFolder = async () => {
    const ok = await openWorkspaceDialog();
    if (ok) setActiveNav('workspace');
  };

  const handleCreateProject = async (e) => {
    e.preventDefault();
    if (!folderName.trim()) return;
    const ok = await createEmptyProject(folderName);
    if (ok) {
      setCreating(false);
      setFolderName('');
      setActiveNav('workspace');
    }
  };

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
            onClick={() => setCreating((v) => !v)}
            className="flex flex-col items-start gap-2 rounded-md border border-[var(--nexus-border)] bg-[var(--nexus-elevated)] p-3.5 text-left hover:border-[var(--nexus-accent)]"
          >
            <FolderPlus size={18} className="text-[var(--nexus-accent)]" />
            <div className="text-xs font-semibold">New Project</div>
            <div className="text-[11px] text-[var(--nexus-muted)]">Create empty local folder</div>
          </button>

          <button
            type="button"
            onClick={handleOpenFolder}
            className="flex flex-col items-start gap-2 rounded-md border border-[var(--nexus-border)] bg-[var(--nexus-elevated)] p-3.5 text-left hover:border-[var(--nexus-accent)]"
          >
            <FolderOpen size={18} className="text-[var(--nexus-accent)]" />
            <div className="text-xs font-semibold">Open Folder</div>
            <div className="text-[11px] text-[var(--nexus-muted)]">Select approved workspace</div>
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
        {creating && (
          <form onSubmit={handleCreateProject} className="mt-4 flex items-center gap-2">
            <input
              type="text"
              placeholder="New project folder name..."
              value={folderName}
              onChange={(e) => setFolderName(e.target.value)}
              className="rounded border border-[var(--nexus-border)] bg-[var(--nexus-bg)] px-2.5 py-1.5 text-xs"
            />
            <button
              type="submit"
              className="rounded bg-[var(--nexus-accent)] px-3 py-1.5 text-xs font-semibold text-[#10151E]"
            >
              Choose Parent &amp; Create
            </button>
          </form>
        )}
      </section>

      <div className="grid gap-4 md:grid-cols-2">
        <section className="rounded-lg border border-[var(--nexus-border)] bg-[var(--nexus-panel)] p-4">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-[var(--nexus-muted)]">
            Recent Projects
          </h2>
          {recentWorkspaces.length === 0 ? (
            <p className="mt-3 text-xs text-[var(--nexus-muted)]">
              No recent projects yet. Open a folder to get started.
            </p>
          ) : (
            <ul className="mt-3 space-y-1.5">
              {recentWorkspaces.map((w) => (
                <li key={w.id}>
                  <button
                    type="button"
                    onClick={async () => {
                      const ok = await openWorkspaceByPath(w.path);
                      if (ok) setActiveNav('workspace');
                    }}
                    className={`flex w-full items-center justify-between rounded px-2.5 py-2 text-left text-xs hover:bg-[var(--nexus-elevated)] ${
                      activeWorkspace?.id === w.id ? 'border border-[var(--nexus-accent)]/40 bg-[var(--nexus-elevated)]' : ''
                    }`}
                  >
                    <span className="font-semibold">{w.name}</span>
                    <span className="ml-3 truncate font-mono text-[11px] text-[var(--nexus-muted)]">
                      {w.path}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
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
