import React, { useState } from 'react';
import {
  CheckCircle2,
  Cpu,
  FolderGit2,
  FolderOpen,
  FolderPlus,
  GitBranch,
  ShieldCheck,
  Terminal,
} from 'lucide-react';
import { useAppStore } from '../stores/app-store.js';
import { useWorkspaceStore } from '../stores/workspace-store.js';

export function HomePage() {
  const { providers, setActiveNav } = useAppStore();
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

  const chatgpt = providers.find((p) => p.id === 'chatgpt');
  const antigravity = providers.find((p) => p.id === 'antigravity');
  const gemini = providers.find((p) => p.id === 'gemini');

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      {/* Hero Banner */}
      <div className="flex items-center gap-4 pt-1">
        <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl border border-[var(--nexus-accent)]/40 bg-[var(--nexus-accent-soft)] shadow-[0_0_24px_rgba(32,227,178,0.16)]">
          <svg width="26" height="26" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path
              d="M12 2.5L20 7V17L12 21.5L4 17V7L12 2.5Z"
              stroke="#20E3B2"
              strokeWidth="1.9"
            />
            <path
              d="M8.5 15.5V8.5L15.5 15.5V8.5"
              stroke="#20E3B2"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </div>
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#F1F5F9]">
            Welcome to Nexus AI IDE
          </h1>
          <p className="mt-0.5 text-xs text-[var(--nexus-muted)]">
            Your local-first, subscription-powered multi-agent development environment
          </p>
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-12">
        {/* Left 8 Cols: Start a Project + Recent Local Projects */}
        <div className="space-y-6 lg:col-span-8">
          <section className="space-y-3">
            <div>
              <h2 className="text-sm font-semibold text-[#F1F5F9]">Start a project</h2>
              <p className="text-xs text-[var(--nexus-muted)]">
                Create or open a local workspace to browse code, edit in Monaco, and discuss architecture.
              </p>
            </div>

            <div className="grid gap-3 sm:grid-cols-3">
              <button
                type="button"
                onClick={() => setCreating((v) => !v)}
                className="flex flex-col items-start gap-2.5 rounded-xl border border-[var(--nexus-accent)]/50 bg-[#0F1E24] p-4 text-left transition hover:border-[var(--nexus-accent)] hover:bg-[#13262E]"
              >
                <FolderPlus size={20} className="text-[var(--nexus-accent)]" />
                <div>
                  <div className="text-xs font-semibold text-[#F1F5F9]">New project</div>
                  <div className="mt-1 text-[11px] leading-relaxed text-[var(--nexus-muted)]">
                    Create a new empty local project directory
                  </div>
                </div>
              </button>

              <button
                type="button"
                onClick={handleOpenFolder}
                className="flex flex-col items-start gap-2.5 rounded-xl border border-[var(--nexus-border)] bg-[var(--nexus-panel)] p-4 text-left transition hover:border-[var(--nexus-accent)]/60 hover:bg-[var(--nexus-elevated)]"
              >
                <FolderOpen size={20} className="text-[#CBD5E1]" />
                <div>
                  <div className="text-xs font-semibold text-[#F1F5F9]">Open folder</div>
                  <div className="mt-1 text-[11px] leading-relaxed text-[var(--nexus-muted)]">
                    Select an existing project folder on your device
                  </div>
                </div>
              </button>

              <div
                className="flex flex-col items-start gap-2.5 rounded-xl border border-[var(--nexus-border)]/70 bg-[var(--nexus-panel)]/60 p-4 text-left opacity-70"
                title="GitHub clone is scheduled for Phase 12"
              >
                <GitBranch size={20} className="text-[var(--nexus-muted)]" />
                <div>
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-[#CBD5E1]">
                    Clone repository
                    <span className="rounded bg-[#1F2B38] px-1.5 py-0.5 text-[9px] text-[var(--nexus-muted)]">
                      Phase 12
                    </span>
                  </div>
                  <div className="mt-1 text-[11px] leading-relaxed text-[var(--nexus-muted)]">
                    Remote Git operations remain disabled in Phases 3–5
                  </div>
                </div>
              </div>
            </div>

            {creating && (
              <form
                onSubmit={handleCreateProject}
                className="flex flex-wrap items-center gap-2 rounded-lg border border-[var(--nexus-border)] bg-[var(--nexus-panel)] p-3"
              >
                <input
                  type="text"
                  placeholder="New project folder name..."
                  value={folderName}
                  onChange={(e) => setFolderName(e.target.value)}
                  className="min-w-[220px] flex-1 rounded-md border border-[var(--nexus-border)] bg-[var(--nexus-bg)] px-3 py-1.5 text-xs text-[#F1F5F9] outline-none focus:border-[var(--nexus-accent)]"
                />
                <button
                  type="submit"
                  className="rounded-md bg-[var(--nexus-accent)] px-3.5 py-1.5 text-xs font-semibold text-[#081217] hover:opacity-90"
                >
                  Choose Parent &amp; Create
                </button>
              </form>
            )}
          </section>

          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-sm font-semibold text-[#F1F5F9]">Recent local projects</h2>
                <p className="text-xs text-[var(--nexus-muted)]">
                  Your recently opened workspaces on this device
                </p>
              </div>
              {activeWorkspace && (
                <button
                  type="button"
                  onClick={() => setActiveNav('workspace')}
                  className="rounded-md border border-[var(--nexus-accent)]/40 bg-[var(--nexus-accent-soft)] px-2.5 py-1 text-[11px] font-medium text-[var(--nexus-accent)] hover:bg-[var(--nexus-accent)]/20"
                >
                  Resume {activeWorkspace.name}
                </button>
              )}
            </div>

            <div className="divide-y divide-[var(--nexus-border)] overflow-hidden rounded-xl border border-[var(--nexus-border)] bg-[var(--nexus-panel)]">
              {recentWorkspaces.length === 0 ? (
                <div className="p-6 text-center text-xs text-[var(--nexus-muted)]">
                  No recent projects yet. Click <strong>Open folder</strong> or{' '}
                  <strong>New project</strong> above to get started.
                </div>
              ) : (
                recentWorkspaces.map((item) => (
                  <button
                    key={item.path}
                    type="button"
                    onClick={async () => {
                      const ok = await openWorkspaceByPath(item.path);
                      if (ok) setActiveNav('workspace');
                    }}
                    className="flex w-full items-center justify-between px-4 py-3 text-left transition hover:bg-[var(--nexus-elevated)]"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <FolderGit2 size={17} className="shrink-0 text-[var(--nexus-accent)]" />
                      <div className="min-w-0">
                        <div className="truncate text-xs font-semibold text-[#F1F5F9]">
                          {item.name}
                        </div>
                        <div className="truncate font-mono text-[11px] text-[var(--nexus-muted)]">
                          {item.path}
                        </div>
                      </div>
                    </div>
                    <span className="shrink-0 rounded border border-[var(--nexus-border)] bg-[#0E151E] px-2 py-0.5 text-[10px] text-[var(--nexus-accent)]">
                      Open
                    </span>
                  </button>
                ))
              )}
            </div>
          </section>
        </div>

        {/* Right 4 Cols: Get Ready Onboarding + Local Data Privacy */}
        <div className="space-y-4 lg:col-span-4">
          <section className="rounded-xl border border-[var(--nexus-border)] bg-[var(--nexus-panel)] p-4 space-y-4">
            <div>
              <h2 className="text-sm font-semibold text-[#F1F5F9]">Get ready</h2>
              <p className="mt-0.5 text-xs text-[var(--nexus-muted)]">
                Subscription-backed AI accounts in your local workspace.
              </p>
            </div>

            <div className="space-y-3">
              {/* Step 1: ChatGPT */}
              <div className="flex items-start justify-between gap-2 rounded-lg border border-[var(--nexus-border)] bg-[#0E151E] p-3">
                <div className="flex items-start gap-2.5">
                  <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-violet-500/20 text-[11px] font-semibold text-violet-300">
                    1
                  </span>
                  <div>
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-[#F1F5F9]">
                      <Cpu size={13} className="text-violet-300" />
                      ChatGPT (Supervisor)
                    </div>
                    <p className="mt-0.5 text-[11px] text-[var(--nexus-muted)]">
                      Official Sign in with ChatGPT for planning &amp; discussion.
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setActiveNav('settings')}
                  className={`shrink-0 rounded-md px-2.5 py-1 text-[11px] font-semibold ${
                    chatgpt?.connectionStatus === 'connected'
                      ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                      : 'bg-[var(--nexus-accent)] text-[#081217]'
                  }`}
                >
                  {chatgpt?.connectionStatus === 'connected' ? 'Connected' : 'Connect'}
                </button>
              </div>

              {/* Step 2: Antigravity CLI */}
              <div className="flex items-start justify-between gap-2 rounded-lg border border-[var(--nexus-border)] bg-[#0E151E] p-3">
                <div className="flex items-start gap-2.5">
                  <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-teal-500/20 text-[11px] font-semibold text-teal-300">
                    2
                  </span>
                  <div>
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-[#F1F5F9]">
                      <Terminal size={13} className="text-teal-300" />
                      Antigravity CLI
                    </div>
                    <p className="mt-0.5 text-[11px] text-[var(--nexus-muted)]">
                      Fixed Developer Agent (`agy.exe` status verified; dispatch in Phase 6).
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setActiveNav('settings')}
                  className={`shrink-0 rounded-md px-2.5 py-1 text-[11px] font-semibold ${
                    antigravity?.connectionStatus === 'connected'
                      ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                      : 'bg-[var(--nexus-elevated)] text-[#F1F5F9]'
                  }`}
                >
                  {antigravity?.connectionStatus === 'connected' ? 'Connected' : 'Check CLI'}
                </button>
              </div>

              {/* Step 3: Gemini (deferred) */}
              <div className="flex items-start justify-between gap-2 rounded-lg border border-[var(--nexus-border)] bg-[#0E151E]/70 p-3 opacity-80">
                <div className="flex items-start gap-2.5">
                  <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-slate-700/60 text-[11px] font-semibold text-slate-300">
                    3
                  </span>
                  <div>
                    <div className="text-xs font-semibold text-[#CBD5E1]">
                      Gemini &amp; Claude (optional)
                    </div>
                    <p className="mt-0.5 text-[11px] text-[var(--nexus-muted)]">
                      Scheduled for Phases 9 &amp; 13 official validation.
                    </p>
                  </div>
                </div>
                <span className="shrink-0 rounded bg-[#1F2B38] px-2 py-1 text-[10px] text-[var(--nexus-muted)]">
                  {gemini?.connectionStatus === 'unavailable' ? 'Unavailable' : 'Deferred'}
                </span>
              </div>
            </div>
          </section>

          <section className="rounded-xl border border-[var(--nexus-border)] bg-[var(--nexus-panel)] p-4">
            <div className="flex items-center gap-2 text-xs font-semibold text-[#F1F5F9]">
              <ShieldCheck size={16} className="text-[var(--nexus-accent)]" />
              Local data privacy
            </div>
            <p className="mt-1.5 text-[11px] leading-relaxed text-[var(--nexus-muted)]">
              Your projects and DPAPI-encrypted tokens stay on your device. Sensitive files (`.env*`,
              keys, credentials) are blocked from AI context by default.
            </p>
          </section>
        </div>
      </div>
    </div>
  );
}
