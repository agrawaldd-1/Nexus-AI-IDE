import crypto from 'node:crypto';
import {
  CONNECTION_STATUS,
  NORMALIZED_EVENT_TYPES,
  PROVIDER_CONTRACT_VERSION,
  PROVIDER_ROLES,
} from '../../shared/contracts/provider-adapter.js';
import { AuthError, CancellationError, ProviderError } from '../../shared/errors.js';
import { createNormalizedEvent, TurnResultSchema } from '../../shared/schemas/events.js';
import {
  getDefaultAuthStoreDir,
  getTokenFilePath,
  loadEncryptedJson,
  loadRegistrations,
} from './dpapi-store.js';
import {
  discoverOidc,
  isAccessTokenExpiring,
  OPENAI_OIDC_DISCOVERY_URL,
  refreshTokensSerialized,
  revokeSession,
  runInteractiveSiwcLogin,
  SIWC_PLAN_USAGE_SCOPE,
} from './siwc-auth.js';
import { listModels, streamResponses } from './responses-client.js';

/**
 * ChatGPT adapter powered by official Sign in with ChatGPT (SIWC)
 * open-source OAuth + PKCE + Responses API plan usage.
 * Zero paid API key fallback.
 */
export class ChatGPTAdapter {
  /**
   * @param {object} [opts]
   * @param {string} [opts.storeDir]
   * @param {string} [opts.workspaceRoot]
   * @param {string} [opts.discoveryUrl]
   * @param {typeof fetch} [opts.fetchImpl]
   * @param {Function} [opts.openBrowser]
   * @param {Function} [opts.keyResolver]
   */
  constructor(opts = {}) {
    this.storeDir = opts.storeDir ?? getDefaultAuthStoreDir();
    this.workspaceRoot = opts.workspaceRoot;
    this.discoveryUrl = opts.discoveryUrl ?? OPENAI_OIDC_DISCOVERY_URL;
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.openBrowser = opts.openBrowser;
    this.keyResolver = opts.keyResolver;
    /** @type {Map<string, AbortController>} */
    this.activeRuns = new Map();
    /** @type {Map<string, { projectId: string, model: string|null, history: Array<object> }>} */
    this.sessions = new Map();
  }

  capabilities() {
    return {
      provider: 'chatgpt',
      contractVersion: PROVIDER_CONTRACT_VERSION,
      isMock: false,
      roles: [PROVIDER_ROLES.DISCUSSION, PROVIDER_ROLES.SUPERVISOR, PROVIDER_ROLES.REVIEWER],
      streaming: true,
      structuredOutputs: true,
      readOnlyMode: true,
      cancellation: 'abort_controller',
      quotaMetadata: 'unknown',
      approvalSupport: 'nexus_managed',
      notes:
        'Official SIWC open-source OAuth + PKCE + Responses API (store:false, stream:true). No silent paid API fallback.',
    };
  }

  async _getActiveRegistrationAndTokens() {
    const regs = loadRegistrations(this.storeDir);
    if (!regs.activeClientId) return null;
    const tokenPath = getTokenFilePath(this.storeDir, regs.activeClientId);
    const tokens = await loadEncryptedJson(tokenPath);
    return { clientId: regs.activeClientId, tokens, registrations: regs };
  }

  async _ensureValidAccessToken() {
    const active = await this._getActiveRegistrationAndTokens();
    if (!active?.tokens) {
      throw new AuthError('Not signed in to ChatGPT. Run interactive SIWC login first.', {
        provider: 'chatgpt',
        code: 'not_connected',
      });
    }
    if (!active.tokens.scopes?.includes(SIWC_PLAN_USAGE_SCOPE)) {
      throw new AuthError(
        `ChatGPT plan usage scope "${SIWC_PLAN_USAGE_SCOPE}" is not granted for this account.`,
        { provider: 'chatgpt', code: 'missing_plan_usage_scope' },
      );
    }

    if (isAccessTokenExpiring(active.tokens)) {
      const oidc = await discoverOidc(this.discoveryUrl, this.fetchImpl);
      const refreshed = await refreshTokensSerialized({
        storeDir: this.storeDir,
        clientId: active.clientId,
        tokenEndpoint: oidc.token_endpoint,
        fetchImpl: this.fetchImpl,
        workspaceRoot: this.workspaceRoot,
      });
      return refreshed.access_token;
    }

    return active.tokens.access_token;
  }

  async getConnectionStatus() {
    try {
      const active = await this._getActiveRegistrationAndTokens();
      if (!active?.tokens) return CONNECTION_STATUS.DISCONNECTED;
      if (!active.tokens.scopes?.includes(SIWC_PLAN_USAGE_SCOPE)) {
        return CONNECTION_STATUS.UNAVAILABLE;
      }
      if (isAccessTokenExpiring(active.tokens, 0) && !active.tokens.refresh_token) {
        return CONNECTION_STATUS.EXPIRED;
      }
      return CONNECTION_STATUS.CONNECTED;
    } catch {
      return CONNECTION_STATUS.ERROR;
    }
  }

  async connect(opts = {}) {
    const active = loadRegistrations(this.storeDir);
    const existingClientId = opts.reauthorize ? active.activeClientId : opts.clientId;
    return runInteractiveSiwcLogin({
      storeDir: this.storeDir,
      workspaceRoot: this.workspaceRoot,
      existingClientId,
      discoveryUrl: this.discoveryUrl,
      fetchImpl: this.fetchImpl,
      ...(this.openBrowser ? { openBrowser: this.openBrowser } : {}),
      keyResolver: this.keyResolver,
      timeoutMs: opts.timeoutMs,
      prompt: opts.prompt,
    });
  }

  async disconnect() {
    for (const runId of this.activeRuns.keys()) {
      await this.cancelRun(runId);
    }
    const regs = loadRegistrations(this.storeDir);
    if (!regs.activeClientId) {
      return { revokedRemotely: true, clearedLocally: true, warning: null };
    }
    const oidc = await discoverOidc(this.discoveryUrl, this.fetchImpl);
    return revokeSession({
      storeDir: this.storeDir,
      clientId: regs.activeClientId,
      revocationEndpoint: oidc.revocation_endpoint,
      fetchImpl: this.fetchImpl,
    });
  }

  async listModels() {
    const accessToken = await this._ensureValidAccessToken();
    return listModels(accessToken, { fetchImpl: this.fetchImpl });
  }

  startSession(context = {}) {
    const sessionId = context.sessionId ?? crypto.randomUUID();
    this.sessions.set(sessionId, {
      projectId: context.projectId ?? 'poc-project',
      model: context.model ?? null,
      history: [],
    });
    return { sessionId, provider: 'chatgpt' };
  }

  async sendTurn(request, onEvent, abortSignal) {
    const runId = request.runId ?? crypto.randomUUID();
    const projectId = request.projectId ?? 'poc-project';
    const taskId = request.taskId ?? 'poc-task';
    const controller = new AbortController();
    this.activeRuns.set(runId, controller);

    const onExternalAbort = () => controller.abort();
    abortSignal?.addEventListener('abort', onExternalAbort, { once: true });

    const emit = (type, payload = {}) => {
      onEvent?.(
        createNormalizedEvent({
          projectId,
          taskId,
          runId,
          source: 'chatgpt',
          type,
          payload,
        }),
      );
    };

    try {
      emit(NORMALIZED_EVENT_TYPES.TURN_STARTED, { model: request.model ?? null });
      const accessToken = await this._ensureValidAccessToken();

      let model = request.model;
      if (!model) {
        const models = await listModels(accessToken, { fetchImpl: this.fetchImpl });
        if (models.length === 0) {
          throw new ProviderError('No visible models returned for this ChatGPT account.', {
            provider: 'chatgpt',
            code: 'no_models_available',
          });
        }
        model = models[0].slug;
      }

      const input = Array.isArray(request.input)
        ? request.input
        : [{ role: 'user', content: String(request.prompt ?? '') }];

      const result = await streamResponses({
        accessToken,
        model,
        instructions: request.instructions,
        input,
        tools: request.tools,
        fetchImpl: this.fetchImpl,
        abortSignal: controller.signal,
        onEvent: (evt) => {
          if (evt.type === 'message_delta') {
            emit(NORMALIZED_EVENT_TYPES.MESSAGE_DELTA, evt.payload);
          } else if (evt.type === 'warning') {
            emit(NORMALIZED_EVENT_TYPES.WARNING, evt.payload);
          }
        },
      });

      const usageSnapshot = result.usage
        ? {
            status: 'available',
            provider: 'chatgpt',
            source: 'responses_api_stream',
            tokens: result.usage,
            manageUrl: 'https://chatgpt.com/settings/usage',
            observedAt: new Date().toISOString(),
          }
        : null;

      if (usageSnapshot) {
        emit(NORMALIZED_EVENT_TYPES.USAGE_UPDATE, usageSnapshot);
      }

      emit(NORMALIZED_EVENT_TYPES.AGENT_MESSAGE, { text: result.text });
      emit(NORMALIZED_EVENT_TYPES.TURN_COMPLETED, {
        model,
        responseId: result.responseId,
        requestId: result.requestId,
      });

      return TurnResultSchema.parse({
        runId,
        conversationId: request.sessionId ?? result.responseId ?? null,
        status: 'completed',
        text: result.text,
        softDenied: false,
        softDenyReasons: [],
        usage: usageSnapshot,
        warnings: [],
        malformedLineCount: 0,
        terminationVerified: true,
        error: null,
        metadata: { model, requestId: result.requestId },
      });
    } catch (err) {
      const safeErr =
        err instanceof ProviderError
          ? err.toSafeJSON()
          : new ProviderError(err?.message ?? 'ChatGPT turn failed', {
              provider: 'chatgpt',
            }).toSafeJSON();

      if (err instanceof CancellationError || controller.signal.aborted) {
        emit(NORMALIZED_EVENT_TYPES.TURN_CANCELED, { error: safeErr });
        return TurnResultSchema.parse({
          runId,
          conversationId: request.sessionId ?? null,
          status: 'canceled',
          text: '',
          softDenied: false,
          softDenyReasons: [],
          usage: null,
          warnings: [],
          malformedLineCount: 0,
          terminationVerified: true,
          error: safeErr,
        });
      }

      emit(NORMALIZED_EVENT_TYPES.TURN_FAILED, { error: safeErr });
      throw err;
    } finally {
      abortSignal?.removeEventListener('abort', onExternalAbort);
      this.activeRuns.delete(runId);
    }
  }

  async cancelRun(runId) {
    const controller = this.activeRuns.get(runId);
    if (!controller) {
      return { canceled: false, terminationVerified: true, reason: 'run_not_active' };
    }
    controller.abort();
    return { canceled: true, terminationVerified: true, method: 'abort_controller' };
  }

  async getUsage() {
    return {
      status: 'unknown',
      provider: 'chatgpt',
      source: 'siwc_documented_link',
      manageUrl: 'https://chatgpt.com/settings/usage',
      note: 'ChatGPT Plus 5-hour usage limit is shared across apps; no programmatic quota endpoint is documented.',
      observedAt: new Date().toISOString(),
    };
  }
}
