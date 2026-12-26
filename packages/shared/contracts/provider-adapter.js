/**
 * Unified Provider Adapter Contract (v1) for Nexus AI IDE.
 * All provider adapters (ChatGPT, Antigravity, Gemini, Mock) must conform
 * to this interface and must not import UI modules or cross-project state.
 */

export const PROVIDER_CONTRACT_VERSION = 1;

/** @type {Readonly<Record<string, import('./types.js').ConnectionStatus>>} */
export const CONNECTION_STATUS = Object.freeze({
  DISCONNECTED: 'disconnected',
  CONNECTING: 'connecting',
  CONNECTED: 'connected',
  EXPIRED: 'expired',
  QUOTA_EXHAUSTED: 'quota_exhausted',
  UNAVAILABLE: 'unavailable',
  ERROR: 'error',
});

export const NORMALIZED_EVENT_TYPES = Object.freeze({
  TURN_STARTED: 'turn_started',
  MESSAGE_DELTA: 'message_delta',
  AGENT_MESSAGE: 'agent_message',
  TOOL_STARTED: 'tool_started',
  TOOL_COMPLETED: 'tool_completed',
  APPROVAL_REQUIRED: 'approval_required',
  ARTIFACT_CREATED: 'artifact_created',
  USAGE_UPDATE: 'usage_update',
  WARNING: 'warning',
  TURN_COMPLETED: 'turn_completed',
  TURN_FAILED: 'turn_failed',
  TURN_CANCELED: 'turn_canceled',
});

export const PROVIDER_ROLES = Object.freeze({
  DISCUSSION: 'discussion',
  SUPERVISOR: 'supervisor',
  DEVELOPER: 'developer',
  REVIEWER: 'reviewer',
});

export const REQUIRED_ADAPTER_METHODS = Object.freeze([
  'capabilities',
  'getConnectionStatus',
  'connect',
  'disconnect',
  'startSession',
  'sendTurn',
  'cancelRun',
  'getUsage',
]);

/**
 * Runtime assertion confirming an object implements ProviderAdapter v1.
 * @param {unknown} adapter
 * @param {string} [label]
 */
export function assertProviderAdapter(adapter, label = 'provider') {
  if (!adapter || typeof adapter !== 'object') {
    throw new TypeError(`Invalid adapter (${label}): expected object.`);
  }
  for (const method of REQUIRED_ADAPTER_METHODS) {
    if (typeof adapter[method] !== 'function') {
      throw new TypeError(
        `Invalid adapter (${label}): missing required method "${method}()".`,
      );
    }
  }
  return true;
}
