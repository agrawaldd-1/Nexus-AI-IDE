import { NORMALIZED_EVENT_TYPES } from '../../shared/contracts/provider-adapter.js';
import { createNormalizedEvent } from '../../shared/schemas/events.js';
import { redactSensitiveText } from '../../shared/security/redaction.js';

const SOFT_DENY_PATTERNS = [
  /soft[- ]den(y|ied)/i,
  /permission(?:s)?\s+(?:denied|required|blocked)/i,
  /requires?\s+(?:explicit\s+)?approval/i,
  /denied\s+by\s+(?:policy|permission|rule|settings)/i,
  /cannot\s+prompt\s+in\s+headless/i,
  /add\s+.*?permissions\.allow/i,
  /blocked\s+by\s+deny\s+rule/i,
  /not\s+allowed\s+to\s+(?:run|execute|write|edit|access)/i,
];

const QUOTA_ERROR_PATTERNS = [
  /quota\s+(?:exceeded|exhausted|limit)/i,
  /rate\s+limit/i,
  /resource_exhausted/i,
  /usage\s+limit\s+reached/i,
];

const AUTH_ERROR_PATTERNS = [
  /authentication\s+required/i,
  /not\s+signed\s+in/i,
  /unauthenticated/i,
  /please\s+log\s*in/i,
];

/**
 * Determine whether text indicates a permission soft-denial.
 * @param {string} text
 * @returns {boolean}
 */
export function isSoftDenyText(text) {
  if (typeof text !== 'string' || text.length === 0) return false;
  return SOFT_DENY_PATTERNS.some((re) => re.test(text));
}

export function isQuotaErrorText(text) {
  if (typeof text !== 'string' || text.length === 0) return false;
  return QUOTA_ERROR_PATTERNS.some((re) => re.test(text));
}

export function isAuthErrorText(text) {
  if (typeof text !== 'string' || text.length === 0) return false;
  return AUTH_ERROR_PATTERNS.some((re) => re.test(text));
}

function sanitizeToolInfo(info) {
  if (!info || typeof info !== 'object') return null;
  const out = {
    name: typeof info.name === 'string' ? info.name : undefined,
    parameters:
      info.parameters && typeof info.parameters === 'object'
        ? JSON.parse(redactSensitiveText(JSON.stringify(info.parameters)))
        : undefined,
    output: typeof info.output === 'string' ? redactSensitiveText(info.output.slice(0, 4000)) : undefined,
  };
  if (info.error && typeof info.error === 'object') {
    out.error = {
      type: typeof info.error.type === 'string' ? info.error.type : 'unknown',
      message: redactSensitiveText(String(info.error.message ?? '')),
    };
  }
  return out;
}

/**
 * Incremental NDJSON stream parser for `agy --output-format stream-json`.
 * Retains an allowlisted subset of event fields, handles partial chunks and
 * malformed JSON gracefully, and detects soft-denials in tool errors and stderr.
 * @param {object} opts
 * @param {string} [opts.projectId]
 * @param {string} [opts.taskId]
 * @param {string} [opts.runId]
 * @param {Function} [opts.onEvent]
 */
export function createAgyStreamParser(opts = {}) {
  const projectId = opts.projectId ?? 'poc-project';
  const taskId = opts.taskId ?? 'poc-task';
  const runId = opts.runId ?? 'poc-run';
  const onEvent = opts.onEvent;

  let stdoutBuffer = '';
  let stderrBuffer = '';

  const state = {
    conversationId: null,
    init: null,
    result: null,
    textChunks: [],
    warnings: [],
    malformedLineCount: 0,
    softDenied: false,
    softDenyReasons: [],
    quotaExhausted: false,
    authRequired: false,
    toolCalls: [],
  };

  const emit = (type, payload = {}) => {
    onEvent?.(
      createNormalizedEvent({
        projectId,
        taskId,
        runId,
        source: 'antigravity',
        type,
        payload,
      }),
    );
  };

  const recordSoftDeny = (reason) => {
    const safeReason = redactSensitiveText(String(reason).trim()).slice(0, 500);
    if (!safeReason) return;
    state.softDenied = true;
    if (!state.softDenyReasons.includes(safeReason)) {
      state.softDenyReasons.push(safeReason);
      emit(NORMALIZED_EVENT_TYPES.APPROVAL_REQUIRED, {
        reason: safeReason,
        mode: 'soft_deny',
      });
    }
  };

  const handleStdoutLine = (rawLine) => {
    const line = rawLine.trim();
    if (!line) return;

    let obj;
    try {
      obj = JSON.parse(line);
    } catch {
      state.malformedLineCount += 1;
      const msg = `Malformed NDJSON line ignored (${line.slice(0, 120)})`;
      state.warnings.push(redactSensitiveText(msg));
      emit(NORMALIZED_EVENT_TYPES.WARNING, {
        kind: 'malformed_json',
        message: redactSensitiveText(msg),
      });
      return;
    }

    if (!obj || typeof obj !== 'object' || typeof obj.event !== 'string') {
      state.malformedLineCount += 1;
      const msg = 'Stream JSON object missing string "event" field.';
      state.warnings.push(msg);
      emit(NORMALIZED_EVENT_TYPES.WARNING, { kind: 'invalid_envelope', message: msg });
      return;
    }

    if (obj.event === 'init') {
      const initPayload = obj.init && typeof obj.init === 'object' ? obj.init : {};
      state.conversationId = obj.conversation_id ?? initPayload.conversation_id ?? state.conversationId;
      state.init = {
        cwd: typeof initPayload.cwd === 'string' ? initPayload.cwd : null,
        tools: Array.isArray(initPayload.tools) ? initPayload.tools.filter((t) => typeof t === 'string') : [],
        permission_mode: typeof initPayload.permission_mode === 'string' ? initPayload.permission_mode : null,
        model: typeof initPayload.model === 'string' ? initPayload.model : null,
        agent: typeof initPayload.agent === 'string' ? initPayload.agent : null,
      };
      emit(NORMALIZED_EVENT_TYPES.TURN_STARTED, {
        conversationId: state.conversationId,
        permissionMode: state.init.permission_mode,
        model: state.init.model,
        toolCount: state.init.tools.length,
      });
      return;
    }

    if (obj.event === 'step_update') {
      const step = obj.step_update && typeof obj.step_update === 'object' ? obj.step_update : {};
      if (step.conversation_id) state.conversationId = step.conversation_id;

      if (typeof step.text_delta === 'string' && step.text_delta.length > 0) {
        state.textChunks.push(step.text_delta);
        emit(NORMALIZED_EVENT_TYPES.MESSAGE_DELTA, {
          delta: redactSensitiveText(step.text_delta),
          stepIndex: typeof step.step_index === 'number' ? step.step_index : null,
        });
      }

      if (step.step_type === 'tool') {
        const cleanToolInfo = sanitizeToolInfo(step.tool_info);
        if (step.state === 'ACTIVE') {
          emit(NORMALIZED_EVENT_TYPES.TOOL_STARTED, {
            stepIndex: step.step_index ?? null,
            toolName: step.tool_name ?? cleanToolInfo?.name ?? 'unknown',
          });
        } else if (step.state === 'DONE') {
          state.toolCalls.push({
            stepIndex: step.step_index ?? null,
            toolName: step.tool_name ?? cleanToolInfo?.name ?? 'unknown',
            durationSeconds: typeof step.duration_seconds === 'number' ? step.duration_seconds : null,
            error: cleanToolInfo?.error ?? null,
          });
          emit(NORMALIZED_EVENT_TYPES.TOOL_COMPLETED, {
            stepIndex: step.step_index ?? null,
            toolName: step.tool_name ?? cleanToolInfo?.name ?? 'unknown',
            durationSeconds: typeof step.duration_seconds === 'number' ? step.duration_seconds : null,
            toolInfo: cleanToolInfo,
          });
        }

        const errMsg = cleanToolInfo?.error?.message ?? '';
        const errType = cleanToolInfo?.error?.type ?? '';
        if (isSoftDenyText(`${errType} ${errMsg}`)) {
          recordSoftDeny(`${step.tool_name ?? 'tool'}: ${errMsg || errType}`);
        }
      }
      return;
    }

    if (obj.event === 'result') {
      const res = obj.result && typeof obj.result === 'object' ? obj.result : {};
      if (res.conversation_id) state.conversationId = res.conversation_id;
      const cleanError = typeof res.error === 'string' ? redactSensitiveText(res.error) : null;

      if (cleanError) {
        if (isSoftDenyText(cleanError)) recordSoftDeny(cleanError);
        if (isQuotaErrorText(cleanError)) state.quotaExhausted = true;
        if (isAuthErrorText(cleanError)) state.authRequired = true;
      }

      state.result = {
        conversation_id: state.conversationId,
        status: typeof res.status === 'string' ? res.status : 'INVALID',
        response: typeof res.response === 'string' ? res.response : '',
        error: cleanError,
        duration_seconds: typeof res.duration_seconds === 'number' ? res.duration_seconds : null,
        num_turns: typeof res.num_turns === 'number' ? res.num_turns : null,
        structured_output: res.structured_output ?? null,
        usage:
          res.usage && typeof res.usage === 'object'
            ? {
                inputTokens: Number(res.usage.input_tokens ?? 0),
                outputTokens: Number(res.usage.output_tokens ?? 0),
                thinkingTokens: Number(res.usage.thinking_tokens ?? 0),
                cacheReadTokens: Number(res.usage.cache_read_tokens ?? 0),
                totalTokens: Number(res.usage.total_tokens ?? 0),
              }
            : null,
      };
      if (state.result.usage) {
        emit(NORMALIZED_EVENT_TYPES.USAGE_UPDATE, {
          status: 'available',
          provider: 'antigravity',
          source: 'cli_stream_json_result',
          tokens: state.result.usage,
          observedAt: new Date().toISOString(),
        });
      }
      return;
    }

    // Unknown event types are preserved gracefully as warnings.
    emit(NORMALIZED_EVENT_TYPES.WARNING, {
      kind: 'unknown_event',
      message: `Ignored unknown stream-json event "${obj.event}".`,
    });
  };

  const handleStderrLine = (rawLine) => {
    const line = rawLine.trim();
    if (!line) return;
    const safeLine = redactSensitiveText(line);
    if (isSoftDenyText(safeLine)) {
      recordSoftDeny(safeLine);
    } else if (isQuotaErrorText(safeLine)) {
      state.quotaExhausted = true;
      state.warnings.push(safeLine);
    } else if (isAuthErrorText(safeLine)) {
      state.authRequired = true;
      state.warnings.push(safeLine);
    }
  };

  return {
    pushStdout(chunk) {
      stdoutBuffer += String(chunk);
      const lines = stdoutBuffer.split(/\r?\n/);
      stdoutBuffer = lines.pop() ?? '';
      for (const line of lines) handleStdoutLine(line);
    },
    pushStderr(chunk) {
      stderrBuffer += String(chunk);
      const lines = stderrBuffer.split(/\r?\n/);
      stderrBuffer = lines.pop() ?? '';
      for (const line of lines) handleStderrLine(line);
    },
    flush() {
      if (stdoutBuffer.trim().length > 0) {
        handleStdoutLine(stdoutBuffer);
        stdoutBuffer = '';
      }
      if (stderrBuffer.trim().length > 0) {
        handleStderrLine(stderrBuffer);
        stderrBuffer = '';
      }
    },
    getState() {
      const text =
        state.result?.response && state.result.response.length > 0
          ? state.result.response
          : state.textChunks.join('');
      return {
        ...state,
        text,
      };
    },
  };
}
