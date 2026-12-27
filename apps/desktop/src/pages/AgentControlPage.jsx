import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  ClipboardCheck,
  FileCode2,
  FolderTree,
  Play,
  RefreshCw,
  ShieldAlert,
  Square,
  Terminal,
  XCircle,
} from 'lucide-react';
import { useAppStore } from '../stores/app-store.js';
import { useOrchestrationStore } from '../stores/orchestration-store.js';
import { useWorkspaceStore } from '../stores/workspace-store.js';
import { desktopApi } from '../services/desktop-api.js';

function statusTone(status) {
  if (status === 'TASK_VERIFIED' || status === 'PASS' || status === 'completed') {
    return 'bg-emerald-500/15 text-emerald-300';
  }
  if (status === 'CANCELED' || status === 'BLOCKED' || status === 'FAILED') {
    return 'bg-red-500/15 text-red-300';
  }
  if (
    status === 'AWAITING_VERIFICATION_APPROVAL' ||
    status === 'CORRECTION_REQUIRED' ||
    status === 'CHANGES_REQUIRED'
  ) {
    return 'bg-amber-500/15 text-amber-300';
  }
  return 'bg-[#20E3B2]/15 text-[#20E3B2]';
}

export function AgentControlPage() {
  const { runs: mockRuns, providers, settings, triggerMockDemoRun } = useAppStore();
  const { activeWorkspace } = useWorkspaceStore();
  const {
    liveRuns,
    activeRun,
    activeTask,
    approvals,
    evidence,
    streamLog,
    busyAction,
    error,
    refreshAll,
    selectRun,
    resolveApproval,
    startApprovedTask,
    startWorkflowTask,
    verifyRun,
    verifyAndReviewWorkflowRun,
    reviewRun,
    cancelRun,
  } = useOrchestrationStore();

  const [modeTab, setModeTab] = useState('live');
  const [triggeringMock, setTriggeringMock] = useState(false);
  const [workflowState, setWorkflowState] = useState(null);
  const [workflowBusy, setWorkflowBusy] = useState(false);
  const [workflowError, setWorkflowError] = useState('');
  const [adapters, setAdapters] = useState([]);
  const [geminiStatus, setGeminiStatus] = useState(null);

  const loadWorkflowState = async () => {
    if (!activeWorkspace?.id) return;
    try {
      const [wf, adp, gem] = await Promise.all([
        desktopApi.getWorkflowState(activeWorkspace.id),
        desktopApi.getVerificationAdapters(),
        desktopApi.getGeminiStatus(),
      ]);
      setWorkflowState(wf);
      setAdapters(adp?.adapters ?? []);
      setGeminiStatus(gem ?? null);
    } catch {
      // Ignore when no plan exists yet.
    }
  };

  useEffect(() => {
    refreshAll(activeWorkspace?.id);
    loadWorkflowState();
  }, [activeWorkspace?.id]);

  const chatgpt = providers.find((p) => p.id === 'chatgpt');
  const antigravity = providers.find((p) => p.id === 'antigravity');
  const pendingApprovals = approvals.filter((a) => a.status === 'Pending');
  const pendingDispatch = pendingApprovals.find((a) => a.action === 'developer_task_dispatch');
  const pendingVerify = pendingApprovals.find(
    (a) => a.action === 'verification_command_execution' && a.runId === activeRun?.runId,
  );

  const isRunning =
    activeRun &&
    (activeRun.status === 'IMPLEMENTING' ||
      activeRun.status === 'VERIFYING' ||
      activeRun.status === 'REVIEWING');

  const isPlannedTask = (taskId) =>
    Boolean(workflowState?.hasActivePlan && workflowState?.tasks?.some((t) => t.task_id === taskId));

  const awaitingPhaseGate = workflowState?.phases?.find(
    (ph) => ph.status === 'AWAITING_PHASE_APPROVAL',
  );

  const handleApproveAndStart = async (approval) => {
    await resolveApproval(approval.approvalId, 'approve');
    if (isPlannedTask(approval.taskId) && activeWorkspace?.id) {
      await startWorkflowTask(
        activeWorkspace.id,
        approval.taskId,
        approval.approvalId,
        settings.defaultSupervisor || 'chatgpt',
      );
      await loadWorkflowState();
    } else {
      await startApprovedTask(
        approval.taskId,
        approval.approvalId,
        settings.defaultSupervisor || 'chatgpt',
      );
    }
  };

  const handleApproveAndVerify = async (approval) => {
    await resolveApproval(approval.approvalId, 'approve');
    if (isPlannedTask(activeRun?.taskId) && activeWorkspace?.id) {
      await verifyAndReviewWorkflowRun(
        activeWorkspace.id,
        activeRun.runId,
        approval.approvalId,
      );
      await loadWorkflowState();
    } else {
      await verifyRun(activeRun.runId, approval.approvalId);
    }
  };

  const handleApprovePhaseGate = async () => {
    if (!activeWorkspace?.id || !awaitingPhaseGate) return;
    setWorkflowBusy(true);
    setWorkflowError('');
    try {
      await desktopApi.approvePhaseGate(activeWorkspace.id, awaitingPhaseGate.phase_id);
      await Promise.all([refreshAll(activeWorkspace.id), loadWorkflowState()]);
    } catch (err) {
      setWorkflowError(err?.message || 'Failed to approve phase gate.');
    } finally {
      setWorkflowBusy(false);
    }
  };

  const handleWorkflowStart = async () => {
    if (!activeWorkspace?.id) return;
    setWorkflowBusy(true);
    setWorkflowError('');
    try {
      await desktopApi.workflowStart(activeWorkspace.id, settings.defaultSupervisor || 'chatgpt');
      await Promise.all([refreshAll(activeWorkspace.id), loadWorkflowState()]);
    } catch (err) {
      setWorkflowError(err?.message || 'Failed to start eligible workflow.');
    } finally {
      setWorkflowBusy(false);
    }
  };

  const handleWorkflowModeChange = async (nextMode) => {
    if (!activeWorkspace?.id) return;
    setWorkflowBusy(true);
    setWorkflowError('');
    try {
      const wf = await desktopApi.setWorkflowMode(activeWorkspace.id, nextMode);
      setWorkflowState(wf);
    } catch (err) {
      setWorkflowError(err?.message || 'Failed to change workflow mode.');
    } finally {
      setWorkflowBusy(false);
    }
  };

  const handleStopSafeBoundary = async () => {
    if (!activeWorkspace?.id) return;
    setWorkflowBusy(true);
    try {
      const wf = await desktopApi.stopWorkflowSafeBoundary(activeWorkspace.id);
      setWorkflowState(wf);
    } finally {
      setWorkflowBusy(false);
    }
  };

  const handleAcknowledgeRecovery = async () => {
    if (!activeWorkspace?.id) return;
    setWorkflowBusy(true);
    try {
      await desktopApi.acknowledgeWorkflowRecovery(activeWorkspace.id);
      await loadWorkflowState();
    } finally {
      setWorkflowBusy(false);
    }
  };

  const handleRunMock = async () => {
    setTriggeringMock(true);
    try {
      await triggerMockDemoRun();
    } finally {
      setTriggeringMock(false);
    }
  };

  return (
    <div className="mx-auto max-w-6xl space-y-4">
      {/* Mode Switcher: Live Desktop Execution vs Mock Demo */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--nexus-border)] bg-[var(--nexus-panel)] px-4 py-3">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setModeTab('live')}
            className={`rounded-lg px-3 py-1.5 text-xs font-semibold ${
              modeTab === 'live'
                ? 'bg-[var(--nexus-accent)] text-[#081217]'
                : 'bg-[#0E151E] text-[var(--nexus-muted)] hover:text-[#F1F5F9]'
            }`}
          >
            Live Execution &amp; Review
          </button>
          <button
            type="button"
            onClick={() => setModeTab('mock')}
            className={`rounded-lg px-3 py-1.5 text-xs font-semibold ${
              modeTab === 'mock'
                ? 'bg-amber-400 text-[#081217]'
                : 'bg-[#0E151E] text-[var(--nexus-muted)] hover:text-[#F1F5F9]'
            }`}
          >
            MOCK Demonstration
          </button>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => refreshAll(activeWorkspace?.id)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--nexus-border)] bg-[#0E151E] px-2.5 py-1.5 text-xs text-[#F1F5F9] hover:border-[var(--nexus-accent)]"
          >
            <RefreshCw size={13} />
            Refresh
          </button>
          {isRunning && (
            <button
              type="button"
              data-testid="cancel-active-run-btn"
              disabled={busyAction === 'cancel'}
              onClick={() => cancelRun(activeRun.runId)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-500 disabled:opacity-50"
            >
              <Square size={12} />
              {busyAction === 'cancel' ? 'Canceling...' : 'Stop Run'}
            </button>
          )}
        </div>
      </div>

      {(error || workflowError) && (
        <div className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-300">
          {workflowError || error}
        </div>
      )}

      {modeTab === 'live' && activeWorkspace && workflowState && (
        <div
          data-testid="autonomous-workflow-bar"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--nexus-border)] bg-[var(--nexus-panel)] px-4 py-3 text-xs"
        >
          <div className="flex flex-wrap items-center gap-3">
            <div>
              <span className="text-[var(--nexus-muted)]">Mode: </span>
              <select
                data-testid="workflow-mode-select"
                value={workflowState.mode}
                disabled={workflowBusy}
                onChange={(e) => handleWorkflowModeChange(e.target.value)}
                className="rounded border border-[var(--nexus-border)] bg-[#0E151E] px-2 py-1 text-xs text-[#F1F5F9]"
              >
                <option value="DISCUSSION">DISCUSSION (Read-Only)</option>
                <option value="MANUAL">MANUAL</option>
                <option value="SEMI_AUTONOMOUS">SEMI_AUTONOMOUS</option>
                <option value="AUTONOMOUS">AUTONOMOUS (Opt-in)</option>
                <option value="PAUSED">PAUSED</option>
                <option value="STOPPED">STOPPED</option>
                <option value="RECOVERY_REQUIRED">RECOVERY_REQUIRED</option>
              </select>
            </div>
            <div className="text-[11px] text-[var(--nexus-muted)]">
              Plan Progress:{' '}
              <strong className="text-[#F1F5F9]">
                {workflowState.verifiedCount}/{workflowState.totalTasks} verified
              </strong>{' '}
              · Queue: {workflowState.queue?.counts?.queued ?? 0} queued,{' '}
              {workflowState.queue?.counts?.running ?? 0} running,{' '}
              {workflowState.queue?.counts?.completed ?? 0} completed
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {awaitingPhaseGate && (
              <button
                type="button"
                data-testid="approve-phase-gate-btn"
                disabled={workflowBusy}
                onClick={handleApprovePhaseGate}
                className="rounded-lg bg-emerald-500 px-3 py-1.5 text-xs font-semibold text-[#081217] hover:bg-emerald-400"
              >
                Approve Phase Gate ({awaitingPhaseGate.title})
              </button>
            )}
            {workflowState.recoveryPending && (
              <button
                type="button"
                data-testid="ack-recovery-btn"
                disabled={workflowBusy}
                onClick={handleAcknowledgeRecovery}
                className="rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-semibold text-[#081217] hover:bg-amber-400"
              >
                Acknowledge Recovery
              </button>
            )}
            <button
              type="button"
              data-testid="start-eligible-workflow-btn"
              disabled={workflowBusy || !workflowState.hasActivePlan || workflowState.recoveryPending}
              onClick={handleWorkflowStart}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--nexus-accent)] px-3 py-1.5 text-xs font-semibold text-[#081217] hover:opacity-90 disabled:opacity-50"
            >
              <Play size={12} />
              Start Eligible Workflow
            </button>
            <button
              type="button"
              data-testid="approve-policy-btn"
              disabled={workflowBusy || !workflowState.hasActivePlan}
              onClick={async () => {
                setWorkflowBusy(true);
                setWorkflowError('');
                try {
                  await desktopApi.approveExecutionPolicy({
                    projectId: activeWorkspace.id,
                    planRevision: workflowState.plan?.current_revision ?? 1,
                    phaseTransitionPolicy: 'auto_low_risk',
                  });
                  await loadWorkflowState();
                } catch (err) {
                  setWorkflowError(err?.message || 'Policy approval failed.');
                } finally {
                  setWorkflowBusy(false);
                }
              }}
              className="rounded-lg border border-[var(--nexus-accent)]/50 bg-[#0E1B20] px-2.5 py-1.5 text-xs text-[var(--nexus-accent)] hover:bg-[var(--nexus-accent)]/10 disabled:opacity-50"
            >
              {workflowState.policy ? `Policy v${workflowState.policy.revision} Approved` : 'Approve Policy'}
            </button>
            <button
              type="button"
              data-testid="stop-safe-boundary-btn"
              disabled={workflowBusy}
              onClick={handleStopSafeBoundary}
              className="rounded-lg border border-[var(--nexus-border)] bg-[#0E151E] px-2.5 py-1.5 text-xs text-[#F1F5F9] hover:border-amber-400"
            >
              Stop Safe Boundary
            </button>
          </div>
          {(adapters.length > 0 || geminiStatus) && (
            <div
              data-testid="phase9-review-adapters-bar"
              className="flex w-full flex-wrap items-center justify-between gap-2 border-t border-[var(--nexus-border)] pt-2 text-[11px] text-[var(--nexus-muted)]"
            >
              <div className="flex flex-wrap items-center gap-2">
                <span>Verification Adapters:</span>
                {adapters.map((a) => (
                  <span
                    key={a.id}
                    className={`rounded px-1.5 py-0.5 font-mono text-[10px] ${
                      a.available
                        ? 'bg-emerald-500/15 text-emerald-300'
                        : 'bg-slate-700/40 text-slate-400'
                    }`}
                  >
                    {a.id}: {a.available ? `ready (${a.version})` : 'unavailable'}
                  </span>
                ))}
              </div>
              {geminiStatus && (
                <div className="flex items-center gap-1.5">
                  <span>Gemini Supervisor:</span>
                  <span
                    data-testid="gemini-status-badge"
                    className={`rounded px-1.5 py-0.5 font-mono text-[10px] ${
                      geminiStatus.available
                        ? 'bg-emerald-500/15 text-emerald-300'
                        : 'bg-amber-500/15 text-amber-300'
                    }`}
                  >
                    {geminiStatus.connectionStatus}
                  </span>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {modeTab === 'mock' ? (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#F59E0B]/40 bg-[#F59E0B]/10 px-4 py-3">
            <div className="flex items-center gap-2.5 text-xs">
              <AlertTriangle size={16} className="shrink-0 text-[#F59E0B]" />
              <div>
                <strong className="font-semibold text-[#FDE68A]">MOCK DEMONSTRATION MODE:</strong>{' '}
                Simulated timeline events below are labeled{' '}
                <code className="rounded bg-[#0B1016] px-1 py-0.5 font-mono text-[11px]">MOCK</code>.
              </div>
            </div>
            <button
              type="button"
              onClick={handleRunMock}
              disabled={triggeringMock}
              className="flex shrink-0 items-center gap-1.5 rounded-lg bg-[var(--nexus-accent)] px-3.5 py-1.5 text-xs font-semibold text-[#081217] hover:opacity-90 disabled:opacity-50"
            >
              <Play size={13} />
              {triggeringMock ? 'Emitting...' : 'Emit Mock Run Events'}
            </button>
          </div>
          {mockRuns.map((run) => (
            <div
              key={run.runId}
              className="rounded-xl border border-[var(--nexus-border)] bg-[var(--nexus-panel)] p-4 space-y-3"
            >
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-[#F1F5F9]">Agent Collaboration (MOCK)</span>
                <span className="rounded bg-[#F59E0B]/20 px-2 py-0.5 font-mono text-[10px] font-semibold text-[#F59E0B]">
                  MOCK · {run.runId}
                </span>
              </div>
              {run.tasks.map((t) => (
                <ol key={t.taskId} className="space-y-2 border-l border-[var(--nexus-border)] pl-4">
                  {t.timeline.map((item, idx) => (
                    <li key={`${item.step}-${idx}`} className="rounded-lg bg-[#0E151E] p-2.5 text-xs">
                      <div className="font-semibold text-[#F1F5F9]">
                        {idx + 1}. {item.step}
                      </div>
                      <div className="text-[11px] text-[var(--nexus-muted)]">
                        {item.actor} — {item.summary || item.detail}
                      </div>
                    </li>
                  ))}
                </ol>
              ))}
            </div>
          ))}
        </div>
      ) : (
        <div className="grid gap-4 lg:grid-cols-12">
          {/* Left: Workspace, Agents & Run History */}
          <aside className="space-y-4 lg:col-span-3">
            <div className="rounded-xl border border-[var(--nexus-border)] bg-[var(--nexus-panel)] p-3.5 space-y-2">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[var(--nexus-muted)]">
                <FolderTree size={13} className="text-[var(--nexus-accent)]" />
                Workspace &amp; Agents
              </div>
              <div className="rounded-lg border border-[var(--nexus-accent)]/40 bg-[#0E1B20] px-3 py-2 text-xs font-medium text-[#F1F5F9]">
                {activeWorkspace ? activeWorkspace.name : 'No workspace open'}
              </div>
              <div className="space-y-1.5 text-xs">
                <div className="flex justify-between rounded bg-[#0E151E] px-2.5 py-1.5">
                  <span className="text-violet-300">Supervisor: ChatGPT</span>
                  <span className="text-[10px] text-emerald-300">
                    {chatgpt?.connectionStatus ?? 'unknown'}
                  </span>
                </div>
                <div className="flex justify-between rounded bg-[#0E151E] px-2.5 py-1.5">
                  <span className="text-teal-300">Developer: Antigravity</span>
                  <span className="text-[10px] text-emerald-300">
                    {antigravity?.connectionStatus ?? 'unknown'}
                  </span>
                </div>
              </div>
            </div>

            <div className="rounded-xl border border-[var(--nexus-border)] bg-[var(--nexus-panel)] p-3.5 space-y-2">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--nexus-muted)]">
                Runs ({liveRuns.length})
              </div>
              {liveRuns.length === 0 ? (
                <p className="text-[11px] text-[var(--nexus-muted)]">
                  No live runs yet. Propose a task from Discussion.
                </p>
              ) : (
                <div className="space-y-1.5 max-h-64 overflow-y-auto">
                  {liveRuns.map((r) => (
                    <button
                      key={r.runId}
                      type="button"
                      onClick={() => selectRun(r.runId)}
                      className={`w-full rounded-lg border p-2 text-left text-xs ${
                        activeRun?.runId === r.runId
                          ? 'border-[var(--nexus-accent)] bg-[#0E1E24]'
                          : 'border-[var(--nexus-border)] bg-[#0E151E]'
                      }`}
                    >
                      <div className="flex items-center justify-between">
                        <span className="font-mono text-[11px]">{r.runId}</span>
                        <span className={`rounded px-1.5 py-0.5 text-[10px] ${statusTone(r.status)}`}>
                          {r.status}
                        </span>
                      </div>
                      <div className="mt-0.5 text-[10px] text-[var(--nexus-muted)]">
                        Attempt {r.attempt}
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </aside>

          {/* Center: Pending Approvals + Live Collaboration & Evidence */}
          <section className="space-y-4 lg:col-span-6">
            {/* Pending Dispatch or Verification Approvals */}
            {pendingDispatch && (
              <div
                data-testid="pending-dispatch-approval"
                className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-4 space-y-2.5"
              >
                <div className="flex items-center justify-between">
                  <span className="flex items-center gap-1.5 text-xs font-semibold text-amber-200">
                    <ShieldAlert size={15} />
                    Approval Required: Developer Task Dispatch
                  </span>
                  <span className="font-mono text-[10px] text-amber-300">
                    {pendingDispatch.taskId}
                  </span>
                </div>
                <p className="text-xs text-slate-200">{pendingDispatch.reason}</p>
                <div className="font-mono text-[11px] text-[var(--nexus-muted)]">
                  Allowed Scope: {pendingDispatch.affectedPaths?.join(', ')}
                </div>
                <div className="flex items-center gap-2 pt-1">
                  <button
                    type="button"
                    data-testid="approve-start-task-btn"
                    disabled={Boolean(busyAction)}
                    onClick={() => handleApproveAndStart(pendingDispatch)}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--nexus-accent)] px-3 py-1.5 text-xs font-semibold text-[#081217] hover:opacity-90 disabled:opacity-50"
                  >
                    <Play size={13} />
                    Approve &amp; Start Antigravity
                  </button>
                  <button
                    type="button"
                    disabled={Boolean(busyAction)}
                    onClick={() => resolveApproval(pendingDispatch.approvalId, 'deny')}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-red-500/40 px-3 py-1.5 text-xs text-red-300 hover:bg-red-500/10"
                  >
                    <XCircle size={13} />
                    Deny
                  </button>
                </div>
              </div>
            )}

            {pendingVerify && activeRun && (
              <div
                data-testid="pending-verify-approval"
                className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-4 space-y-2.5"
              >
                <div className="flex items-center gap-1.5 text-xs font-semibold text-amber-200">
                  <Terminal size={15} />
                  Approval Required: Isolated Verification ({pendingVerify.commandOrOperation})
                </div>
                <p className="text-xs text-slate-200">{pendingVerify.reason}</p>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    data-testid="approve-verify-run-btn"
                    disabled={Boolean(busyAction)}
                    onClick={() => handleApproveAndVerify(pendingVerify)}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--nexus-accent)] px-3 py-1.5 text-xs font-semibold text-[#081217] hover:opacity-90 disabled:opacity-50"
                  >
                    <CheckCircle2 size={13} />
                    Approve &amp; Run Isolated Tests
                  </button>
                  <button
                    type="button"
                    disabled={Boolean(busyAction)}
                    onClick={() => resolveApproval(pendingVerify.approvalId, 'deny')}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-red-500/40 px-3 py-1.5 text-xs text-red-300"
                  >
                    Deny
                  </button>
                </div>
              </div>
            )}

            {/* Active Run Detail */}
            <div className="rounded-xl border border-[var(--nexus-border)] bg-[var(--nexus-panel)] p-4 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--nexus-border)] pb-3">
                <div>
                  <h1 className="text-sm font-semibold text-[#F1F5F9]">
                    {activeTask?.title || 'Live Agent Control'}
                  </h1>
                  <p className="text-[11px] text-[var(--nexus-muted)]">
                    {activeTask?.objective || 'Select or propose a task from Discussion to begin.'}
                  </p>
                </div>
                {activeRun && (
                  <span
                    data-testid="active-run-status"
                    className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${statusTone(
                      activeRun.status,
                    )}`}
                  >
                    {activeRun.status}
                  </span>
                )}
              </div>

              {activeRun?.status === 'AWAITING_REVIEW' && (
                <button
                  type="button"
                  data-testid="run-supervisor-review-btn"
                  disabled={busyAction === 'review'}
                  onClick={() => reviewRun(activeRun.runId)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-violet-500 px-3.5 py-2 text-xs font-semibold text-white hover:bg-violet-400 disabled:opacity-50"
                >
                  <Bot size={14} />
                  {busyAction === 'review' ? 'Reviewing Evidence...' : 'Run Supervisor Review (ChatGPT)'}
                </button>
              )}

              {/* Independently Collected Evidence */}
              {evidence?.evidence && (
                <div className="rounded-lg border border-[var(--nexus-border)] bg-[#0E151E] p-3 space-y-2 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="flex items-center gap-1.5 font-semibold text-[#F1F5F9]">
                      <FileCode2 size={14} className="text-[var(--nexus-accent)]" />
                      Independently Collected Changed Files ({evidence.evidence.actualChangedFiles?.length ?? 0})
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {(evidence.evidence.actualChangedFiles ?? []).map((f) => (
                      <span
                        key={f}
                        className="rounded bg-[#17212C] px-2 py-0.5 font-mono text-[11px] text-[var(--nexus-accent)]"
                      >
                        {f}
                      </span>
                    ))}
                  </div>
                  {evidence.evidence.gitDiff && (
                    <pre className="max-h-40 overflow-auto rounded bg-[#080C11] p-2.5 font-mono text-[11px] text-slate-300">
                      {evidence.evidence.gitDiff}
                    </pre>
                  )}
                </div>
              )}

              {/* Verification Results */}
              {(activeRun?.verificationResults ?? []).length > 0 && (
                <div className="rounded-lg border border-[var(--nexus-border)] bg-[#0E151E] p-3 space-y-2 text-xs">
                  <div className="font-semibold text-[#F1F5F9]">Independent Verification Results</div>
                  {activeRun.verificationResults.map((v) => (
                    <div key={v.verificationId} className="space-y-1.5">
                      <div className="flex items-center justify-between">
                        <span className="font-mono text-[11px]">{v.commandDisplay}</span>
                        <span
                          className={`rounded px-2 py-0.5 font-mono text-[10px] ${
                            v.passed
                              ? 'bg-emerald-500/15 text-emerald-300'
                              : 'bg-red-500/15 text-red-300'
                          }`}
                        >
                          exit {v.exitCode} ({v.passed ? 'PASSED' : 'FAILED'})
                        </span>
                      </div>
                      {(v.stdoutExcerpt || v.stderrExcerpt) && (
                        <pre className="max-h-32 overflow-auto rounded bg-[#080C11] p-2 font-mono text-[10px] text-slate-300">
                          {v.stdoutExcerpt || v.stderrExcerpt}
                        </pre>
                      )}
                    </div>
                  ))}
                </div>
              )}

              {/* Supervisor Review Assessment */}
              {activeRun?.reviewResult && (
                <div
                  data-testid="supervisor-review-card"
                  className="rounded-lg border border-violet-500/30 bg-[#151424] p-3 space-y-2 text-xs"
                >
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-violet-200">Supervisor Review Assessment</span>
                    <span className={`rounded px-2 py-0.5 text-[10px] font-semibold ${statusTone(activeRun.reviewResult.verdict)}`}>
                      {activeRun.reviewResult.verdict}
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-300">{activeRun.reviewResult.nextAction}</p>
                  {(activeRun.reviewResult.findings ?? []).map((f, i) => (
                    <div key={i} className="rounded bg-[#0E151E] p-2 text-[11px]">
                      <div className="font-mono text-amber-300">
                        [{f.severity}] {f.path} — {f.criterion}
                      </div>
                      <div className="text-slate-300">{f.evidence}</div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </section>

          {/* Right: Live Event Stream */}
          <aside className="rounded-xl border border-[var(--nexus-border)] bg-[var(--nexus-panel)] p-4 lg:col-span-3 space-y-3">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-[#F1F5F9]">
              <ClipboardCheck size={14} className="text-[var(--nexus-accent)]" />
              Live Event Stream
            </div>
            <div className="max-h-[460px] space-y-1.5 overflow-y-auto">
              {(activeRun?.events?.length ? [...activeRun.events].reverse() : streamLog).length === 0 ? (
                <p className="text-[11px] text-[var(--nexus-muted)]">
                  Waiting for task or agent events...
                </p>
              ) : (
                (activeRun?.events?.length ? [...activeRun.events].reverse() : streamLog)
                  .slice(0, 30)
                  .map((ev) => (
                    <div
                      key={ev.eventId}
                      className="rounded border border-[var(--nexus-border)] bg-[#0E151E] p-2 text-[11px]"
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
          </aside>
        </div>
      )}
    </div>
  );
}
