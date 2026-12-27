import React, { useEffect, useRef, useState } from 'react';
import { Terminal as XTerm } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { SearchAddon } from '@xterm/addon-search';
import '@xterm/xterm/css/xterm.css';
import {
  Activity,
  AlertCircle,
  FlaskConical,
  Plus,
  Search,
  Square,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import { desktopApi } from '../services/desktop-api.js';
import { useAppStore } from '../stores/app-store.js';
import { useOrchestrationStore } from '../stores/orchestration-store.js';

export function BottomPanel({ activeWorkspace }) {
  const [activeTab, setActiveTab] = useState('terminal');
  const [collapsed, setCollapsed] = useState(false);
  const [termCaps, setTermCaps] = useState({ available: true, shells: ['powershell', 'cmd'] });
  const [sessions, setSessions] = useState([]);
  const [activeTermId, setActiveTermId] = useState(null);
  const [shellChoice, setShellChoice] = useState('powershell');
  const [searchText, setSearchText] = useState('');
  const [processes, setProcesses] = useState([]);

  const { events } = useAppStore();
  const { activeRun } = useOrchestrationStore();

  const xtermHostRef = useRef(null);
  const xtermMapRef = useRef(new Map());
  const activeTermRef = useRef(null);
  activeTermRef.current = activeTermId;

  const refreshProcesses = async () => {
    if (!activeWorkspace?.id) return;
    try {
      const res = await desktopApi.listProcesses(activeWorkspace.id);
      setProcesses(res.processes ?? []);
    } catch {
      // Ignore
    }
  };

  useEffect(() => {
    if (!desktopApi.isAvailable()) return;
    desktopApi.getTerminalCapabilities().then(setTermCaps).catch(() => {});
    refreshProcesses();
  }, [activeWorkspace?.id]);

  // Listen for TERMINAL_OUTPUT, TERMINAL_EXITED, and PROCESS_UPDATED SSE events
  useEffect(() => {
    const latest = events[0];
    if (!latest) return;
    if (latest.type === 'TERMINAL_OUTPUT') {
      const entry = xtermMapRef.current.get(latest.payload?.termId);
      if (entry?.term) {
        entry.term.write(latest.payload.data || '');
      }
    } else if (latest.type === 'TERMINAL_EXITED') {
      setSessions((prev) =>
        prev.map((s) =>
          s.termId === latest.payload?.termId
            ? { ...s, status: 'EXITED', exitCode: latest.payload.exitCode }
            : s,
        ),
      );
      refreshProcesses();
    } else if (latest.type === 'PROCESS_UPDATED') {
      refreshProcesses();
    }
  }, [events]);

  // Attach/mount xterm instance for activeTermId
  useEffect(() => {
    if (collapsed || activeTab !== 'terminal' || !activeTermId || !xtermHostRef.current) return;
    const host = xtermHostRef.current;
    host.innerHTML = '';

    let entry = xtermMapRef.current.get(activeTermId);
    if (!entry) {
      const term = new XTerm({
        cursorBlink: true,
        fontSize: 12,
        theme: {
          background: '#0A0F16',
          foreground: '#E2E8F0',
          cursor: '#20E3B2',
        },
        scrollback: 3000,
      });
      const fit = new FitAddon();
      const search = new SearchAddon();
      term.loadAddon(fit);
      term.loadAddon(search);
      term.onData((data) => {
        desktopApi.terminalWrite(activeTermId, data).catch(() => {});
      });
      entry = { term, fit, search, opened: false };
      xtermMapRef.current.set(activeTermId, entry);
    }

    const container = document.createElement('div');
    container.style.width = '100%';
    container.style.height = '100%';
    host.appendChild(container);
    if (!entry.opened) {
      entry.term.open(container);
      entry.opened = true;
    } else {
      host.replaceChildren(entry.term.element || container);
    }
    try {
      entry.fit.fit();
      desktopApi.terminalResize(activeTermId, entry.term.cols, entry.term.rows).catch(() => {});
    } catch {
      // Ignore resize before layout settles
    }
  }, [activeTermId, activeTab, collapsed]);

  const handleCreateTerminal = async () => {
    if (!activeWorkspace) return;
    const sess = await desktopApi.terminalCreate({ shell: shellChoice });
    setSessions((prev) => [...prev, sess]);
    setActiveTermId(sess.termId);
    setActiveTab('terminal');
    setCollapsed(false);
    refreshProcesses();
  };

  const handleCloseTerminal = async (termId) => {
    await desktopApi.terminalClose(termId);
    const entry = xtermMapRef.current.get(termId);
    entry?.term?.dispose();
    xtermMapRef.current.delete(termId);
    setSessions((prev) => {
      const next = prev.filter((s) => s.termId !== termId);
      if (activeTermId === termId) {
        setActiveTermId(next[0]?.termId ?? null);
      }
      return next;
    });
    refreshProcesses();
  };

  const handleClearTerminal = () => {
    if (!activeTermId) return;
    xtermMapRef.current.get(activeTermId)?.term?.clear();
  };

  const handleSearchTerminal = () => {
    if (!activeTermId || !searchText) return;
    xtermMapRef.current.get(activeTermId)?.search?.findNext(searchText);
  };

  const verificationResults = activeRun?.verificationResults ?? [];
  const reviewFindings = activeRun?.reviewResult?.findings ?? [];

  return (
    <div
      data-testid="bottom-dev-panel"
      className="flex flex-col border-t border-[var(--nexus-border)] bg-[var(--nexus-panel)]"
      style={{ height: collapsed ? 34 : 230 }}
    >
      <div className="flex h-8 shrink-0 items-center justify-between border-b border-[var(--nexus-border)] px-3 text-[11px]">
        <div className="flex items-center gap-1">
          {[
            { id: 'terminal', label: 'Terminal', icon: Terminal },
            { id: 'output', label: 'Output', icon: Activity },
            { id: 'problems', label: `Problems (${reviewFindings.length})`, icon: AlertCircle },
            { id: 'tests', label: `Tests (${verificationResults.length})`, icon: FlaskConical },
            { id: 'processes', label: `Processes (${processes.filter((p) => p.status === 'RUNNING').length})`, icon: Activity },
          ].map((t) => (
            <button
              key={t.id}
              type="button"
              data-testid={`bottom-tab-${t.id}`}
              onClick={() => {
                setActiveTab(t.id);
                setCollapsed(false);
              }}
              className={`inline-flex items-center gap-1 rounded px-2 py-1 ${
                activeTab === t.id && !collapsed
                  ? 'bg-[var(--nexus-elevated)] font-semibold text-[var(--nexus-accent)]'
                  : 'text-[var(--nexus-muted)] hover:text-[#F1F5F9]'
              }`}
            >
              <t.icon size={12} />
              {t.label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2">
          {activeTab === 'terminal' && !collapsed && (
            <>
              <select
                data-testid="terminal-shell-select"
                value={shellChoice}
                onChange={(e) => setShellChoice(e.target.value)}
                className="rounded border border-[var(--nexus-border)] bg-[#0E151E] px-1.5 py-0.5 text-[10px]"
              >
                {(termCaps.shells || ['powershell', 'cmd']).map((sh) => (
                  <option key={sh} value={sh}>
                    {sh}
                  </option>
                ))}
              </select>
              <button
                type="button"
                data-testid="new-terminal-btn"
                disabled={!activeWorkspace || !termCaps.available}
                onClick={handleCreateTerminal}
                className="inline-flex items-center gap-1 rounded bg-[var(--nexus-accent)] px-2 py-0.5 text-[10px] font-semibold text-[#081217] disabled:opacity-50"
              >
                <Plus size={11} />
                New Terminal
              </button>
              <div className="flex items-center gap-1">
                <input
                  type="text"
                  value={searchText}
                  onChange={(e) => setSearchText(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && handleSearchTerminal()}
                  placeholder="Find..."
                  className="w-24 rounded border border-[var(--nexus-border)] bg-[#0E151E] px-1.5 py-0.5 text-[10px]"
                />
                <button type="button" onClick={handleSearchTerminal} className="p-0.5 text-[var(--nexus-muted)] hover:text-[#F1F5F9]">
                  <Search size={11} />
                </button>
              </div>
              <button type="button" onClick={handleClearTerminal} title="Clear terminal" className="p-0.5 text-[var(--nexus-muted)] hover:text-[#F1F5F9]">
                <Trash2 size={11} />
              </button>
            </>
          )}
          <button
            type="button"
            onClick={() => setCollapsed((c) => !c)}
            className="rounded border border-[var(--nexus-border)] px-1.5 py-0.5 text-[10px] text-[var(--nexus-muted)]"
          >
            {collapsed ? 'Expand' : 'Collapse'}
          </button>
        </div>
      </div>

      {!collapsed && (
        <div className="min-h-0 flex-1 overflow-hidden">
          {activeTab === 'terminal' && (
            <div className="flex h-full flex-col">
              <div className="flex items-center justify-between border-b border-[var(--nexus-border)] bg-[#0B1016] px-3 py-1 text-[10px] text-[var(--nexus-muted)]">
                <div className="flex items-center gap-1.5 overflow-x-auto">
                  {sessions.map((s) => (
                    <div
                      key={s.termId}
                      className={`inline-flex items-center gap-1.5 rounded px-2 py-0.5 cursor-pointer ${
                        activeTermId === s.termId
                          ? 'bg-[var(--nexus-elevated)] text-[#F1F5F9]'
                          : 'text-[var(--nexus-muted)] hover:text-[#F1F5F9]'
                      }`}
                      onClick={() => setActiveTermId(s.termId)}
                    >
                      <span>{s.name}</span>
                      {s.status === 'EXITED' && (
                        <span className="font-mono text-[9px] text-amber-300">(exit {s.exitCode})</span>
                      )}
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleCloseTerminal(s.termId);
                        }}
                        className="hover:text-red-400"
                      >
                        <X size={10} />
                      </button>
                    </div>
                  ))}
                  {sessions.length === 0 && (
                    <span>{termCaps.available ? 'Click "New Terminal" to open a manual user shell.' : termCaps.reason}</span>
                  )}
                </div>
                <span className="shrink-0 text-[10px] text-amber-300/80">
                  Manual User Shell (runs with your user permissions; isolated from AI agents)
                </span>
              </div>
              <div ref={xtermHostRef} data-testid="xterm-container" className="min-h-0 flex-1 bg-[#0A0F16] p-1" />
            </div>
          )}

          {activeTab === 'output' && (
            <div className="h-full overflow-y-auto p-2 font-mono text-[11px] space-y-1">
              {events.slice(0, 60).map((e) => (
                <div key={e.eventId} className="text-[var(--nexus-muted)]">
                  <span className="text-[#64748B]">[{e.timestamp}]</span>{' '}
                  <span className="text-[var(--nexus-accent)]">{e.type}</span>{' '}
                  <span>{JSON.stringify(e.payload || {}).slice(0, 180)}</span>
                </div>
              ))}
            </div>
          )}

          {activeTab === 'problems' && (
            <div className="h-full overflow-y-auto p-2 text-xs space-y-1.5">
              {reviewFindings.length === 0 ? (
                <p className="text-[var(--nexus-muted)]">No verified tool or review diagnostics.</p>
              ) : (
                reviewFindings.map((f, idx) => (
                  <div key={idx} className="rounded border border-[var(--nexus-border)] bg-[#0E151E] p-2">
                    <span className="font-semibold text-amber-300">[{f.severity}]</span>{' '}
                    <span className="font-mono text-[11px]">{f.path}</span>: {f.evidence}
                  </div>
                ))
              )}
            </div>
          )}

          {activeTab === 'tests' && (
            <div className="h-full overflow-y-auto p-2 text-xs space-y-1.5">
              {verificationResults.length === 0 ? (
                <p className="text-[var(--nexus-muted)]">No deterministic verification runs recorded for active task.</p>
              ) : (
                verificationResults.map((vr, idx) => (
                  <div key={idx} className="rounded border border-[var(--nexus-border)] bg-[#0E151E] p-2 font-mono text-[11px]">
                    <div className={vr.passed ? 'text-emerald-300' : 'text-red-300'}>
                      {vr.commandId} — exit {vr.exitCode} ({vr.passed ? 'PASSED' : 'FAILED'})
                    </div>
                    {vr.outputExcerpt && <pre className="mt-1 whitespace-pre-wrap text-[10px] text-[var(--nexus-muted)]">{vr.outputExcerpt.slice(0, 500)}</pre>}
                  </div>
                ))
              )}
            </div>
          )}

          {activeTab === 'processes' && (
            <div className="h-full overflow-y-auto p-2 text-xs space-y-1.5">
              {processes.length === 0 ? (
                <p className="text-[var(--nexus-muted)]">No tracked processes.</p>
              ) : (
                processes.map((p) => (
                  <div key={p.processRecordId} className="flex items-center justify-between rounded border border-[var(--nexus-border)] bg-[#0E151E] px-3 py-1.5">
                    <div>
                      <span className="font-mono font-semibold text-[#F1F5F9]">{p.commandId}</span>{' '}
                      <span className="text-[10px] text-[var(--nexus-muted)]">
                        PID {p.pid} · {p.executionType} · {p.status}
                        {p.exitCode != null ? ` (exit ${p.exitCode})` : ''}
                      </span>
                    </div>
                    {p.status === 'RUNNING' && (
                      <button
                        type="button"
                        data-testid={`stop-process-${p.processRecordId}`}
                        onClick={() => desktopApi.processStop(p.processRecordId).then(refreshProcesses)}
                        className="inline-flex items-center gap-1 rounded bg-red-600 px-2 py-0.5 text-[10px] font-semibold text-white hover:bg-red-500"
                      >
                        <Square size={10} />
                        Stop
                      </button>
                    )}
                  </div>
                ))
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
