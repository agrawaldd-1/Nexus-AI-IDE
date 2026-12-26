import { redactSensitiveText, redactObject } from './security/redaction.js';

/**
 * Base structured error for all Nexus provider integrations.
 * Never leaks secrets when serialized via toSafeJSON().
 */
export class ProviderError extends Error {
  /**
   * @param {string} message
   * @param {object} [opts]
   * @param {string} [opts.code]
   * @param {string} [opts.provider]
   * @param {number|null} [opts.httpStatus]
   * @param {string|null} [opts.requestId]
   * @param {string|null} [opts.param]
   * @param {boolean} [opts.retryable]
   * @param {Record<string, unknown>|null} [opts.details]
   * @param {unknown} [opts.cause]
   */
  constructor(message, opts = {}) {
    const safeMsg = redactSensitiveText(String(message || 'Provider error'));
    super(safeMsg, opts.cause ? { cause: opts.cause } : undefined);
    this.name = new.target.name;
    this.code = opts.code ?? 'provider_error';
    this.provider = opts.provider ?? 'unknown';
    this.httpStatus = opts.httpStatus ?? null;
    this.requestId = opts.requestId ?? null;
    this.param = opts.param ?? null;
    this.retryable = Boolean(opts.retryable);
    this.details = opts.details ? redactObject(opts.details) : null;
  }

  toSafeJSON() {
    return {
      name: this.name,
      code: this.code,
      provider: this.provider,
      message: redactSensitiveText(this.message),
      httpStatus: this.httpStatus,
      requestId: this.requestId,
      param: this.param,
      retryable: this.retryable,
      details: this.details,
    };
  }
}

export class AuthError extends ProviderError {
  constructor(message, opts = {}) {
    super(message, { code: 'auth_error', retryable: false, ...opts });
  }
}

export class EligibilityError extends ProviderError {
  constructor(message, opts = {}) {
    super(message, {
      code: 'subscription_sharing_user_not_eligible',
      retryable: false,
      ...opts,
    });
  }
}

export class QuotaExceededError extends ProviderError {
  constructor(message, opts = {}) {
    super(message, {
      code: 'subscription_sharing_usage_limit_exceeded',
      retryable: false,
      ...opts,
    });
  }
}

export class ScopeNotAuthorizedError extends ProviderError {
  constructor(message, opts = {}) {
    super(message, {
      code: 'scope_not_authorized',
      retryable: false,
      ...opts,
    });
  }
}

export class SoftDeniedError extends ProviderError {
  constructor(message, opts = {}) {
    super(message, { code: 'soft_denied', retryable: false, ...opts });
  }
}

export class CancellationError extends ProviderError {
  constructor(message, opts = {}) {
    super(message, { code: 'canceled', retryable: false, ...opts });
  }
}

export class WorkspaceBoundaryError extends ProviderError {
  constructor(message, opts = {}) {
    super(message, { code: 'workspace_boundary_violation', retryable: false, ...opts });
  }
}

export class TimeoutError extends ProviderError {
  constructor(message, opts = {}) {
    super(message, { code: 'timeout', retryable: false, ...opts });
  }
}

export class UnsupportedCapabilityError extends ProviderError {
  constructor(message, opts = {}) {
    super(message, { code: 'unsupported_capability', retryable: false, ...opts });
  }
}

export class TransientNetworkError extends ProviderError {
  constructor(message, opts = {}) {
    super(message, { code: 'transient_network_error', retryable: true, ...opts });
  }
}

export class PermissionDeniedError extends ProviderError {
  constructor(message, opts = {}) {
    super(message, { code: 'permission_denied', httpStatus: 403, retryable: false, ...opts });
  }
}
