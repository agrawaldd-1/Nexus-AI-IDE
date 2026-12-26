import {
  AuthError,
  CancellationError,
  EligibilityError,
  ProviderError,
  QuotaExceededError,
  ScopeNotAuthorizedError,
  TransientNetworkError,
  UnsupportedCapabilityError,
} from '../../shared/errors.js';
import { redactSensitiveText } from '../../shared/security/redaction.js';
import { OPENAI_RESPONSES_RESOURCE } from './siwc-auth.js';

export const UNSUPPORTED_RESPONSE_FIELDS = Object.freeze([
  'background',
  'conversation',
  'max_output_tokens',
  'max_tool_calls',
  'metadata',
  'moderation',
  'multi_agent',
  'prompt',
  'prompt_cache_retention',
  'safety_identifier',
  'temperature',
  'top_logprobs',
  'top_p',
  'truncation',
  'user',
  'previous_response_id',
]);

export const UNSUPPORTED_HOSTED_TOOL_TYPES = Object.freeze([
  'image_generation',
  'file_search',
  'code_interpreter',
  'computer_use',
  'tool_search',
  'programmatic_tool_calling',
]);

/**
 * Map structured SIWC Responses errors and direct-admission HTTP failures
 * to typed Nexus ProviderError instances (no silent paid fallback).
 * @param {object} params
 */
export function mapSiwcError({ httpStatus, errorCode, param, message, requestId }) {
  const safeMsg = redactSensitiveText(message || `Responses request failed (HTTP ${httpStatus}).`);
  const baseOpts = {
    provider: 'chatgpt',
    httpStatus: httpStatus ?? null,
    requestId: requestId ?? null,
    param: param ?? null,
    code: errorCode ?? `http_${httpStatus ?? 'error'}`,
  };

  switch (errorCode) {
    case 'subscription_sharing_user_not_eligible':
      return new EligibilityError(
        `ChatGPT plan usage is not eligible for this account/workspace: ${safeMsg}`,
        baseOpts,
      );
    case 'subscription_sharing_usage_limit_exceeded':
      return new QuotaExceededError(
        `ChatGPT plan usage limit exceeded. Check https://chatgpt.com/settings/usage — ${safeMsg}`,
        {
          ...baseOpts,
          details: { manageUrl: 'https://chatgpt.com/settings/usage' },
        },
      );
    case 'subscription_sharing_usage_unavailable':
    case 'subscription_sharing_user_unavailable':
      return new TransientNetworkError(`ChatGPT plan service temporarily unavailable: ${safeMsg}`, {
        ...baseOpts,
        retryable: true,
      });
    case 'subscription_sharing_unsupported_capability':
      return new UnsupportedCapabilityError(
        `Unsupported capability in Responses request${param ? ` (param: ${param})` : ''}: ${safeMsg}`,
        baseOpts,
      );
    case 'subscription_sharing_route_not_supported':
      return new UnsupportedCapabilityError(`SIWC route not supported: ${safeMsg}`, baseOpts);
    case 'subscription_sharing_invalid_user':
      return new AuthError(`ChatGPT subscriber context invalid; please re-authenticate: ${safeMsg}`, baseOpts);
    case 'chatpass_v2_scope_not_authorized':
    case 'chatpass_v2_invalid_authorization_context':
      return new ScopeNotAuthorizedError(`SIWC permission context not authorized: ${safeMsg}`, baseOpts);
    default:
      break;
  }

  if (httpStatus === 401) {
    return new AuthError(`SIWC admission unauthorized (HTTP 401): ${safeMsg}`, baseOpts);
  }
  if (httpStatus === 403) {
    return new EligibilityError(`SIWC admission forbidden (HTTP 403): ${safeMsg}`, {
      ...baseOpts,
      code: errorCode ?? 'admission_forbidden',
    });
  }
  if (httpStatus === 429) {
    return new QuotaExceededError(`SIWC rate/quota limit reached (HTTP 429): ${safeMsg}`, {
      ...baseOpts,
      details: { manageUrl: 'https://chatgpt.com/settings/usage' },
    });
  }
  if (httpStatus === 503) {
    return new TransientNetworkError(`SIWC service unavailable (HTTP 503): ${safeMsg}`, {
      ...baseOpts,
      retryable: true,
    });
  }
  return new ProviderError(safeMsg, baseOpts);
}

/**
 * Validate Responses API payload against documented SIWC preview requirements.
 * @param {Record<string, any>} body
 */
export function validateResponsesRequestBody(body) {
  if (!body || typeof body !== 'object') {
    throw new UnsupportedCapabilityError('Responses request body must be an object.', {
      provider: 'chatgpt',
    });
  }
  if (!body.model || typeof body.model !== 'string') {
    throw new UnsupportedCapabilityError('Responses request requires a model slug discovered from /v1/models.', {
      provider: 'chatgpt',
      param: 'model',
    });
  }
  if (body.store !== false) {
    throw new UnsupportedCapabilityError('SIWC Responses requests must set store: false.', {
      provider: 'chatgpt',
      param: 'store',
    });
  }
  if (body.stream !== true) {
    throw new UnsupportedCapabilityError('SIWC Responses requests must set stream: true.', {
      provider: 'chatgpt',
      param: 'stream',
    });
  }
  if (!Array.isArray(body.input) || body.input.length === 0) {
    throw new UnsupportedCapabilityError('SIWC Responses requests require a non-empty input array.', {
      provider: 'chatgpt',
      param: 'input',
    });
  }
  for (const item of body.input) {
    if (item && typeof item === 'object' && item.role === 'system') {
      throw new UnsupportedCapabilityError(
        'Explicit role:"system" input items are rejected by SIWC preview; use instructions or role:"developer".',
        { provider: 'chatgpt', param: 'input' },
      );
    }
  }
  for (const field of UNSUPPORTED_RESPONSE_FIELDS) {
    if (field in body && body[field] !== undefined) {
      throw new UnsupportedCapabilityError(
        `Field "${field}" is unsupported by SIWC Responses preview and must be omitted.`,
        { provider: 'chatgpt', param: field },
      );
    }
  }
  if (Array.isArray(body.tools)) {
    for (const tool of body.tools) {
      if (tool && UNSUPPORTED_HOSTED_TOOL_TYPES.includes(tool.type)) {
        throw new UnsupportedCapabilityError(
          `Hosted tool type "${tool.type}" is unsupported by SIWC Responses preview.`,
          { provider: 'chatgpt', param: 'tools' },
        );
      }
    }
  }
}

/**
 * List available models for the signed-in ChatGPT account.
 * Filters visibility === "list" and preserves server ordering.
 * @param {string} accessToken
 * @param {object} [opts]
 */
export async function listModels(
  accessToken,
  { baseUrl = OPENAI_RESPONSES_RESOURCE, fetchImpl = fetch } = {},
) {
  const res = await fetchImpl(`${baseUrl}/models`, {
    method: 'GET',
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  const requestId = res.headers?.get?.('x-request-id') ?? null;

  let body;
  try {
    body = await res.json();
  } catch {
    body = null;
  }

  if (!res.ok) {
    throw mapSiwcError({
      httpStatus: res.status,
      errorCode: body?.error?.code,
      param: body?.error?.param,
      message: body?.error?.message ?? body?.detail ?? `Model list failed (HTTP ${res.status})`,
      requestId,
    });
  }

  const rawModels = Array.isArray(body?.models)
    ? body.models
    : Array.isArray(body?.data)
      ? body.data
      : [];

  return rawModels
    .filter((m) => m && m.visibility === 'list')
    .map((m) => ({
      slug: m.slug ?? m.id,
      displayName: m.display_name ?? m.slug ?? m.id,
    }))
    .filter((m) => typeof m.slug === 'string' && m.slug.length > 0);
}

/**
 * Stream a Responses API request using an authorized ChatGPT OAuth access token.
 * Succeeds ONLY when `response.completed` is observed on the SSE stream.
 * @param {object} params
 */
export async function streamResponses({
  accessToken,
  model,
  instructions,
  input,
  tools,
  baseUrl = OPENAI_RESPONSES_RESOURCE,
  onEvent,
  abortSignal,
  fetchImpl = fetch,
}) {
  const payload = {
    model,
    input,
    store: false,
    stream: true,
    ...(instructions ? { instructions } : {}),
    ...(Array.isArray(tools) && tools.length > 0 ? { tools } : {}),
  };
  validateResponsesRequestBody(payload);

  let res;
  try {
    res = await fetchImpl(`${baseUrl}/responses`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
      },
      body: JSON.stringify(payload),
      signal: abortSignal,
    });
  } catch (err) {
    if (abortSignal?.aborted || err?.name === 'AbortError') {
      throw new CancellationError('ChatGPT streaming request was canceled.', {
        provider: 'chatgpt',
        cause: err,
      });
    }
    throw new TransientNetworkError(`Network error calling Responses API: ${redactSensitiveText(err.message)}`, {
      provider: 'chatgpt',
      cause: err,
    });
  }

  const requestId = res.headers?.get?.('x-request-id') ?? null;

  if (!res.ok) {
    let errBody = null;
    const rawText = await res.text();
    try {
      errBody = JSON.parse(rawText);
    } catch {
      errBody = null;
    }
    throw mapSiwcError({
      httpStatus: res.status,
      errorCode: errBody?.error?.code,
      param: errBody?.error?.param,
      message: errBody?.error?.message ?? errBody?.detail ?? rawText,
      requestId,
    });
  }

  if (!res.body) {
    throw new ProviderError('Responses API returned empty stream body.', {
      provider: 'chatgpt',
      code: 'empty_stream',
      requestId,
    });
  }

  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let fullText = '';
  let completed = false;
  let usage = null;
  let responseId = null;

  const processEventBlock = (block) => {
    const lines = block.split(/\r?\n/);
    const dataLines = [];
    for (const line of lines) {
      if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trimStart());
      }
    }
    if (dataLines.length === 0) return;
    const rawData = dataLines.join('\n').trim();
    if (!rawData || rawData === '[DONE]') return;

    let evt;
    try {
      evt = JSON.parse(rawData);
    } catch {
      onEvent?.({ type: 'warning', payload: { message: 'Skipped malformed SSE JSON event.' } });
      return;
    }

    if (evt.type === 'response.output_text.delta' && typeof evt.delta === 'string') {
      fullText += evt.delta;
      onEvent?.({ type: 'message_delta', payload: { delta: evt.delta } });
      return;
    }

    if (evt.type === 'response.failed') {
      const errObj = evt.response?.error ?? evt.error ?? {};
      throw mapSiwcError({
        httpStatus: errObj.code === 'subscription_sharing_usage_limit_exceeded' ? 429 : 500,
        errorCode: errObj.code ?? 'response_failed',
        param: errObj.param ?? null,
        message: errObj.message ?? 'Responses stream emitted response.failed.',
        requestId,
      });
    }

    if (evt.type === 'response.incomplete') {
      const reason = evt.response?.incomplete_details?.reason ?? 'incomplete';
      throw new ProviderError(`Responses stream ended incomplete (${reason}).`, {
        provider: 'chatgpt',
        code: 'response_incomplete',
        requestId,
        details: { reason },
      });
    }

    if (evt.type === 'error') {
      const errObj = evt.error ?? evt;
      throw mapSiwcError({
        httpStatus: null,
        errorCode: errObj.code ?? 'stream_error',
        param: errObj.param ?? null,
        message: errObj.message ?? 'Responses stream emitted error event.',
        requestId,
      });
    }

    if (evt.type === 'response.completed') {
      completed = true;
      responseId = evt.response?.id ?? null;
      if (evt.response?.usage && typeof evt.response.usage === 'object') {
        usage = {
          inputTokens: evt.response.usage.input_tokens,
          outputTokens: evt.response.usage.output_tokens,
          totalTokens: evt.response.usage.total_tokens,
        };
      }
    }
  };

  try {
    for await (const chunk of res.body) {
      if (abortSignal?.aborted) {
        throw new CancellationError('ChatGPT streaming request was canceled.', {
          provider: 'chatgpt',
        });
      }
      buffer += decoder.decode(chunk, { stream: true });
      const blocks = buffer.split(/\r?\n\r?\n/);
      buffer = blocks.pop() ?? '';
      for (const block of blocks) {
        if (block.trim().length > 0) {
          processEventBlock(block);
        }
      }
    }
    buffer += decoder.decode();
    if (buffer.trim().length > 0) {
      processEventBlock(buffer);
    }
  } catch (err) {
    if (err instanceof ProviderError) throw err;
    if (abortSignal?.aborted || err?.name === 'AbortError') {
      throw new CancellationError('ChatGPT streaming request was canceled.', {
        provider: 'chatgpt',
        cause: err,
      });
    }
    throw new TransientNetworkError(
      `Interrupted Responses API stream: ${redactSensitiveText(err.message)}`,
      { provider: 'chatgpt', requestId, cause: err },
    );
  }

  if (!completed) {
    throw new ProviderError('Responses stream ended before response.completed terminal event.', {
      provider: 'chatgpt',
      code: 'stream_missing_completed',
      requestId,
    });
  }

  return {
    text: fullText,
    completed: true,
    responseId,
    requestId,
    usage,
  };
}
