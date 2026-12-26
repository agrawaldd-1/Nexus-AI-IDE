/**
 * Sensitive-data redaction helpers.
 * Applied to logs, error envelopes, reports, and diagnostic output.
 */

const SECRET_KEY_PATTERN =
  /^(access_token|refresh_token|id_token|id_token_hint|code_verifier|authorization_code|auth_code|oauth_code|verification_code|authorization|cookie|set-cookie|client_secret|api_key|apikey|password|secret)$/i;

const TEXT_PATTERNS = [
  // Authorization bearer headers
  { regex: /(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, replacement: '$1[REDACTED]' },
  // JWT tokens (header.payload.signature)
  {
    regex: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
    replacement: '[REDACTED_JWT]',
  },
  // URL query secrets (id_token_hint, code, access_token, refresh_token, code_verifier)
  {
    regex: /([?&](?:id_token_hint|access_token|refresh_token|id_token|code|code_verifier|client_secret)=)[^&#\s]+/gi,
    replacement: '$1[REDACTED]',
  },
  // JSON-embedded sensitive fields
  {
    regex: /("(?:access_token|refresh_token|id_token|id_token_hint|code_verifier|client_secret|api_key|password)"\s*:\s*")([^"]+)(")/gi,
    replacement: '$1[REDACTED]$3',
  },
  // OpenAI API keys
  { regex: /\bsk-[A-Za-z0-9_-]{12,}\b/g, replacement: '[REDACTED_API_KEY]' },
  // Google API keys
  { regex: /\bAIza[0-9A-Za-z_-]{16,}\b/g, replacement: '[REDACTED_API_KEY]' },
  // GitHub tokens
  { regex: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{16,}\b/g, replacement: '[REDACTED_TOKEN]' },
  { regex: /\bgithub_pat_[A-Za-z0-9_]{16,}\b/g, replacement: '[REDACTED_TOKEN]' },
  // Email addresses
  { regex: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, replacement: '[REDACTED_EMAIL]' },
];

/**
 * Redact known secret patterns and email addresses from text.
 * @param {string} input
 * @returns {string}
 */
export function redactSensitiveText(input) {
  if (typeof input !== 'string' || input.length === 0) return input;
  let out = input;
  for (const { regex, replacement } of TEXT_PATTERNS) {
    out = out.replace(regex, replacement);
  }
  return out;
}

/**
 * Recursively redact sensitive keys and string values inside objects/arrays.
 * @param {unknown} value
 * @param {WeakSet<object>} [seen]
 * @returns {any}
 */
export function redactObject(value, seen = new WeakSet()) {
  if (typeof value === 'string') return redactSensitiveText(value);
  if (value === null || typeof value !== 'object') return value;
  if (seen.has(value)) return '[CIRCULAR]';
  seen.add(value);

  if (Array.isArray(value)) {
    return value.map((item) => redactObject(item, seen));
  }

  /** @type {Record<string, unknown>} */
  const out = {};
  for (const [key, val] of Object.entries(value)) {
    if (SECRET_KEY_PATTERN.test(key)) {
      out[key] = '[REDACTED]';
    } else {
      out[key] = redactObject(val, seen);
    }
  }
  return out;
}
