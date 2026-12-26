import React from 'react';
import {
  CheckCircle2,
  ClipboardCheck,
  FolderGit2,
  Home,
  LayoutList,
  MessageSquare,
  Minus,
  PanelRightClose,
  PanelRightOpen,
  PlayCircle,
  Settings,
  Square,
  Workflow,
  X,
} from 'lucide-react';
import { desktopApi } from '../services/desktop-api.js';
import { useAppStore } from '../stores/app-store.js';
import { useWorkspaceStore } from '../stores/workspace-store.js';

const NAV_ITEMS = [
  { id: 'home', label: 'Home', icon: Home, available: true },
  { id: 'workspace', label: 'Workspace', icon: FolderGit2, available: true },
  { id: 'discussion', label: 'Discussion', icon: MessageSquare, available: false, phaseLabel: 'Phase 5' },
  { id: 'agent-control', label: 'Agent Control', icon: Workflow, available: true },
  { id: 'project-plan', label: 'Project Plan', icon: LayoutList, available: true },
  { id: 'automation', label: 'Automation', icon: PlayCircle, available: false, phaseLabel: 'Phase 8' },
  { id: 'approvals', label: 'Approvals', icon: ClipboardCheck, available: true },
  { id: 'settings', label: 'Settings', icon: Settings, available: true },
];

export function AppShell({ children }) {
  const {
    activeNav,
    setActiveNav,
    backendStatus,
    providers,
    architecture,
    settings,
    events,
    updateSettings,
    toggleMaximize,
  } = useAppStore();
  const { activeWorkspace, gitStatus } = useWorkspaceStore();

  const activeSup = architecture?.activeSupervisor ?? settings.defaultSupervisor ?? 'chatgpt';
  const supProvider = providers.find((p) => p.id === activeSup);
  const devProvider = providers.find((p) => p.id === 'antigravity');

  return (
    <div
      className={`flex h-screen w-screen flex-col overflow-hidden bg-[var(--nexus-bg)] text-[var(--nexus-text)] ${
        settings.theme === 'light' ? 'theme-light' : ''
      }`}
    >
      {/* Top Application Bar */}
      <header className="app-drag flex h-11 shrink-0 items-center justify-between border-b border-[var(--nexus-border)] bg-[var(--nexus-panel)] px-3 select-none">
        <div className="app-no-drag flex items-center gap-2.5">
          <svg
            width="20"
            height="20"
            viewBox="0 0 24 24"
            fill="none"
            aria-label="Nexus AI IDE logo"
            className="shrink-0"
          >
            <rect x="2" y="2" width="20" height="20" rx="5" stroke="#36D2B2" strokeWidth="1.8" />
            <path d="M7.5 16.5V7.5L16.5 16.5V7.5" stroke="#A78BFA" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          <span className="text-sm font-semibold tracking-tight">Nexus AI IDE</span>
          <span className="rounded border border-[var(--nexus-border)] bg-[var(--nexus-elevated)] px-2 py-0.5 text-[11px] text-[var(--nexus-muted)]">
            {activeWorkspace ? activeWorkspace.name : 'No workspace open'}
          </span>
        </div>

        <div className="app-no-drag flex items-center gap-2">
          <span
            className="flex items-center gap-1.5 rounded bg-[var(--nexus-elevated)] px-2 py-0.5 text-[11px] text-[var(--nexus-muted)]"
            title="Express Loopback Status"
          >
            <span
              className={`h-2 w-2 rounded-full ${
                backendStatus?.connected ? 'bg-[#10B981]' : 'bg-[#F59E0B]'
              }`}
            />
            {backendStatus?.connected ? `127.0.0.1:${backendStatus.port}` : 'Connecting'}
          </span>

          <button
            type="button"
            onClick={() => updateSettings({ showRightPanel: !settings.showRightPanel })}
            className="rounded p-1.5 text-[var(--nexus-muted)] hover:bg-[var(--nexus-elevated)] hover:text-[var(--nexus-text)]"
            title="Toggle contextual panel"
            aria-label="Toggle contextual panel"
          >
            {settings.showRightPanel ? <PanelRightClose size={15} /> : <PanelRightOpen size={15} />}
          </button>

          <button
            type="button"
            onClick={() => setActiveNav('settings')}
            className="rounded p-1.5 text-[var(--nexus-muted)] hover:bg-[var(--nexus-elevated)] hover:text-[var(--nexus-text)]"
            title="Settings"
            aria-label="Open Settings"
          >
            <Settings size={15} />
          </button>

          {/* Standard Windows Window Controls */}
          <div className="ml-2 flex items-center border-l border-[var(--nexus-border)] pl-2">
            <button
              type="button"
              onClick={() => desktopApi.windowControl('minimize')}
              className="rounded p-1.5 text-[var(--nexus-muted)] hover:bg-[var(--nexus-elevated)] hover:text-[var(--nexus-text)]"
              aria-label="Minimize window"
            >
              <Minus size={14} />
            </button>
            <button
              type="button"
              onClick={() => toggleMaximize()}
              className="rounded p-1.5 text-[var(--nexus-muted)] hover:bg-[var(--nexus-elevated)] hover:text-[var(--nexus-text)]"
              aria-label="Maximize or restore window"
            >
              <Square size={12} />
            </button>
            <button
              type="button"
              onClick={() => desktopApi.windowControl('close')}
              className="rounded p-1.5 text-[var(--nexus-muted)] hover:bg-[#EF4444]/20 hover:text-[#EF4444]"
              aria-label="Close window"
            >
              <X size={14} />
            </button>
          </div>
        </div>
      </header>

      {/* Main Body: Left Rail + Content + Optional Right Panel */}
      <div className="flex min-h-0 flex-1">
        <nav
          aria-label="Primary navigation"
          className="flex w-52 shrink-0 flex-col gap-1 border-r border-[var(--nexus-border)] bg-[var(--nexus-panel)] p-2"
        >
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeNav === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveNav(item.id)}
                className={`flex items-center justify-between rounded-md px-2.5 py-2 text-left text-xs font-medium transition-colors ${
                  active
                    ? 'bg-[var(--nexus-elevated)] text-[var(--nexus-accent)] border-l-2 border-[var(--nexus-accent)]'
                    : 'text-[var(--nexus-muted)] hover:bg-[var(--nexus-elevated)]/60 hover:text-[var(--nexus-text)]'
                }`}
              >
                <span className="flex items-center gap-2.5">
                  <Icon size={15} />
                  <span>{item.label}</span>
                </span>
                {!item.available && (
                  <span className="rounded bg-[var(--nexus-bg)] px-1.5 py-0.5 text-[10px] text-[var(--nexus-muted)]">
                    {item.phaseLabel}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <main className="min-w-0 flex-1 overflow-y-auto bg-[var(--nexus-bg)] p-5">
          {children}
        </main>

        {settings.showRightPanel && (
          <aside
            aria-label="Contextual agent panel"
            className="flex w-72 shrink-0 flex-col gap-4 border-l border-[var(--nexus-border)] bg-[var(--nexus-panel)] p-3.5 overflow-y-auto"
          >
            <div>
              <h2 className="text-[11px] font-semibold uppercase tracking-wider text-[var(--nexus-muted)]">
                Agent Architecture
              </h2>
              <div className="mt-2 space-y-2">
                <div className="rounded-md border border-[var(--nexus-border)] bg-[var(--nexus-elevated)] p-2.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium text-[var(--nexus-supervisor)]">Supervisor</span>
                    <span className="text-[11px] text-[var(--nexus-muted)]">
                      {supProvider?.connectionStatus ?? 'checking'}
                    </span>
                  </div>
                  <div className="mt-1 text-sm font-semibold capitalize">{activeSup}</div>
                </div>
                <div className="rounded-md border border-[var(--nexus-border)] bg-[var(--nexus-elevated)] p-2.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium text-[var(--nexus-developer)]">Fixed Developer</span>
                    <span className="text-[11px] text-[var(--nexus-muted)]">
                      {devProvider?.connectionStatus ?? 'checking'}
                    </span>
                  </div>
                  <div className="mt-1 text-sm font-semibold">Google Antigravity</div>
                </div>
              </div>
            </div>

            <div>
              <h2 className="text-[11px] font-semibold uppercase tracking-wider text-[var(--nexus-muted)]">
                Live SSE Stream ({events.length})
              </h2>
              <div className="mt-2 space-y-1.5">
                {events.length === 0 ? (
                  <p className="text-xs text-[var(--nexus-muted)]">Waiting for backend events...</p>
                ) : (
                  events.slice(0, 8).map((ev) => (
                    <div
                      key={ev.eventId}
                      className="rounded border border-[var(--nexus-border)] bg-[var(--nexus-bg)] px-2 py-1.5 text-[11px]"
                    >
                      <div className="flex items-center justify-between font-mono text-[10px] text-[var(--nexus-accent)]">
                        <span>{ev.type}</span>
                        <span className="text-[var(--nexus-muted)]">
                          {ev.timestamp?.slice(11, 19)}
                        </span>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          </aside>
        )}
      </div>

      {/* Bottom Status Bar */}
      <footer className="flex h-7 shrink-0 items-center justify-between border-t border-[var(--nexus-border)] bg-[var(--nexus-panel)] px-3 text-[11px] text-[var(--nexus-muted)]">
        <div className="flex items-center gap-4">
          <span className="flex items-center gap-1">
            <CheckCircle2 size={12} className="text-[#36D2B2]" />
            Phase 3 Foundation
          </span>
          <span>
            Supervisor: <strong className="text-[var(--nexus-supervisor)] capitalize">{activeSup}</strong> (
            {supProvider?.connectionStatus ?? 'unknown'})
          </span>
          <span>
            Developer: <strong className="text-[var(--nexus-developer)]">Antigravity</strong> (
            {devProvider?.connectionStatus ?? 'unknown'})
          </span>
        </div>
        <div className="flex items-center gap-3">
          <span>Mode: SAFE_PREVIEW (Execution Disabled)</span>
          <span>
            Git: {gitStatus?.isGitRepo ? gitStatus.branch : 'N/A'}
          </span>
        </div>
      </footer>
    </div>
  );
}
