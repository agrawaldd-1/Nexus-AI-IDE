import React, { useEffect, useState } from 'react';
import {
  BookOpen,
  CheckCircle2,
  Clock,
  Download,
  GitFork,
  Layers,
  Lock,
  Search,
  Sparkles,
} from 'lucide-react';
import { desktopApi } from '../services/desktop-api.js';
import { useAppStore } from '../stores/app-store.js';
import { useWorkspaceStore } from '../stores/workspace-store.js';

export function ProjectPlanPage() {
  const { settings } = useAppStore();
  const { activeWorkspace } = useWorkspaceStore();

  const [viewTab, setViewTab] = useState('plan'); // 'plan' | 'memory'
  const [planData, setPlanData] = useState(null);
  const [memoryEntries, setMemoryEntries] = useState([]);
  const [memorySearch, setMemorySearch] = useState('');
  const [goalPrompt, setGoalPrompt] = useState('');
  const [busy, setBusy] = useState(null);
  const [statusMsg, setStatusMsg] = useState(null);
  const [errorMsg, setErrorMsg] = useState(null);

  const loadPlanAndMemory = async () => {
    if (!activeWorkspace) {
      setPlanData(null);
      setMemoryEntries([]);
      return;
    }
    try {
      const [pRes, mRes] = await Promise.all([
        desktopApi.getProjectPlan(activeWorkspace.id),
        desktopApi.getProjectMemory(
          activeWorkspace.id,
          memorySearch.trim() ? { search: memorySearch.trim() } : undefined,
        ),
      ]);
      setPlanData(pRes);
      setMemoryEntries(mRes?.entries ?? []);
      setErrorMsg(null);
    } catch (err) {
      setErrorMsg(err?.message ?? 'Failed to load project plan & memory.');
    }
  };

  useEffect(() => {
    loadPlanAndMemory();
  }, [activeWorkspace?.id, memorySearch]);

  const handleGeneratePlan = async (e) => {
    e.preventDefault();
    if (!activeWorkspace || !goalPrompt.trim()) return;
    setBusy('generate');
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const res = await desktopApi.proposeProjectPlan(activeWorkspace.id, {
        projectName: activeWorkspace.name,
        workspacePath: activeWorkspace.path,
        goalPrompt: goalPrompt.trim(),
        supervisorId: settings.defaultSupervisor || 'chatgpt',
      });
      setStatusMsg(`Draft plan revision v${res.revision} generated. Review and approve to activate.`);
      setGoalPrompt('');
      await loadPlanAndMemory();
    } catch (err) {
      setErrorMsg(err?.message ?? 'Failed to generate plan proposal.');
    } finally {
      setBusy(null);
    }
  };

  const handleApproveDraft = async (planId, revision) => {
    setBusy('approve');
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      await desktopApi.approvePlanRevision(planId, revision);
      setStatusMsg(`Plan revision v${revision} approved and persisted to SQLite.`);
      await loadPlanAndMemory();
    } catch (err) {
      setErrorMsg(err?.message ?? 'Plan approval failed.');
    } finally {
      setBusy(null);
    }
  };

  const handleExportMemory = async () => {
    setBusy('export');
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const res = await desktopApi.exportProjectMemory();
      setStatusMsg(`Exported ${res.files?.length ?? 0} files into .nexus/`);
    } catch (err) {
      setErrorMsg(err?.message ?? 'Memory export failed.');
    } finally {
      setBusy(null);
    }
  };

  const latestRev = planData?.revisions?.[0] ?? null;
  const tasks = planData?.tasks ?? [];
  const verifiedCount = tasks.filter((t) => t.status === 'TASK_VERIFIED').length;

  return (
    <div className="mx-auto max-w-6xl space-y-4">
      {/* Header Controls */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--nexus-border)] bg-[var(--nexus-panel)] px-4 py-3">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setViewTab('plan')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold ${
              viewTab === 'plan'
                ? 'bg-[var(--nexus-accent)] text-[#081217]'
                : 'bg-[#0E151E] text-[var(--nexus-muted)] hover:text-[#F1F5F9]'
            }`}
          >
            <Layers size={13} />
            Project Plan &amp; DAG
          </button>
          <button
            type="button"
            onClick={() => setViewTab('memory')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold ${
              viewTab === 'memory'
                ? 'bg-[var(--nexus-accent)] text-[#081217]'
                : 'bg-[#0E151E] text-[var(--nexus-muted)] hover:text-[#F1F5F9]'
            }`}
          >
            <BookOpen size={13} />
            Project Memory ({memoryEntries.length})
          </button>
        </div>

        <button
          type="button"
          data-testid="export-nexus-memory-btn"
          disabled={!activeWorkspace || busy === 'export'}
          onClick={handleExportMemory}
          className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--nexus-border)] bg-[#0E151E] px-3 py-1.5 text-xs font-semibold text-[#F1F5F9] hover:border-[var(--nexus-accent)] disabled:opacity-40"
        >
          <Download size={13} />
          {busy === 'export' ? 'Exporting...' : 'Export .nexus/ Memory'}
        </button>
      </div>

      {statusMsg && (
        <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-300">
          {statusMsg}
        </div>
      )}
      {errorMsg && (
        <div className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-300">
          {errorMsg}
        </div>
      )}

      {!activeWorkspace ? (
        <div className="rounded-xl border border-[var(--nexus-border)] bg-[var(--nexus-panel)] p-8 text-center text-xs text-[var(--nexus-muted)]">
          Open a local project workspace first to generate plans, inspect task dependencies, and view SQLite project memory.
        </div>
      ) : viewTab === 'memory' ? (
        <section className="rounded-xl border border-[var(--nexus-border)] bg-[var(--nexus-panel)] p-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h1 className="text-sm font-semibold text-[#F1F5F9]">
                Shared Project Memory — {activeWorkspace.name}
              </h1>
              <p className="text-[11px] text-[var(--nexus-muted)]">
                Authoritative SQLite project memory distinguishing owner-approved facts from suggestions.
              </p>
            </div>
            <div className="flex items-center gap-1.5 rounded-lg border border-[var(--nexus-border)] bg-[#0E151E] px-2.5 py-1">
              <Search size={13} className="text-[var(--nexus-muted)]" />
              <input
                type="text"
                value={memorySearch}
                onChange={(e) => setMemorySearch(e.target.value)}
                placeholder="Search memory..."
                className="bg-transparent text-xs text-[#F1F5F9] outline-none"
              />
            </div>
          </div>

          {memoryEntries.length === 0 ? (
            <p className="text-xs text-[var(--nexus-muted)]">
              No project memory entries yet. Approve a plan revision to record requirements and architecture.
            </p>
          ) : (
            <div className="space-y-3">
              {memoryEntries.map((m) => (
                <div
                  key={m.memory_id}
                  data-testid="memory-entry-card"
                  className="rounded-lg border border-[var(--nexus-border)] bg-[#0E151E] p-3.5 space-y-1.5 text-xs"
                >
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-[#F1F5F9]">{m.title}</span>
                    <div className="flex items-center gap-2">
                      <span className="rounded bg-[#17212C] px-2 py-0.5 font-mono text-[10px] uppercase text-[var(--nexus-accent)]">
                        {m.category}
                      </span>
                      <span className="text-[10px] text-emerald-300">
                        {m.approvedFact ? 'Approved Fact' : 'Suggestion'} · Rev {m.plan_revision}
                      </span>
                    </div>
                  </div>
                  <pre className="whitespace-pre-wrap font-sans text-[11px] leading-relaxed text-slate-300">
                    {m.content}
                  </pre>
                </div>
              ))}
            </div>
          )}
        </section>
      ) : (
        <div className="grid gap-4 lg:grid-cols-12">
          {/* Left: Generate Plan with Supervisor */}
          <aside className="space-y-4 lg:col-span-4">
            <form
              onSubmit={handleGeneratePlan}
              className="rounded-xl border border-[var(--nexus-border)] bg-[var(--nexus-panel)] p-4 space-y-3"
            >
              <div className="flex items-center gap-1.5 text-xs font-semibold text-[#F1F5F9]">
                <Sparkles size={14} className="text-[var(--nexus-accent)]" />
                Generate Structured Project Plan
              </div>
              <p className="text-[11px] text-[var(--nexus-muted)]">
                Ask your selected Supervisor ({settings.defaultSupervisor?.toUpperCase()}) to generate phases, tasks, dependencies, and acceptance criteria.
              </p>
              <textarea
                rows={4}
                required
                data-testid="plan-goal-input"
                value={goalPrompt}
                onChange={(e) => setGoalPrompt(e.target.value)}
                placeholder="Describe the project or feature (e.g., Build a two-phase calculator module with validation and unit tests)..."
                className="w-full rounded-lg border border-[var(--nexus-border)] bg-[#0E151E] p-2.5 text-xs text-[#F1F5F9] outline-none focus:border-[var(--nexus-accent)]"
              />
              <button
                type="submit"
                data-testid="generate-plan-btn"
                disabled={busy === 'generate' || !goalPrompt.trim()}
                className="w-full rounded-lg bg-[var(--nexus-accent)] px-3 py-2 text-xs font-semibold text-[#081217] hover:opacity-90 disabled:opacity-40"
              >
                {busy === 'generate' ? 'Generating Plan...' : 'Generate Plan Proposal'}
              </button>
            </form>

            {planData?.plan && (
              <div className="rounded-xl border border-[var(--nexus-border)] bg-[var(--nexus-panel)] p-4 space-y-2 text-xs">
                <div className="font-semibold text-[#F1F5F9]">Plan Summary</div>
                <div className="flex justify-between text-[11px]">
                  <span className="text-[var(--nexus-muted)]">Active Revision</span>
                  <span className="font-mono">v{planData.plan.current_revision}</span>
                </div>
                <div className="flex justify-between text-[11px]">
                  <span className="text-[var(--nexus-muted)]">Status</span>
                  <span className="text-[var(--nexus-accent)]">{planData.plan.status}</span>
                </div>
                <div className="flex justify-between text-[11px]">
                  <span className="text-[var(--nexus-muted)]">Verified Tasks</span>
                  <span className="font-mono">
                    {verifiedCount} / {tasks.length}
                  </span>
                </div>
              </div>
            )}
          </aside>

          {/* Right: Draft Approval + Materialized Phases & DAG Tasks */}
          <section className="space-y-4 lg:col-span-8">
            {latestRev && latestRev.status === 'DRAFT' && (
              <div
                data-testid="draft-plan-banner"
                className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-4 space-y-3"
              >
                <div className="flex items-center justify-between">
                  <div>
                    <div className="text-xs font-semibold text-amber-200">
                      Draft Plan Proposal (v{latestRev.revision}) — Owner Approval Required
                    </div>
                    <div className="text-[11px] text-slate-300">{latestRev.spec?.objective}</div>
                  </div>
                  <button
                    type="button"
                    data-testid="approve-plan-btn"
                    disabled={busy === 'approve'}
                    onClick={() => handleApproveDraft(planData.plan.plan_id, latestRev.revision)}
                    className="rounded-lg bg-[var(--nexus-accent)] px-3.5 py-1.5 text-xs font-semibold text-[#081217] hover:opacity-90"
                  >
                    {busy === 'approve' ? 'Activating...' : 'Approve Plan Revision'}
                  </button>
                </div>
                <div className="space-y-1.5">
                  {(latestRev.spec?.tasks ?? []).map((t) => (
                    <div
                      key={t.taskId}
                      className="flex items-center justify-between rounded bg-[#0E151E] px-3 py-1.5 text-[11px]"
                    >
                      <span>
                        <strong className="font-mono text-[var(--nexus-accent)]">{t.taskId}</strong>{' '}
                        · {t.title}
                      </span>
                      <span className="font-mono text-[var(--nexus-muted)]">
                        deps: {(t.dependencies || []).join(', ') || 'none'}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="rounded-xl border border-[var(--nexus-border)] bg-[var(--nexus-panel)] p-4 space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold text-[#F1F5F9]">
                  {planData?.plan ? planData.plan.title : 'Active Project Plan'}
                </h2>
                <span className="inline-flex items-center gap-1 text-[11px] text-[var(--nexus-muted)]">
                  <Lock size={12} />
                  Approved revisions immutable
                </span>
              </div>

              {tasks.length === 0 ? (
                <p className="text-xs text-[var(--nexus-muted)]">
                  No approved tasks yet. Generate and approve a plan proposal on the left.
                </p>
              ) : (
                <div className="space-y-2">
                  {tasks.map((t) => (
                    <div
                      key={t.task_id}
                      data-testid={`plan-task-${t.task_id}`}
                      className="rounded-lg border border-[var(--nexus-border)] bg-[#0E151E] p-3 text-xs space-y-1.5"
                    >
                      <div className="flex items-center justify-between">
                        <div>
                          <span className="font-mono font-semibold text-[var(--nexus-accent)]">
                            {t.task_id}
                          </span>
                          <span className="ml-2 font-semibold text-[#F1F5F9]">{t.title}</span>
                        </div>
                        <span
                          className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                            t.status === 'TASK_VERIFIED'
                              ? 'bg-emerald-500/15 text-emerald-300'
                              : 'bg-[#17212C] text-slate-300'
                          }`}
                        >
                          {t.status === 'TASK_VERIFIED' ? (
                            <CheckCircle2 size={11} />
                          ) : (
                            <Clock size={11} />
                          )}
                          {t.status}
                        </span>
                      </div>
                      <p className="text-[11px] text-[var(--nexus-muted)]">{t.objective}</p>
                      <div className="flex flex-wrap items-center gap-3 text-[10px] text-slate-400">
                        <span className="inline-flex items-center gap-1 font-mono">
                          <GitFork size={11} />
                          Dependencies: {t.dependencies?.length ? t.dependencies.join(', ') : 'None'}
                        </span>
                        <span className="font-mono">Phase: {t.phase_id}</span>
                        <span className="font-mono">Task Rev: {t.task_revision}</span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
