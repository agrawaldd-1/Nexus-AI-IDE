import React from 'react';
import { ShieldAlert } from 'lucide-react';

export function ApprovalsPage() {
  return (
    <div className="mx-auto max-w-4xl">
      <section className="rounded-lg border border-[var(--nexus-border)] bg-[var(--nexus-panel)] p-5 space-y-3">
        <div className="flex items-center gap-2.5">
          <ShieldAlert size={18} className="text-[var(--nexus-accent)]" />
          <h1 className="text-sm font-semibold">Approvals Center (Read-Only Shell)</h1>
        </div>
        <p className="text-xs text-[var(--nexus-muted)]">
          No restricted actions are pending. When autonomous developer execution is enabled in later
          phases, every external write, command execution, dependency install, and scope change
          requiring owner consent will appear here with exact path/command details and explicit
          one-time or scoped approval controls.
        </p>
      </section>
    </div>
  );
}
