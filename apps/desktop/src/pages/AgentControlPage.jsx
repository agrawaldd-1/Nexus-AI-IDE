import React, { useState } from 'react';
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  ClipboardCheck,
  FolderTree,
  Play,
  Terminal,
} from 'lucide-react';
import { useAppStore } from '../stores/app-store.js';
import { useWorkspaceStore } from '../stores/workspace-store.js';

export function AgentControlPage() {
  const { runs, providers, settings, triggerMockDemoRun } = useAppStore();
  const { activeWorkspace } = useWorkspaceStore();
  const [triggering, setTriggering] = useState(false);

  const handleRunMock = async () => {
    setTriggering(true);
    try {
      await triggerMockDemoRun();
    } finally {
      setTriggering(false);
    }
  };

  const chatgpt = providers.find((p) => p.id === 'chatgpt');
  const antigravity = providers.find((p) => p.id === 'antigravity');
  const gemini = providers.find((p) => p.id === 'gemini');
  const activeRun = runs[0];
  const activeTask = activeRun?.tasks?.[0];

  return (
    <div className="mx-auto max-w-6xl space-y-4">
      {/* Honest MOCK Banner */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#F59E0B]/40 bg-[#F59E0B]/10 px-4 py-3">
        <div className="flex items-center gap-2.5 text-xs">
          <AlertTriangle size={16} className="shrink-0 text-[#F59E0B]" />
          <div>
            <strong className="font-semibold text-[#FDE68A]">MOCK DEMONSTRATION MODE:</strong>{' '}
            <span className="text-slate-200">
              Live desktop developer execution is scheduled for Phase 6. Timeline entries below are simulated{' '}
              <code className="rounded bg-[#0B1016] px-1 py-0.5 font-mono text-[11px]">MOCK</code>{' '}
              events.
            </span>
          </div>
        </div>
        <button
          type="button"
          onClick={handleRunMock}
          disabled={triggering}
          className="flex shrink-0 items-center gap-1.5 rounded-lg bg-[var(--nexus-accent)] px-3.5 py-1.5 text-xs font-semibold text-[#081217] hover:opacity-90 disabled:opacity-50"
        >
          <Play size={13} />
          {triggering ? 'Emitting...' : 'Emit Mock Run Events'}
        </button>
      </div>

      {/* 3-Column Agent Collaboration Layout */}
      <div className="grid gap-4 lg:grid-cols-12">
        {/* Left: Project Roster & Agents */}
        <aside className="space-y-4 lg:col-span-3">
          <div className="rounded-xl border border-[var(--nexus-border)] bg-[var(--nexus-panel)] p-3.5 space-y-2.5">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[var(--nexus-muted)]">
              <FolderTree size={13} className="text-[var(--nexus-accent)]" />
              Project Roster
            </div>
            <div className="rounded-lg border border-[var(--nexus-accent)]/40 bg-[#0E1B20] px-3 py-2 text-xs font-medium text-[#F1F5F9]">
              {activeWorkspace ? activeWorkspace.name : 'Demo Project (MOCK)'}
            </div>
          </div>

          <div className="rounded-xl border border-[var(--nexus-border)] bg-[var(--nexus-panel)] p-3.5 space-y-2.5">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--nexus-muted)]">
              Agents
            </div>
            <div className="space-y-2 text-xs">
              <div className="flex items-center justify-between rounded-lg border border-[var(--nexus-border)] bg-[#0E151E] px-3 py-2">
                <div>
                  <div className="font-semibold text-[#F1F5F9]">ChatGPT</div>
                  <div className="text-[10px] text-violet-300">Supervisor</div>
                </div>
                <span className="text-[10px] text-emerald-300">
                  ● {chatgpt?.connectionStatus ?? 'connected'}
                </span>
              </div>
              <div className="flex items-center justify-between rounded-lg border border-[var(--nexus-border)] bg-[#0E151E] px-3 py-2">
                <div>
                  <div className="font-semibold text-[#F1F5F9]">Antigravity</div>
                  <div className="text-[10px] text-teal-300">Fixed Developer</div>
                </div>
                <span className="text-[10px] text-emerald-300">
                  ● {antigravity?.connectionStatus ?? 'connected'}
                </span>
              </div>
              <div className="flex items-center justify-between rounded-lg border border-[var(--nexus-border)] bg-[#0E151E]/60 px-3 py-2 opacity-70">
                <div>
                  <div className="font-semibold text-slate-300">Gemini</div>
                  <div className="text-[10px] text-slate-400">Optional Supervisor</div>
                </div>
                <span className="text-[10px] text-slate-400">
                  {gemini?.connectionStatus ?? 'unavailable'}
                </span>
              </div>
            </div>
          </div>
        </aside>

        {/* Center: Agent Collaboration Timeline */}
        <section className="rounded-xl border border-[var(--nexus-border)] bg-[var(--nexus-panel)] p-4 lg:col-span-6 space-y-4">
          <div className="flex items-center justify-between border-b border-[var(--nexus-border)] pb-3">
            <div>
              <h1 className="text-sm font-semibold text-[#F1F5F9]">Agent Collaboration (MOCK)</h1>
              <p className="text-[11px] text-[var(--nexus-muted)]">
                Simulated multi-agent task, review, correction, and verification timeline
              </p>
            </div>
            {activeRun && (
              <span className="rounded bg-[#F59E0B]/20 px-2 py-0.5 font-mono text-[10px] font-semibold text-[#F59E0B]">
                MOCK · {activeRun.runId}
              </span>
            )}
          </div>

          {runs.map((run) => (
            <div key={run.runId} className="space-y-4">
              {run.tasks.map((task) => (
                <ol
                  key={task.taskId}
                  className="relative space-y-3 border-l border-[var(--nexus-border)] pl-5"
                >
                  {task.timeline.map((item, idx) => (
                    <li key={`${item.step}-${idx}`} className="relative">
                      <span
                        className={`absolute -left-[25px] top-1.5 h-2.5 w-2.5 rounded-full border border-[#0B1016] ${
                          item.actor === 'supervisor'
                            ? 'bg-violet-400'
                            : item.actor === 'developer'
                              ? 'bg-[#20E3B2]'
                              : 'bg-emerald-400'
                        }`}
                      />
                      <div className="rounded-lg border border-[var(--nexus-border)] bg-[#0E151E] p-3 text-xs">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-[#F1F5F9]">
                            {idx + 1}. {item.step}
                          </span>
                          <span className="rounded bg-[#17212C] px-1.5 py-0.5 font-mono text-[10px] text-[var(--nexus-muted)]">
                            {item.actor}
                          </span>
                        </div>
                        <p className="mt-1 text-[11px] text-[var(--nexus-muted)]">{item.detail}</p>
                      </div>
                    </li>
                  ))}
                </ol>
              ))}
            </div>
          ))}
        </section>

        {/* Right: Current Task & Verification Evidence */}
        <aside className="rounded-xl border border-[var(--nexus-border)] bg-[var(--nexus-panel)] p-4 lg:col-span-3 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="flex items-center gap-1.5 text-xs font-semibold text-[#F1F5F9]">
              <ClipboardCheck size={14} className="text-[var(--nexus-accent)]" />
              Current Task (MOCK)
            </h2>
            <span className="text-[11px] font-mono text-[var(--nexus-accent)]">
              {settings.defaultSupervisor?.toUpperCase()}
            </span>
          </div>

          <div className="rounded-lg border border-[var(--nexus-border)] bg-[#0E151E] p-3 text-xs space-y-2">
            <div className="font-semibold text-[#F1F5F9]">
              {activeTask?.title || 'Bounded Demo Task'}
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#1F2B38]">
              <div className="h-full w-full bg-[var(--nexus-accent)]" />
            </div>
            <div className="flex items-center justify-between text-[11px] text-emerald-300">
              <span className="flex items-center gap-1">
                <CheckCircle2 size={12} />
                {activeTask?.status || 'VERIFIED (MOCK)'}
              </span>
              <span>{activeTask?.attempts ?? 2} attempts</span>
            </div>
          </div>

          <div className="rounded-lg border border-[var(--nexus-border)] bg-[#0E151E] p-3 text-[11px] space-y-1.5">
            <div className="flex items-center gap-1.5 font-semibold text-[#F1F5F9]">
              <Terminal size={13} className="text-[var(--nexus-accent)]" />
              Phase 6 Execution Gate
            </div>
            <p className="text-[var(--nexus-muted)]">
              Real Antigravity dispatch, live diffs, and Pause/Stop process-tree controls activate in Phase 6 after owner approval.
            </p>
          </div>
        </aside>
      </div>
    </div>
  );
}
