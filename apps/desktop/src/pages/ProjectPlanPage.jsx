import React from 'react';

const PHASES = [
  { id: 'Phase 0', title: 'Discovery & Specification', status: 'Completed' },
  { id: 'Phase 1', title: 'Subscription Integration POC', status: 'Completed' },
  { id: 'Phase 2', title: 'Autonomous Dual-Agent Orchestration POC', status: 'Completed' },
  { id: 'Phase 3', title: 'Desktop & Express Backend Foundation', status: 'In Progress' },
  { id: 'Phase 4', title: 'Workspace & Monaco Code Editor', status: 'Scheduled' },
  { id: 'Phase 5', title: 'Multi-Provider Connections & Discussion', status: 'Scheduled' },
];

export function ProjectPlanPage() {
  return (
    <div className="mx-auto max-w-5xl space-y-5">
      <section className="rounded-lg border border-[var(--nexus-border)] bg-[var(--nexus-panel)] p-4">
        <h1 className="text-sm font-semibold">Project Plan Foundation</h1>
        <p className="mt-1 text-xs text-[var(--nexus-muted)]">
          Read-only phase overview. Persisted plan editing and desktop autonomous dispatch are scheduled for Phases 7–8.
        </p>

        <div className="mt-4 divide-y divide-[var(--nexus-border)] rounded border border-[var(--nexus-border)]">
          {PHASES.map((p) => (
            <div key={p.id} className="flex items-center justify-between px-3.5 py-2.5 text-xs">
              <div>
                <span className="font-mono font-semibold text-[var(--nexus-accent)]">{p.id}</span>
                <span className="ml-3">{p.title}</span>
              </div>
              <span className="rounded bg-[var(--nexus-elevated)] px-2 py-0.5 text-[11px] text-[var(--nexus-muted)]">
                {p.status}
              </span>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
