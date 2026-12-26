import crypto from 'node:crypto';
import {
  CONNECTION_STATUS,
  NORMALIZED_EVENT_TYPES,
  PROVIDER_CONTRACT_VERSION,
  PROVIDER_ROLES,
} from '../../shared/contracts/provider-adapter.js';
import { QuotaExceededError } from '../../shared/errors.js';
import { createNormalizedEvent, TurnResultSchema } from '../../shared/schemas/events.js';

/**
 * Deterministic mock adapter conforming to ProviderAdapter v1.
 * Clearly labeled `isMock: true` for offline unit/CI tests only.
 */
export class MockProviderAdapter {
  /**
   * @param {object} opts
   * @param {string} opts.provider
   * @param {string[]} opts.roles
   * @param {object} [opts.behavior]
   */
  constructor({ provider, roles, behavior = {} }) {
    this.provider = provider;
    this.roles = roles;
    this.behavior = behavior;
    this.status = behavior.initialStatus ?? CONNECTION_STATUS.CONNECTED;
    this.activeRuns = new Map();
  }

  capabilities() {
    return {
      provider: this.provider,
      contractVersion: PROVIDER_CONTRACT_VERSION,
      isMock: true,
      roles: this.roles,
      streaming: true,
      structuredOutputs: true,
      readOnlyMode: this.roles.includes(PROVIDER_ROLES.REVIEWER),
      cancellation: 'abort_controller',
      quotaMetadata: 'unknown',
      approvalSupport: 'nexus_managed',
      notes: 'Deterministic mock adapter — NOT a live provider integration.',
    };
  }

  async getConnectionStatus() {
    return this.status;
  }

  async connect() {
    this.status = CONNECTION_STATUS.CONNECTED;
    return { connected: true, isMock: true };
  }

  async disconnect() {
    this.status = CONNECTION_STATUS.DISCONNECTED;
    return { revokedRemotely: true, clearedLocally: true, isMock: true };
  }

  startSession(context = {}) {
    return { sessionId: context.sessionId ?? `mock-${crypto.randomUUID()}`, provider: this.provider, isMock: true };
  }

  async sendTurn(request, onEvent, abortSignal) {
    const runId = request.runId ?? crypto.randomUUID();
    const projectId = request.projectId ?? 'mock-project';
    const taskId = request.taskId ?? 'mock-task';
    let canceled = false;

    const controller = {
      cancel: () => {
        canceled = true;
      },
    };
    this.activeRuns.set(runId, controller);
    abortSignal?.addEventListener('abort', controller.cancel, { once: true });

    const emit = (type, payload = {}) => {
      onEvent?.(createNormalizedEvent({ projectId, taskId, runId, source: this.provider, type, payload }));
    };

    try {
      emit(NORMALIZED_EVENT_TYPES.TURN_STARTED, { isMock: true });

      if (this.behavior.errorCode === 'subscription_sharing_usage_limit_exceeded') {
        const err = new QuotaExceededError('Mock quota limit exceeded.', { provider: this.provider });
        emit(NORMALIZED_EVENT_TYPES.TURN_FAILED, { error: err.toSafeJSON(), isMock: true });
        throw err;
      }

      const chunks = this.behavior.chunks ?? ['mock-ok'];
      for (const chunk of chunks) {
        if (canceled || abortSignal?.aborted) {
          emit(NORMALIZED_EVENT_TYPES.TURN_CANCELED, { isMock: true });
          return TurnResultSchema.parse({
            runId,
            conversationId: request.sessionId ?? 'mock-conv',
            status: 'canceled',
            text: '',
            terminationVerified: true,
          });
        }
        emit(NORMALIZED_EVENT_TYPES.MESSAGE_DELTA, { delta: chunk, isMock: true });
      }

      if (this.behavior.softDenied) {
        emit(NORMALIZED_EVENT_TYPES.APPROVAL_REQUIRED, { reason: 'mock soft deny', isMock: true });
        return TurnResultSchema.parse({
          runId,
          conversationId: request.sessionId ?? 'mock-conv',
          status: 'soft_denied',
          text: chunks.join(''),
          softDenied: true,
          softDenyReasons: ['mock soft deny'],
          terminationVerified: true,
          error: { code: 'soft_denied', message: 'Mock action was soft-denied.' },
        });
      }

      const text = chunks.join('');
      emit(NORMALIZED_EVENT_TYPES.AGENT_MESSAGE, { text, isMock: true });
      emit(NORMALIZED_EVENT_TYPES.TURN_COMPLETED, { isMock: true });
      return TurnResultSchema.parse({
        runId,
        conversationId: request.sessionId ?? 'mock-conv',
        status: 'completed',
        text,
        terminationVerified: true,
      });
    } finally {
      abortSignal?.removeEventListener('abort', controller.cancel);
      this.activeRuns.delete(runId);
    }
  }

  async cancelRun(runId) {
    const entry = this.activeRuns.get(runId);
    if (!entry) return { canceled: false, terminationVerified: true };
    entry.cancel();
    return { canceled: true, terminationVerified: true, isMock: true };
  }

  async getUsage() {
    return {
      status: 'unknown',
      provider: this.provider,
      source: 'mock',
      note: 'Mock adapter — no real quota data.',
      observedAt: new Date().toISOString(),
    };
  }
}

export function createMockChatGPTAdapter(behavior = {}) {
  return new MockProviderAdapter({
    provider: 'chatgpt',
    roles: [PROVIDER_ROLES.DISCUSSION, PROVIDER_ROLES.SUPERVISOR, PROVIDER_ROLES.REVIEWER],
    behavior,
  });
}

export function createMockAntigravityAdapter(behavior = {}) {
  return new MockProviderAdapter({
    provider: 'antigravity',
    roles: [PROVIDER_ROLES.DEVELOPER],
    behavior,
  });
}
