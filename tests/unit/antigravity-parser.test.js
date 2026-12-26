import { describe, expect, it } from 'vitest';
import { createAgyStreamParser } from '../../packages/providers/antigravity/stream-parser.js';
import { buildAgyArgs, buildEphemeralSettings } from '../../packages/providers/antigravity/process-runner.js';
import { assertProviderAdapter } from '../../packages/shared/contracts/provider-adapter.js';
import {
  createMockAntigravityAdapter,
  createMockChatGPTAdapter,
} from '../../packages/providers/mock/index.js';
import { ChatGPTAdapter } from '../../packages/providers/chatgpt/index.js';
import { AntigravityAdapter } from '../../packages/providers/antigravity/index.js';
import { ProviderError, QuotaExceededError } from '../../packages/shared/errors.js';
import { validateNormalizedEvent } from '../../packages/shared/schemas/events.js';

describe('Antigravity stream-json parser', () => {
  it('handles partial chunks, malformed JSON, unknown events, and valid result', () => {
    const events = [];
    const parser = createAgyStreamParser({
      onEvent: (evt) => {
        validateNormalizedEvent(evt);
        events.push(evt);
      },
    });

    parser.pushStdout('{"event":"init","conversation_id":"conv-1","init":{"cwd":"C:\\\\ws","tools":["read_file"],"permission_mode":"accept-edits"}}\n');
    parser.pushStdout('{bad-json-line\n');
    parser.pushStdout('{"event":"future_event","payload":{}}\n');
    // Split a valid line across two chunks
    const line = JSON.stringify({
      event: 'step_update',
      step_update: {
        conversation_id: 'conv-1',
        step_index: 1,
        state: 'DONE',
        step_type: 'agent_response',
        text_delta: 'Done!',
      },
    });
    parser.pushStdout(line.slice(0, 40));
    parser.pushStdout(`${line.slice(40)}\n`);
    parser.pushStdout(
      JSON.stringify({
        event: 'result',
        result: {
          conversation_id: 'conv-1',
          status: 'SUCCESS',
          response: 'Done!',
          duration_seconds: 1.2,
          num_turns: 1,
          usage: { input_tokens: 10, output_tokens: 5, thinking_tokens: 0, cache_read_tokens: 0, total_tokens: 15 },
        },
      }) + '\n',
    );
    parser.flush();

    const state = parser.getState();
    expect(state.conversationId).toBe('conv-1');
    expect(state.malformedLineCount).toBe(1);
    expect(state.text).toBe('Done!');
    expect(state.result.status).toBe('SUCCESS');
    expect(state.result.usage.totalTokens).toBe(15);
    expect(events.some((e) => e.type === 'warning')).toBe(true);
    expect(events.some((e) => e.type === 'message_delta')).toBe(true);
  });

  it('detects soft-denial from stderr and tool_info.error', () => {
    const events = [];
    const parser = createAgyStreamParser({ onEvent: (e) => events.push(e) });
    parser.pushStderr('Warning: action was soft-denied in headless mode. Add command(git) to permissions.allow\n');
    parser.pushStdout(
      JSON.stringify({
        event: 'step_update',
        step_update: {
          step_index: 2,
          state: 'DONE',
          step_type: 'tool',
          tool_name: 'run_command',
          tool_info: {
            name: 'run_command',
            error: { type: 'permission_denied', message: 'Command blocked by deny rule' },
          },
        },
      }) + '\n',
    );
    parser.flush();

    const state = parser.getState();
    expect(state.softDenied).toBe(true);
    expect(state.softDenyReasons.length).toBeGreaterThanOrEqual(2);
    expect(events.some((e) => e.type === 'approval_required')).toBe(true);
  });

  it('detects auth and quota errors from stderr/result', () => {
    const parser = createAgyStreamParser();
    parser.pushStderr('Error: authentication required\n');
    parser.pushStdout(
      JSON.stringify({
        event: 'result',
        result: { status: 'ERROR', error: 'quota exhausted for model group' },
      }) + '\n',
    );
    parser.flush();
    expect(parser.getState().authRequired).toBe(true);
    expect(parser.getState().quotaExhausted).toBe(true);
  });
});

describe('Antigravity ephemeral settings & argv builder', () => {
  it('enforces useG1Credits:false, sandbox on, non-workspace off, and rejects unsafe modes', () => {
    const settings = buildEphemeralSettings({ extraDenyRules: ['command(regex:echo.*)'] });
    expect(settings.useG1Credits).toBe(false);
    expect(settings.enableTerminalSandbox).toBe(true);
    expect(settings.allowNonWorkspaceAccess).toBe(false);
    expect(settings.toolPermission).toBe('proceed-in-sandbox');
    expect(settings.permissions.deny).toContain('command(regex:echo.*)');
    if (process.env.LOCALAPPDATA) {
      const expectedAuth = `${process.env.LOCALAPPDATA}\\NexusAIIDE\\poc-auth`;
      expect(settings.permissions.deny).toContain(`read_file(${expectedAuth})`);
      expect(settings.permissions.deny).toContain(`write_file(${expectedAuth})`);
    }
    expect(() => buildEphemeralSettings({ agentMode: 'auto' })).toThrow(ProviderError);
  });

  it('builds explicit argv without --dangerously-skip-permissions or --continue', () => {
    const args = buildAgyArgs({
      prompt: 'test prompt',
      settingsPath: 'C:\\Temp\\s.json',
      timeoutSec: 60,
      conversationId: 'conv-42',
    });
    expect(args).toContain('--sandbox');
    expect(args).toContain('--conversation');
    expect(args).toContain('conv-42');
    expect(args).not.toContain('--dangerously-skip-permissions');
    expect(args).not.toContain('--continue');
    expect(args).not.toContain('-c');
  });
});

describe('Unified Provider Adapter contract & deterministic mocks', () => {
  it('verifies all adapters implement ProviderAdapter v1', () => {
    expect(assertProviderAdapter(new ChatGPTAdapter({ storeDir: 'C:\\Temp\\unused' }), 'chatgpt')).toBe(true);
    expect(assertProviderAdapter(new AntigravityAdapter(), 'antigravity')).toBe(true);
    expect(assertProviderAdapter(createMockChatGPTAdapter(), 'mock-chatgpt')).toBe(true);
    expect(assertProviderAdapter(createMockAntigravityAdapter(), 'mock-agy')).toBe(true);
  });

  it('supports mock quota error, soft-deny, and abort cancellation', async () => {
    const quotaMock = createMockChatGPTAdapter({
      errorCode: 'subscription_sharing_usage_limit_exceeded',
    });
    await expect(quotaMock.sendTurn({ prompt: 'hi' })).rejects.toThrow(QuotaExceededError);

    const denyMock = createMockAntigravityAdapter({ softDenied: true, chunks: ['partial'] });
    const denyRes = await denyMock.sendTurn({ prompt: 'hi' });
    expect(denyRes.status).toBe('soft_denied');
    expect(denyRes.softDenied).toBe(true);

    const ac = new AbortController();
    ac.abort();
    const cancelMock = createMockAntigravityAdapter({ chunks: ['a', 'b'] });
    const cancelRes = await cancelMock.sendTurn({ prompt: 'hi' }, undefined, ac.signal);
    expect(cancelRes.status).toBe('canceled');
  });
});
