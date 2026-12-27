import { ProviderManager } from '../../providers/manager.js';
import { ConversationStore } from '../../core/chat/conversation-store.js';
import { ChatService } from '../../core/chat/chat-service.js';
import { ApprovalService } from '../../core/permissions/approval-service.js';
import { DesktopTaskService } from '../../core/orchestrator/desktop-task-service.js';
import { TaskQueue } from '../../core/orchestrator/task-queue.js';
import { AgentProtocolBus } from '../../core/orchestrator/agent-protocol.js';
import { AutonomousWorkflowEngine } from '../../core/orchestrator/autonomous-workflow-engine.js';
import { VerificationAdapterRegistry } from '../../core/verification/adapter-registry.js';
import { ReviewEngine } from '../../core/orchestrator/review-engine.js';
import { SupervisorSwitchService } from '../../core/orchestrator/supervisor-switch-service.js';
import { ProcessManager } from '../../core/processes/process-manager.js';
import { TerminalService } from '../../core/terminal/terminal-service.js';
import { GitControlService } from '../../core/workspace/git-control-service.js';
import { CheckpointService } from '../../core/checkpoints/checkpoint-service.js';
import { ExecutionPolicyService } from '../../core/permissions/execution-policy-service.js';
import { AssetStudioService } from '../../core/assets/asset-studio-service.js';
import { NexusDatabase } from '../../core/persistence/database.js';
import { runMigrations } from '../../core/persistence/migrations.js';
import { migrateLegacyJsonToSqlite } from '../../core/persistence/legacy-migrator.js';
import { SqliteConversationStore } from '../../core/persistence/sqlite-conversation-store.js';
import { PlanService } from '../../core/planning/plan-service.js';
import { ProjectMemoryService } from '../../core/memory/project-memory-service.js';
import { MemoryExportService } from '../../core/memory/memory-export-service.js';
import { SettingsPatchSchema } from '../schemas/api-schemas.js';

/**
 * Create the core backend service container for Phase 3-5.
 * @param {object} [opts]
 * @param {import('./event-hub.js').SseEventHub} opts.eventHub
 * @param {object} [opts.providerDeps]
 * @param {object} [opts.stateStore]
 * @param {object} [opts.workspaceService]
 * @param {object} [opts.conversationStore]
 */
export function createBackendServices(opts) {
  const { eventHub, providerDeps = {}, stateStore, workspaceService } = opts;
  const db = opts.db ?? new NexusDatabase(opts.dbPath);
  runMigrations(db);
  if (!opts.skipLegacyMigration) {
    migrateLegacyJsonToSqlite(db, opts.legacyPaths);
  }

  const providerManager = new ProviderManager(providerDeps);
  const memoryService = new ProjectMemoryService(db);
  const planService = new PlanService({ db, memoryService });
  const memoryExportService = new MemoryExportService({ db, memoryService, planService });
  const conversationStore = opts.conversationStore ?? new SqliteConversationStore(db);
  const chatService = new ChatService({
    providerManager,
    conversationStore,
    eventHub,
    workspaceService,
  });
  const approvalService = opts.approvalService ?? new ApprovalService({ eventHub, db });
  const verificationAdapterRegistry = new VerificationAdapterRegistry();
  const reviewEngine = new ReviewEngine({ db, adapterRegistry: verificationAdapterRegistry });
  const desktopTaskService =
    opts.desktopTaskService ??
    new DesktopTaskService({
      providerManager,
      approvalService,
      eventHub,
      workspaceService,
      runsDir: opts.runsDir,
      db,
      reviewEngine,
      adapterRegistry: verificationAdapterRegistry,
    });
  const taskQueue = new TaskQueue({ db, planService });
  const protocolBus = new AgentProtocolBus({ db, eventHub });
  const supervisorSwitchService = new SupervisorSwitchService({
    db,
    providerManager,
    taskQueue,
    desktopTaskService,
    memoryService,
  });
  const processManager = new ProcessManager({ eventHub });
  const terminalService = new TerminalService({ processManager, eventHub });
  const gitControlService = new GitControlService();
  const checkpointService = new CheckpointService({ db, snapshotRoot: opts.checkpointsDir });
  const policyService = new ExecutionPolicyService(db);
  const assetStudioService = new AssetStudioService();
  const workflowEngine = new AutonomousWorkflowEngine({
    db,
    planService,
    memoryService,
    taskQueue,
    protocolBus,
    desktopTaskService,
    approvalService,
    eventHub,
    policyService,
    checkpointService,
  });

  let settings = {
    theme: 'dark',
    defaultSupervisor: 'chatgpt',
    fontSize: 13,
    tabSize: 2,
    wordWrap: 'off',
    autosave: false,
    compactMode: false,
    showRightPanel: true,
    explorerWidth: 260,
    ...(stateStore ? stateStore.getState().settings : {}),
    ...(opts.initialSettings ?? {}),
  };

  const mockRuns = [
    {
      runId: 'mock-run-demo-01',
      isMock: true,
      label: 'MOCK DEMONSTRATION',
      supervisor: 'chatgpt',
      developer: 'antigravity',
      status: 'completed',
      tasks: [
        {
          taskId: 'mock-task-01',
          title: 'Create pure utility & tests (DEMO)',
          status: 'verified',
          attempts: 2,
          timeline: [
            { step: 'MOCK_TASK_ASSIGNED', actor: 'chatgpt -> antigravity', summary: 'Bounded utility task assigned' },
            { step: 'MOCK_TASK_COMPLETED', actor: 'antigravity', summary: 'Created utility + initial tests' },
            { step: 'MOCK_REVIEW_COMPLETED', actor: 'chatgpt', summary: 'CHANGES_REQUIRED: missing edge case' },
            { step: 'MOCK_TASK_COMPLETED', actor: 'antigravity', summary: 'Applied edge-case correction' },
            { step: 'MOCK_REVIEW_COMPLETED', actor: 'chatgpt', summary: 'PASS: independent verification passed' },
          ],
        },
      ],
      createdAt: '2026-12-26T00:00:00.000Z',
    },
  ];

  async function getProvidersStatus(queryOpts = {}) {
    const providers = await providerManager.getAllProviderStatuses(queryOpts);
    return { providers };
  }

  function getArchitecture() {
    return {
      supervisorMode: 'selectable_single_active',
      activeSupervisor: settings.defaultSupervisor,
      selectableSupervisors: [
        { id: 'chatgpt', name: 'ChatGPT', validated: true },
        { id: 'gemini', name: 'Google Gemini', validated: false },
        { id: 'claude', name: 'Claude', validated: false },
      ],
      fixedDeveloper: { id: 'antigravity', name: 'Google Antigravity' },
      backend: 'hybrid_electron_ipc_plus_loopback_express',
      executionEnabledInPhase3: false,
    };
  }

  function getSettings() {
    return { ...settings };
  }

  function updateSettings(patch) {
    const validated = SettingsPatchSchema.parse(patch);
    if (validated.defaultSupervisor && validated.defaultSupervisor !== 'chatgpt') {
      const err = new Error(
        `Supervisor "${validated.defaultSupervisor}" is not yet validated and cannot be activated.`,
      );
      err.status = 400;
      err.code = 'provider_unavailable';
      throw err;
    }
    settings = { ...settings, ...validated };
    if (stateStore) {
      stateStore.update((draft) => {
        draft.settings = { ...draft.settings, ...validated };
      });
    }
    eventHub.publish('SETTINGS_UPDATED', { settings });
    return getSettings();
  }

  function getRuns() {
    const liveRuns = desktopTaskService.listRuns();
    return {
      isMock: liveRuns.length === 0,
      liveRuns,
      mockRuns,
      runs: mockRuns,
    };
  }

  function triggerMockRun() {
    const runId = `mock-run-${Date.now()}`;
    eventHub.publish('MOCK_RUN_STARTED', { runId, isMock: true });
    eventHub.publish('MOCK_TASK_ASSIGNED', { runId, isMock: true, from: 'chatgpt', to: 'antigravity' });
    eventHub.publish('MOCK_TASK_COMPLETED', { runId, isMock: true, status: 'completed' });
    eventHub.publish('MOCK_REVIEW_COMPLETED', { runId, isMock: true, verdict: 'PASS' });
    eventHub.publish('MOCK_RUN_COMPLETED', { runId, isMock: true, status: 'verified' });
    return { runId, isMock: true };
  }

  return {
    db,
    providerManager,
    conversationStore,
    chatService,
    approvalService,
    desktopTaskService,
    taskQueue,
    protocolBus,
    verificationAdapterRegistry,
    reviewEngine,
    supervisorSwitchService,
    processManager,
    terminalService,
    gitControlService,
    checkpointService,
    policyService,
    assetStudioService,
    workflowEngine,
    planService,
    memoryService,
    memoryExportService,
    getProvidersStatus,
    getArchitecture,
    getSettings,
    updateSettings,
    getRuns,
    triggerMockRun,
  };
}
