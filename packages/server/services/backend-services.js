import { ChatGPTAdapter } from '../../providers/chatgpt/index.js';
import { AntigravityAdapter } from '../../providers/antigravity/index.js';
import { SettingsPatchSchema } from '../schemas/api-schemas.js';

/**
 * Create the core backend service container for Phase 3.
 * Uses safe read-only provider detection and deterministic mock runs.
 * @param {object} [opts]
 * @param {import('./event-hub.js').SseEventHub} opts.eventHub
 * @param {object} [opts.initialSettings]
 * @param {object} [opts.providerDeps]
 */
export function createBackendServices(opts) {
  const { eventHub, providerDeps = {}, stateStore } = opts;
  const chatgpt = providerDeps.chatgpt ?? new ChatGPTAdapter();
  const antigravity = providerDeps.antigravity ?? new AntigravityAdapter();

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

  async function getProvidersStatus() {
    const chatgptStatus = await chatgpt.getConnectionStatus().catch(() => 'error');
    const agyStatus = await antigravity.getConnectionStatus().catch(() => 'unavailable');
    let agyVersion = null;
    if (agyStatus !== 'unavailable' && antigravity.version) {
      agyVersion = antigravity.version;
    }

    return {
      providers: [
        {
          id: 'chatgpt',
          name: 'ChatGPT',
          role: 'selectable_supervisor',
          connectionStatus: chatgptStatus,
          available: chatgptStatus === 'connected',
          capabilities: chatgpt.capabilities(),
          usage: { status: 'unknown', manageUrl: 'https://chatgpt.com/settings/usage' },
        },
        {
          id: 'gemini',
          name: 'Google Gemini',
          role: 'selectable_supervisor',
          connectionStatus: 'unavailable',
          available: false,
          reason: 'Deferred to Phase 9; requires official authorized integration.',
          capabilities: {
            provider: 'gemini',
            roles: ['supervisor', 'reviewer'],
            streaming: false,
            readOnlyMode: true,
          },
          usage: { status: 'unavailable' },
        },
        {
          id: 'claude',
          name: 'Claude',
          role: 'selectable_supervisor',
          connectionStatus: 'unavailable',
          available: false,
          reason: 'Deferred to Phase 13; requires official Anthropic API or permitted Claude Code.',
          capabilities: {
            provider: 'claude',
            roles: ['supervisor', 'reviewer'],
            streaming: false,
            readOnlyMode: true,
          },
          usage: { status: 'unavailable' },
        },
        {
          id: 'antigravity',
          name: 'Google Antigravity',
          role: 'fixed_developer',
          connectionStatus: agyStatus,
          available: agyStatus === 'connected',
          version: agyVersion,
          capabilities: antigravity.capabilities(),
          usage: { status: 'available_via_cli', note: 'Tracked via official agy usage --json' },
        },
      ],
    };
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
    return {
      isMock: true,
      note: 'Deterministic mock runs only; live execution from desktop UI is disabled in Phase 3.',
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
    getProvidersStatus,
    getArchitecture,
    getSettings,
    updateSettings,
    getRuns,
    triggerMockRun,
  };
}
