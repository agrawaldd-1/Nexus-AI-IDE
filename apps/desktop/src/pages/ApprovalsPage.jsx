import React, { useEffect } from 'react';
import { CheckCircle2, ClipboardCheck, ShieldAlert, XCircle } from 'lucide-react';
import { useOrchestrationStore } from '../stores/orchestration-store.js';
import { useWorkspaceStore } from '../stores/workspace-store.js';

export function ApprovalsPage() {
  const { activeWorkspace } = useWorkspaceStore();
  const { approvals, refreshAll, resolveApproval, busyAction, error } = useOrchestrationStore();

  useEffect(() => {
    refreshAll(activeWorkspace?.id);
  }, [activeWorkspace?.id]);

  return (
    <div className="mx-auto max-w-5xl space-y-5">
      <section className="rounded-xl border border-[var(--nexus-border)] bg-[var(--nexus-panel)] p-4">
        <div className="flex items-center gap-2">
          <ClipboardCheck size={16} className="text-[var(--nexus-accent)]" />
          <h1 className="text-sm font-semibold text-[#F1F5F9]">Privileged Approvals Center</h1>
        </div>
        <p className="mt-1 text-xs text-[var(--nexus-muted)]">
          Approvals are single-use, time-bounded, and bound to the exact task revision and workspace.
          Sensitive actions require explicit resolution through this privileged IPC flow.
        </p>
      </section>

      {error && (
        <div className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-300">
          {error}
        </div>
      )}

      {approvals.length === 0 ? (
        <div className="rounded-xl border border-[var(--nexus-border)] bg-[var(--nexus-panel)] p-6 text-center text-xs text-[var(--nexus-muted)]">
          No approval requests yet. Propose a task from Discussion to create an explicit approval request.
        </div>
      ) : (
        <div className="space-y-3">
          {approvals.map((app) => {
            const isPending = app.status === 'Pending';
            return (
              <div
                key={app.approvalId}
                data-testid={`approval-card-${app.action}`}
                className="rounded-xl border border-[var(--nexus-border)] bg-[var(--nexus-panel)] p-4 space-y-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <ShieldAlert size={15} className="text-amber-300" />
                    <span className="font-mono text-xs font-semibold text-[#F1F5F9]">
                      {app.action}
                    </span>
                    <span className="rounded bg-[#0E151E] px-2 py-0.5 text-[10px] uppercase text-amber-300">
                      Risk: {app.risk}
                    </span>
                  </div>
                  <span
                    className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                      app.status === 'Pending'
                        ? 'bg-amber-500/15 text-amber-300'
                        : app.status === 'Approved' || app.status === 'Consumed'
                          ? 'bg-emerald-500/15 text-emerald-300'
                          : 'bg-slate-700/60 text-slate-300'
                    }`}
                  >
                    {app.status}
                  </span>
                </div>

                <div className="grid gap-2 text-xs sm:grid-cols-2">
                  <div className="rounded-lg bg-[#0E151E] p-2.5 space-y-1">
                    <div className="text-[10px] uppercase text-[var(--nexus-muted)]">Operation</div>
                    <div className="font-mono text-[11px] text-[#F1F5F9]">
                      {app.commandOrOperation}
                    </div>
                    <div className="text-[11px] text-[var(--nexus-muted)]">{app.reason}</div>
                  </div>
                  <div className="rounded-lg bg-[#0E151E] p-2.5 space-y-1">
                    <div className="text-[10px] uppercase text-[var(--nexus-muted)]">
                      Binding &amp; Scope
                    </div>
                    <div className="font-mono text-[11px]">
                      Task: {app.taskId} (rev {app.planRevision})
                    </div>
                    <div className="font-mono text-[11px] text-[var(--nexus-muted)]">
                      Paths: {app.affectedPaths?.join(', ') || '.'}
                    </div>
                  </div>
                </div>

                {isPending && (
                  <div className="flex items-center gap-2 pt-1">
                    <button
                      type="button"
                      disabled={busyAction === `approval:${app.approvalId}`}
                      onClick={() => resolveApproval(app.approvalId, 'approve')}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--nexus-accent)] px-3 py-1.5 text-xs font-semibold text-[#081217] hover:opacity-90 disabled:opacity-50"
                    >
                      <CheckCircle2 size={13} />
                      Approve
                    </button>
                    <button
                      type="button"
                      disabled={busyAction === `approval:${app.approvalId}`}
                      onClick={() => resolveApproval(app.approvalId, 'deny')}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-red-500/40 px-3 py-1.5 text-xs font-semibold text-red-300 hover:bg-red-500/10 disabled:opacity-50"
                    >
                      <XCircle size={13} />
                      Deny
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
