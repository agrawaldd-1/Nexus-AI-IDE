import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  AgentMessageSchema,
  ProjectRunStateSchema,
  ReviewResultSchema,
  RunEventSchema,
  TASK_CONTRACT_VERSION,
  TaskResultSchema,
  TaskSpecSchema,
  validateTaskSpecScope,
  VerificationResultSchema,
} from '../../packages/shared/schemas/tasks.js';
import { WorkspaceBoundaryError } from '../../packages/shared/errors.js';

function makeValidTask(overrides = {}) {
  return {
    schemaVersion: TASK_CONTRACT_VERSION,
    taskId: 'phase-02-task-01',
    projectId: 'proj-1',
    planRevision: 1,
    phaseId: 'phase-02',
    title: 'Implement slugify utility',
    objective: 'Create src/slugify.js and tests',
    allowedPaths: ['src/', 'tests/'],
    forbiddenPaths: ['.env', '.git/'],
    dependencies: [],
    acceptanceCriteria: ['slugify returns lowercase hyphenated string'],
    verification: [{ type: 'test', commandId: 'node-test', required: true }],
    ...overrides,
  };
}

describe('Structured Task Contracts', () => {
  it('validates TaskSpec and rejects traversal, absolute, and secret allowedPaths', () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-task-schema-'));
    try {
      const ok = validateTaskSpecScope(makeValidTask(), ws);
      expect(ok.maxCorrections).toBe(3);

      expect(() => validateTaskSpecScope(makeValidTask({ allowedPaths: ['../escape/'] }), ws)).toThrow(
        WorkspaceBoundaryError,
      );
      expect(() => validateTaskSpecScope(makeValidTask({ allowedPaths: ['C:\\Windows\\'] }), ws)).toThrow(
        WorkspaceBoundaryError,
      );
      expect(() => validateTaskSpecScope(makeValidTask({ allowedPaths: ['.env.local'] }), ws)).toThrow(
        WorkspaceBoundaryError,
      );
      expect(() => TaskSpecSchema.parse(makeValidTask({ maxCorrections: 99 }))).toThrow();
      expect(() => TaskSpecSchema.parse(makeValidTask({ allowedPaths: [] }))).toThrow();
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  it('enforces ReviewResult verdict rules (PASS/CHANGES_REQUIRED/BLOCKED)', () => {
    const base = {
      schemaVersion: TASK_CONTRACT_VERSION,
      taskId: 't1',
      runId: 'r1',
      attempt: 1,
      reviewerProvider: 'chatgpt',
      summary: 'Review done',
      reviewedAt: new Date().toISOString(),
    };

    expect(
      ReviewResultSchema.parse({ ...base, verdict: 'PASS', nextAction: 'advance' }).verdict,
    ).toBe('PASS');
    expect(
      ReviewResultSchema.parse({ ...base, verdict: 'BLOCKED', nextAction: 'block' }).verdict,
    ).toBe('BLOCKED');
    expect(
      ReviewResultSchema.parse({
        ...base,
        verdict: 'CHANGES_REQUIRED',
        correctionPrompt: 'Fix diacritic folding',
        nextAction: 'correct',
      }).verdict,
    ).toBe('CHANGES_REQUIRED');

    // CHANGES_REQUIRED without correctionPrompt or findings is rejected.
    expect(() =>
      ReviewResultSchema.parse({
        ...base,
        verdict: 'CHANGES_REQUIRED',
        correctionPrompt: null,
        findings: [],
        nextAction: 'correct',
      }),
    ).toThrow();

    // PASS with missingEvidence is rejected.
    expect(() =>
      ReviewResultSchema.parse({
        ...base,
        verdict: 'PASS',
        missingEvidence: ['missing unit test output'],
        nextAction: 'advance',
      }),
    ).toThrow();
  });

  it('validates TaskResult, AgentMessage, RunEvent, VerificationResult, and ProjectRunState', () => {
    const now = new Date().toISOString();
    expect(
      TaskResultSchema.parse({
        schemaVersion: TASK_CONTRACT_VERSION,
        taskId: 't1',
        runId: 'r1',
        attempt: 1,
        status: 'completed',
        summary: 'Implemented helper',
        startedAt: now,
        completedAt: now,
      }).status,
    ).toBe('completed');

    expect(
      AgentMessageSchema.parse({
        schemaVersion: TASK_CONTRACT_VERSION,
        messageId: 'm1',
        projectId: 'p1',
        taskId: 't1',
        runId: 'r1',
        from: 'chatgpt',
        to: 'antigravity',
        kind: 'task_assignment',
        content: 'Do task',
        timestamp: now,
      }).kind,
    ).toBe('task_assignment');

    expect(
      RunEventSchema.parse({
        schemaVersion: TASK_CONTRACT_VERSION,
        eventId: 'e1',
        projectId: 'p1',
        taskId: 't1',
        runId: 'r1',
        source: 'orchestrator',
        type: 'state_changed',
        timestamp: now,
        payload: { status: 'READY' },
      }).type,
    ).toBe('state_changed');

    expect(
      VerificationResultSchema.parse({
        schemaVersion: TASK_CONTRACT_VERSION,
        verificationId: 'v1',
        taskId: 't1',
        runId: 'r1',
        commandId: 'node-test',
        commandDisplay: 'node --test',
        cwd: 'C:\\ws',
        exitCode: 0,
        passed: true,
        durationMs: 120,
        stdoutExcerpt: 'ok',
        stderrExcerpt: '',
        verifiedAt: now,
      }).passed,
    ).toBe(true);

    expect(
      ProjectRunStateSchema.parse({
        schemaVersion: TASK_CONTRACT_VERSION,
        projectId: 'p1',
        workspaceRoot: 'C:\\ws',
        activeSupervisor: 'chatgpt',
        developerProvider: 'antigravity',
        status: 'READY',
        updatedAt: now,
      }).status,
    ).toBe('READY');
  });
});
