import { ChatGPTAdapter } from './chatgpt/index.js';
import { AntigravityAdapter } from './antigravity/index.js';
import { GeminiSupervisorAdapter } from './gemini/index.js';
import { ClaudeSupervisorAdapter } from './claude/index.js';
import { ProviderError, UnsupportedCapabilityError } from '../shared/errors.js';

/**
 * Central provider registry for Phase 5+ multi-provider UI and chat.
 * Reports genuine capabilities and statuses; never simulates unavailable providers.
 */
export class ProviderManager {
  /**
   * @param {object} [opts]
   * @param {object} [opts.chatgpt]
   * @param {object} [opts.antigravity]
   */
  constructor(opts = {}) {
    this.adapters = {
      chatgpt: opts.chatgpt ?? new ChatGPTAdapter(),
      antigravity: opts.antigravity ?? new AntigravityAdapter(),
      gemini: opts.gemini ?? new GeminiSupervisorAdapter(),
      claude: opts.claude ?? new ClaudeSupervisorAdapter(),
    };
    this.cachedModels = new Map();
  }

  getAdapter(providerId) {
    return this.adapters[providerId] ?? null;
  }

  async getAllProviderStatuses({ includeAgyUsage = false } = {}) {
    const chatgpt = this.adapters.chatgpt;
    const agy = this.adapters.antigravity;
    const gemini = this.adapters.gemini;
    const claude = this.adapters.claude;

    const chatgptStatus = await chatgpt.getConnectionStatus().catch(() => 'error');
    const agyStatus = await agy.getConnectionStatus().catch(() => 'unavailable');
    const geminiStatus = await gemini.getConnectionStatus().catch(() => 'unavailable');
    const geminiCli = await gemini.detectCli?.().catch(() => ({ installed: false, reason: 'Discovery failed.' }));
    const claudeStatus = await claude.getConnectionStatus().catch(() => 'unavailable');
    const claudeCli = await claude.detectCli?.().catch(() => ({ installed: false, reason: 'Discovery failed.' }));

    let agyUsage = { status: 'unknown', source: 'agy_usage_json' };
    if (includeAgyUsage && agyStatus === 'connected') {
      agyUsage = await agy.getUsage().catch(() => ({ status: 'unavailable' }));
    }

    return [
      {
        id: 'chatgpt',
        name: 'ChatGPT',
        role: 'selectable_supervisor',
        connectionStatus: chatgptStatus,
        available: chatgptStatus === 'connected',
        capabilities: {
          ...chatgpt.capabilities(),
          modelDiscovery: true,
          imageInput: true,
          fileInput: true,
          imageGeneration: false,
          codeImplementation: false,
        },
        usage: {
          status: 'unknown',
          manageUrl: 'https://chatgpt.com/settings/usage',
          note: 'Shared 5-hour ChatGPT Plus limit; view in ChatGPT Settings.',
        },
      },
      {
        id: 'gemini',
        name: 'Google Gemini',
        role: 'selectable_supervisor',
        connectionStatus: geminiStatus,
        available: geminiStatus === 'connected',
        reason:
          geminiStatus === 'connected'
            ? null
            : geminiCli?.reason || 'Requires official authorized Gemini CLI or runtime.',
        capabilities: gemini.capabilities(),
        usage: { status: geminiStatus === 'connected' ? 'unknown' : 'unavailable' },
      },
      {
        id: 'claude',
        name: 'Claude',
        role: 'selectable_supervisor',
        connectionStatus: claudeStatus,
        available: claudeStatus === 'connected',
        reason:
          claudeStatus === 'connected'
            ? null
            : claudeCli?.reason || 'Requires official Anthropic API or permitted Claude Code CLI.',
        capabilities: claude.capabilities(),
        usage: { status: claudeStatus === 'connected' ? 'unknown' : 'unavailable' },
      },
      {
        id: 'antigravity',
        name: 'Google Antigravity',
        role: 'fixed_developer',
        connectionStatus: agyStatus,
        available: agyStatus === 'connected',
        exePath: agy.exePath ?? null,
        version: agy.version ?? null,
        capabilities: {
          ...agy.capabilities(),
          modelDiscovery: false,
          imageInput: false,
          fileInput: true,
          imageGeneration: false,
          codeImplementation: true,
        },
        usage: agyUsage,
      },
    ];
  }

  async listModels(providerId) {
    if (providerId === 'gemini' || providerId === 'claude') {
      throw new UnsupportedCapabilityError(`Provider "${providerId}" is not yet validated.`, {
        provider: providerId,
        code: 'provider_unavailable',
      });
    }
    const adapter = this.adapters[providerId];
    if (!adapter || typeof adapter.listModels !== 'function') {
      throw new UnsupportedCapabilityError(`Provider "${providerId}" does not support model discovery.`, {
        provider: providerId,
        code: 'model_discovery_unsupported',
      });
    }
    const models = await adapter.listModels();
    this.cachedModels.set(providerId, models);
    return models;
  }

  async connectProvider(providerId) {
    if (providerId !== 'chatgpt' && providerId !== 'antigravity') {
      throw new UnsupportedCapabilityError(`Provider "${providerId}" is unavailable in Phase 5.`, {
        provider: providerId,
        code: 'provider_unavailable',
      });
    }
    const adapter = this.adapters[providerId];
    if (providerId === 'chatgpt') {
      const currentStatus = await adapter.getConnectionStatus();
      if (currentStatus === 'connected') {
        return { alreadyConnected: true, status: 'connected' };
      }
      const res = await adapter.connect();
      return { alreadyConnected: false, status: 'connected', details: res };
    }
    return adapter.connect();
  }

  async disconnectProvider(providerId) {
    const adapter = this.adapters[providerId];
    if (!adapter) {
      throw new ProviderError(`Unknown provider "${providerId}".`, {
        provider: providerId,
        code: 'unknown_provider',
      });
    }
    this.cachedModels.delete(providerId);
    return adapter.disconnect();
  }
}
