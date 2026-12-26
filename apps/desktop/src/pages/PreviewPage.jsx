import React from 'react';

export function PreviewPage({ title, phase, description }) {
  return (
    <div className="mx-auto max-w-4xl">
      <section className="rounded-lg border border-[var(--nexus-border)] bg-[var(--nexus-panel)] p-5 space-y-2">
        <div className="flex items-center gap-2">
          <h1 className="text-sm font-semibold">{title}</h1>
          <span className="rounded bg-[var(--nexus-elevated)] px-2 py-0.5 text-[11px] text-[var(--nexus-muted)]">
            Scheduled for {phase}
          </span>
        </div>
        <p className="text-xs text-[var(--nexus-muted)]">{description}</p>
      </section>
    </div>
  );
}
