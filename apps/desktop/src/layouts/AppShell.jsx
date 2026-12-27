import React from 'react';
import {
  Activity,
  CheckCircle2,
  ClipboardCheck,
  Code2,
  Folder,
  GitBranch,
  Globe,
  Home,
  LayoutList,
  MessageSquare,
  Minus,
  PanelRightClose,
  PanelRightOpen,
  Settings,
  Square,
  Workflow,
  X,
} from 'lucide-react';
import { desktopApi } from '../services/desktop-api.js';
import { useAppStore } from '../stores/app-store.js';
import { useWorkspaceStore } from '../stores/workspace-store.js';

const TOP_TABS = [
  { id: 'home', label: 'Home', icon: Home },
  { id: 'workspace', label: 'Workspace', icon: Code2 },
  { id: 'discussion', label: 'Discussion', icon: MessageSquare },
  { id: 'agent-control', label: 'Agent Control', icon: Workflow },
  { id: 'project-plan', label: 'Project Plan', icon: LayoutList },
  { id: 'preview', label: 'Preview', icon: Globe },
  { id: 'approvals', label: 'Approvals', icon: ClipboardCheck },
  { id: 'settings', label: 'Settings', icon: Settings },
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
  const fullBleed = activeNav === 'workspace' || activeNav === 'discussion';

  return (
    <div
      className={`flex h-screen w-screen flex-col overflow-hidden bg-[var(--nexus-bg)] text-[var(--nexus-text)] ${
        settings.theme === 'light' ? 'theme-light' : ''
      }`}
    >
      {/* Unified Top Application Bar */}
      <header className="app-drag flex h-12 shrink-0 items-center justify-between border-b border-[var(--nexus-border)] bg-[var(--nexus-panel)] px-3 select-none">
        {/* Left: Brand + Workspace Context */}
        <div className="app-no-drag flex items-center gap-2.5 min-w-0">
          <button
            type="button"
            onClick={() => setActiveNav('home')}
            className="flex items-center gap-2 rounded px-1 py-0.5 hover:bg-[var(--nexus-elevated)]"
            title="Nexus AI IDE Home"
          >
            <svg
              width="22"
              height="22"
              viewBox="0 0 24 24"
              fill="none"
              aria-label="Nexus AI IDE logo"
              className="shrink-0"
            >
              <path
                d="M12 2.5L20 7V17L12 21.5L4 17V7L12 2.5Z"
                stroke="#20E3B2"
                strokeWidth="1.8"
                fill="rgba(32,227,178,0.1)"
              />
              <path
                d="M8.5 15.5V8.5L15.5 15.5V8.5"
                stroke="#20E3B2"
                strokeWidth="1.9"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
            <span className="text-[13px] font-semibold tracking-tight text-[#F1F5F9]">
              Nexus AI IDE
            </span>
          </button>

          <span className="h-4 w-px bg-[var(--nexus-border)]" />

          <button
            type="button"
            onClick={() => setActiveNav(activeWorkspace ? 'workspace' : 'home')}
            className="flex items-center gap-1.5 rounded-md border border-[var(--nexus-border)] bg-[#0E151E] px-2.5 py-1 text-[11px] text-[var(--nexus-muted)] hover:border-[#2C3B4E] hover:text-[var(--nexus-text)]"
            title={activeWorkspace?.path || 'No workspace open'}
          >
            <Folder size={13} className="text-[var(--nexus-accent)]" />
            <span className="max-w-[160px] truncate font-medium text-[var(--nexus-text)]">
              {activeWorkspace ? activeWorkspace.name : 'No workspace'}
            </span>
          </button>
        </div>

        {/* Center: Primary Navigation Tabs */}
        <nav aria-label="Primary navigation" className="app-no-drag flex h-full items-center gap-1">
          {TOP_TABS.map((tab) => {
            const Icon = tab.icon;
            const active = activeNav === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveNav(tab.id)}
                className={`relative flex h-full items-center gap-1.5 px-3 text-xs font-medium transition-colors ${
                  active
                    ? 'text-[#F1F5F9] bg-[var(--nexus-accent-soft)]/50'
                    : 'text-[var(--nexus-muted)] hover:text-[var(--nexus-text)] hover:bg-[var(--nexus-elevated)]/40'
                }`}
              >
                <Icon
                  size={14}
                  className={active ? 'text-[var(--nexus-accent)]' : 'text-[var(--nexus-muted)]'}
                />
                <span>{tab.label}</span>
                {active && (
                  <span className="absolute inset-x-0 bottom-0 h-[2px] bg-[var(--nexus-accent)]" />
                )}
              </button>
            );
          })}
        </nav>

        {/* Right: Backend Status, Right Drawer Toggle & Window Controls */}
        <div className="app-no-drag flex items-center gap-2">
          <span
            className="hidden sm:flex items-center gap-1.5 rounded-md border border-[var(--nexus-border)] bg-[#0E151E] px-2.5 py-1 text-[11px] text-[var(--nexus-muted)]"
            title="Authenticated Loopback Backend"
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
            className="rounded-md p-1.5 text-[var(--nexus-muted)] hover:bg-[var(--nexus-elevated)] hover:text-[var(--nexus-text)]"
            title="Toggle Agent & SSE Drawer"
            aria-label="Toggle contextual panel"
          >
            {settings.showRightPanel ? <PanelRightClose size={15} /> : <PanelRightOpen size={15} />}
          </button>

          <button
            type="button"
            onClick={() => setActiveNav('settings')}
            className="rounded-md p-1.5 text-[var(--nexus-muted)] hover:bg-[var(--nexus-elevated)] hover:text-[var(--nexus-text)]"
            title="Settings"
            aria-label="Open Settings"
          >
            <Settings size={15} />
          </button>

          {/* Standard Windows Window Controls */}
          <div className="ml-1 flex items-center border-l border-[var(--nexus-border)] pl-2">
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

      {/* Main Content + Optional Right Agent/SSE Drawer */}
      <div className="flex min-h-0 flex-1">
        <main
          className={`min-w-0 flex-1 bg-[var(--nexus-bg)] ${
            fullBleed ? 'overflow-hidden p-2.5' : 'overflow-y-auto p-6'
          }`}
        >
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
                <div className="rounded-lg border border-[var(--nexus-border)] bg-[var(--nexus-elevated)] p-2.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium text-[var(--nexus-supervisor)]">Supervisor</span>
                    <span className="text-[11px] text-[var(--nexus-muted)]">
                      {supProvider?.connectionStatus ?? 'checking'}
                    </span>
                  </div>
                  <div className="mt-1 text-sm font-semibold capitalize">{activeSup}</div>
                </div>
                <div className="rounded-lg border border-[var(--nexus-border)] bg-[var(--nexus-elevated)] p-2.5">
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
              <h2 className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[var(--nexus-muted)]">
                <Activity size={12} className="text-[var(--nexus-accent)]" />
                Live SSE Stream ({events.length})
              </h2>
              <div className="mt-2 space-y-1.5">
                {events.length === 0 ? (
                  <p className="text-xs text-[var(--nexus-muted)]">Waiting for backend events...</p>
                ) : (
                  events.slice(0, 12).map((ev) => (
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
          <span className="flex items-center gap-1.5 text-[#E2E8F0]">
            <CheckCircle2 size={12} className="text-[var(--nexus-accent)]" />
            Local-first · Phase 5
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
        <div className="flex items-center gap-4">
          <span>Mode: Read-Only Discussion (Execution Phase 6)</span>
          <span className="flex items-center gap-1">
            <GitBranch size={11} />
            {gitStatus?.isGitRepo ? gitStatus.branch : 'No Git'}
          </span>
        </div>
      </footer>
    </div>
  );
}
