import { create } from 'zustand';
import { desktopApi } from '../services/desktop-api.js';

const PHASE6_EVENT_TYPES = new Set([
  'TASK_PROPOSED',
  'APPROVAL_REQUIRED',
  'APPROVAL_RESOLVED',
  'TASK_QUEUED',
  'DEVELOPER_STARTED',
  'PROVIDER_TEXT_DELTA',
  'TOOL_ACTIVITY_SUMMARY',
  'FILE_CHANGE_OBSERVED',
  'PROVIDER_WARNING',
  'DEVELOPER_COMPLETED',
  'VERIFICATION_STARTED',
  'VERIFICATION_COMPLETED',
  'SUPERVISOR_REVIEW_STARTED',
  'SUPERVISOR_REVIEW_COMPLETED',
  'CORRECTION_REQUESTED',
  'TASK_VERIFIED',
  'RUN_BLOCKED',
  'RUN_FAILED',
  'CANCELLATION_REQUESTED',
  'CANCELLATION_VERIFIED',
  'PROJECT_RUN_COMPLETED',
  'TASK_ASSIGNMENT',
  'IMPLEMENTATION_STARTED',
  'IMPLEMENTATION_RESULT',
  'VERIFICATION_REQUEST',
  'VERIFICATION_RESULT',
  'REVIEW_REQUEST',
  'REVIEW_RESULT',
  'CORRECTION_REQUEST',
  'TASK_COMPLETED',
  'NEXT_TASK_PROPOSAL',
  'PHASE_GATE',
  'RUN_CANCELED',
]);

export const useOrchestrationStore = create((set, get) => ({
  liveRuns: [],
  activeRun: null,
  activeTask: null,
  approvals: [],
  evidence: null,
  streamLog: [],
  loading: false,
  busyAction: null,
  error: null,

  async refreshAll(workspaceId) {
    if (!desktopApi.isAvailable()) return;
    set({ loading: true, error: null });
    try {
      const [runsRes, approvalsRes] = await Promise.all([
        desktopApi.getRuns(),
        desktopApi.listApprovals(workspaceId ? { workspaceId } : undefined),
      ]);
      const liveRuns = runsRes?.liveRuns ?? [];
      const currentRun = get().activeRun;
      const matchedRun = currentRun
        ? liveRuns.find((r) => r.runId === currentRun.runId) ?? liveRuns[0] ?? null
        : liveRuns[0] ?? null;

      let evidence = null;
      let activeTask = get().activeTask;
      if (matchedRun) {
        evidence = await desktopApi.getRunEvidence(matchedRun.runId).catch(() => null);
        const taskRes = await desktopApi.getTask(matchedRun.taskId).catch(() => null);
        if (taskRes?.task) activeTask = taskRes.task;
      }

      set({
        liveRuns,
        activeRun: matchedRun,
        activeTask,
        approvals: approvalsRes?.approvals ?? [],
        evidence,
        loading: false,
      });
    } catch (err) {
      set({ loading: false, error: err?.message ?? 'Failed to load orchestration state.' });
    }
  },

  async selectRun(runId) {
    if (!runId) return;
    try {
      const [runRes, evRes] = await Promise.all([
        desktopApi.getRun(runId),
        desktopApi.getRunEvidence(runId).catch(() => null),
      ]);
      const run = runRes?.run ?? null;
      let task = get().activeTask;
      if (run?.taskId) {
        const tRes = await desktopApi.getTask(run.taskId).catch(() => null);
        if (tRes?.task) task = tRes.task;
      }
      set({ activeRun: run, activeTask: task, evidence: evRes, error: null });
    } catch (err) {
      set({ error: err?.message ?? 'Failed to load run.' });
    }
  },

  async proposeTask(payload) {
    set({ busyAction: 'propose', error: null });
    try {
      const res = await desktopApi.proposeTask(payload);
      set((state) => ({
        activeTask: res.task,
        approvals: [res.approval, ...state.approvals],
        busyAction: null,
      }));
      return res;
    } catch (err) {
      set({ busyAction: null, error: err?.message ?? 'Failed to propose task.' });
      throw err;
    }
  },

  async resolveApproval(approvalId, decision) {
    set({ busyAction: `approval:${approvalId}`, error: null });
    try {
      const resolved = await desktopApi.resolveApproval(approvalId, decision);
      set((state) => ({
        approvals: state.approvals.map((a) => (a.approvalId === approvalId ? resolved : a)),
        busyAction: null,
      }));
      return resolved;
    } catch (err) {
      set({ busyAction: null, error: err?.message ?? 'Failed to resolve approval.' });
      throw err;
    }
  },

  async startApprovedTask(taskId, approvalId, supervisorId = 'chatgpt') {
    set({ busyAction: 'start', error: null });
    try {
      const run = await desktopApi.startAuthorizedTask(taskId, approvalId, supervisorId);
      set((state) => ({
        activeRun: run,
        liveRuns: [run, ...state.liveRuns.filter((r) => r.runId !== run.runId)],
        busyAction: null,
      }));
      await get().refreshAll();
      return run;
    } catch (err) {
      set({ busyAction: null, error: err?.message ?? 'Failed to start authorized task.' });
      throw err;
    }
  },

  async verifyRun(runId, approvalId) {
    set({ busyAction: 'verify', error: null });
    try {
      const run = await desktopApi.verifyRun(runId, approvalId);
      set({ activeRun: run, busyAction: null });
      await get().refreshAll();
      return run;
    } catch (err) {
      set({ busyAction: null, error: err?.message ?? 'Verification failed.' });
      await get().refreshAll();
      throw err;
    }
  },

  async startWorkflowTask(projectId, taskId, approvalId, supervisorId = 'chatgpt') {
    set({ busyAction: 'start', error: null });
    try {
      const run = await desktopApi.workflowDispatch(projectId, taskId, approvalId, supervisorId);
      set((state) => ({
        activeRun: run,
        liveRuns: [run, ...state.liveRuns.filter((r) => r.runId !== run.runId)],
        busyAction: null,
      }));
      await get().refreshAll(projectId);
      return run;
    } catch (err) {
      set({ busyAction: null, error: err?.message ?? 'Failed to dispatch workflow task.' });
      await get().refreshAll(projectId);
      throw err;
    }
  },

  async verifyAndReviewWorkflowRun(projectId, runId, verificationApprovalId) {
    set({ busyAction: 'verify', error: null });
    try {
      const res = await desktopApi.workflowVerifyAndReview(projectId, runId, verificationApprovalId);
      set({ activeRun: res.run, busyAction: null });
      await get().refreshAll(projectId);
      return res;
    } catch (err) {
      set({ busyAction: null, error: err?.message ?? 'Workflow verification/review failed.' });
      await get().refreshAll(projectId);
      throw err;
    }
  },

  async reviewRun(runId) {
    set({ busyAction: 'review', error: null });
    try {
      const res = await desktopApi.reviewRun(runId);
      set({ activeRun: res.run, busyAction: null });
      await get().refreshAll();
      return res;
    } catch (err) {
      set({ busyAction: null, error: err?.message ?? 'Supervisor review failed.' });
      await get().refreshAll();
      throw err;
    }
  },

  async cancelRun(runId) {
    set({ busyAction: 'cancel', error: null });
    try {
      const res = await desktopApi.cancelTaskRun(runId);
      set({ busyAction: null });
      await get().refreshAll();
      return res;
    } catch (err) {
      set({ busyAction: null, error: err?.message ?? 'Cancellation failed.' });
      throw err;
    }
  },

  handleSseEvent(evt) {
    if (!evt?.type || !PHASE6_EVENT_TYPES.has(evt.type)) return;
    set((state) => ({
      streamLog: [evt, ...state.streamLog].slice(0, 100),
    }));

    // Refresh authoritative run/approval state on lifecycle transitions
    if (evt.type !== 'PROVIDER_TEXT_DELTA') {
      void get().refreshAll();
    }
  },
}));
