import React, { useState } from 'react';
import { Play, AlertTriangle, CheckCircle2 } from 'lucide-react';
import { useAppStore } from '../stores/app-store.js';

export function AgentControlPage() {
  const { runs, triggerMockDemoRun } = useAppStore();
  const [triggering, setTriggering] = useState(false);

  const handleRunMock = async () => {
    setTriggering(true);
    try {
      await triggerMockDemoRun();
    } finally {
      setTriggering(false);
    }
  };

  return (
    <div className="mx-auto max-w-5xl space-y-5">
      <div className="flex items-center justify-between rounded-lg border border-[#F59E0B]/40 bg-[#F59E0B]/10 p-3.5">
        <div className="flex items-center gap-2.5 text-xs">
          <AlertTriangle size={16} className="shrink-0 text-[#F59E0B]" />
          <div>
            <strong className="font-semibold">MOCK DEMONSTRATION MODE:</strong> Live desktop
            execution is disabled in Phase 3. Simulated timeline events below are labeled{' '}
            <code className="font-mono">MOCK</code>.
          </div>
        </div>
        <button
          type="button"
          onClick={handleRunMock}
          disabled={triggering}
          className="flex shrink-0 items-center gap-1.5 rounded bg-[var(--nexus-accent)] px-3 py-1.5 text-xs font-semibold text-[#10151E] hover:opacity-90 disabled:opacity-50"
        >
          <Play size={13} />
          {triggering ? 'Emitting...' : 'Emit Mock Run Events'}
        </button>
      </div>

      {runs.map((run) => (
        <section
          key={run.runId}
          className="rounded-lg border border-[var(--nexus-border)] bg-[var(--nexus-panel)] p-4 space-y-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--nexus-border)] pb-3">
            <div>
              <span className="rounded bg-[#F59E0B]/20 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[#F59E0B]">
                MOCK
              </span>
              <span className="ml-2 font-mono text-xs font-semibold">{run.runId}</span>
            </div>
            <div className="text-xs text-[var(--nexus-muted)]">
              Supervisor: <strong className="capitalize">{run.supervisor}</strong> | Developer:{' '}
              <strong className="capitalize">{run.developer}</strong>
            </div>
          </div>

          {run.tasks.map((task) => (
            <div key={task.taskId} className="space-y-2.5">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold">{task.title}</span>
                <span className="flex items-center gap-1 text-[#10B981]">
                  <CheckCircle2 size={13} />
                  {task.status} ({task.attempts} attempts)
                </span>
              </div>
              <ol className="space-y-2 border-l border-[var(--nexus-border)] pl-4">
                {task.timeline.map((item, idx) => (
                  <li key={`${item.step}-${idx}`} className="text-xs">
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-[11px] text-[var(--nexus-accent)]">
                        {item.step}
                      </span>
                      <span className="text-[11px] text-[var(--nexus-muted)]">({item.actor})</span>
                    </div>
                    <div className="text-[var(--nexus-text)]">{item.summary}</div>
                  </li>
                ))}
              </ol>
            </div>
          ))}
        </section>
      ))}
    </div>
  );
}
