import { ProviderError } from '../../shared/errors.js';
import {
  ReviewResultSchema,
  TASK_CONTRACT_VERSION,
  TaskSpecSchema,
  validateTaskSpecScope,
} from '../../shared/schemas/tasks.js';
import { redactSensitiveText } from '../../shared/security/redaction.js';

/**
 * Extract a JSON object from raw text or a fenced ```json ... ``` block.
 * @param {string} text
 * @returns {Record<string, any>}
 */
export function extractJsonObject(text) {
  if (typeof text !== 'string' || text.trim().length === 0) {
    throw new ProviderError('Supervisor returned empty response where structured JSON was required.', {
      provider: 'supervisor',
      code: 'malformed_supervisor_response',
    });
  }

  const trimmed = text.trim();
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenceMatch ? fenceMatch[1].trim() : trimmed;

  try {
    const parsed = JSON.parse(candidate);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Expected a JSON object.');
    }
    return parsed;
  } catch (err) {
    // Fallback: extract outermost {...} object span.
    const firstBrace = trimmed.indexOf('{');
    const lastBrace = trimmed.lastIndexOf('}');
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      try {
        const sliced = JSON.parse(trimmed.slice(firstBrace, lastBrace + 1));
        if (sliced && typeof sliced === 'object' && !Array.isArray(sliced)) {
          return sliced;
        }
      } catch {
        // Fall through to structured error.
      }
    }
    throw new ProviderError(
      `Supervisor returned malformed JSON: ${redactSensitiveText(err.message)}`,
      {
        provider: 'supervisor',
        code: 'malformed_supervisor_response',
        cause: err,
      },
    );
  }
}

/**
 * Request a structured ReviewResult from the selected Supervisor based solely on
 * trustworthy local evidence and deterministic verification outputs.
 * @param {object} params
 */
export async function requestSupervisorReview({
  supervisorAdapter,
  taskSpec,
  evidenceBundle,
  verificationResults,
  attempt,
  model,
  projectId,
  runId,
  onEvent,
  abortSignal,
}) {
  const reviewerProvider = supervisorAdapter.capabilities().provider;

  const evidenceSummary = {
    taskId: taskSpec.taskId,
    title: taskSpec.title,
    objective: taskSpec.objective,
    acceptanceCriteria: taskSpec.acceptanceCriteria,
    allowedPaths: taskSpec.allowedPaths,
    attempt,
    actualChangedFiles: evidenceBundle.actualChangedFiles,
    trackedModifiedFiles: evidenceBundle.trackedModifiedFiles ?? [],
    untrackedNewFiles: evidenceBundle.untrackedNewFiles ?? [],
    outOfScopeChangedFiles: evidenceBundle.outOfScopeChangedFiles,
    excludedSensitiveFiles: evidenceBundle.excludedSensitiveFiles,
    gitStatus: evidenceBundle.gitStatus,
    gitDiff: evidenceBundle.gitDiff,
    fileSnippets: evidenceBundle.fileSnippets,
    verificationResults: verificationResults.map((v) => ({
      commandDisplay: v.commandDisplay,
      exitCode: v.exitCode,
      passed: v.passed,
      timedOut: v.timedOut,
      stdoutExcerpt: v.stdoutExcerpt.slice(0, 4000),
      stderrExcerpt: v.stderrExcerpt.slice(0, 2000),
    })),
  };

  const instructions = [
    'You are the Supervisor and Code Reviewer for Nexus AI IDE.',
    'Review the ACTUAL local workspace evidence and deterministic test outputs below.',
    'Do NOT trust claimed success if tests failed or acceptance criteria are unmet.',
    'Note: newly created untracked files are provided in full under fileSnippets and listed in untrackedNewFiles (they will not appear in gitDiff, which covers tracked file edits).',
    'Respond with STRICT JSON ONLY (no markdown prose outside JSON) matching this exact shape:',
    JSON.stringify({
      schemaVersion: TASK_CONTRACT_VERSION,
      taskId: taskSpec.taskId,
      runId,
      attempt,
      reviewerProvider,
      verdict: 'PASS | CHANGES_REQUIRED | BLOCKED',
      summary: 'concise evidence-backed summary',
      findings: [
        {
          severity: 'error | warning | suggestion',
          criterion: 'criterion name',
          path: 'relative/file.js',
          location: 'optional line/function',
          evidence: 'exact evidence from diff/tests',
          suggestedFix: 'concrete fix instruction',
        },
      ],
      missingEvidence: [],
      correctionPrompt: 'concrete instructions for Antigravity if CHANGES_REQUIRED, else null',
      nextAction: 'advance | correct | block',
      reviewedAt: new Date().toISOString(),
    }),
  ].join('\n');

  const prompt = `Review evidence for task ${taskSpec.taskId} (attempt ${attempt}):\n${JSON.stringify(evidenceSummary, null, 2)}`;

  const turn = await supervisorAdapter.sendTurn(
    {
      projectId,
      taskId: taskSpec.taskId,
      runId: `${runId}-review-${attempt}`,
      model,
      instructions,
      prompt,
    },
    onEvent,
    abortSignal,
  );

  if (turn.status !== 'completed') {
    throw new ProviderError(`Supervisor review turn did not complete (status=${turn.status}).`, {
      provider: reviewerProvider,
      code: `review_${turn.status}`,
      details: turn.error ?? undefined,
    });
  }

  const rawJson = extractJsonObject(turn.text);
  const normalized = {
    schemaVersion: TASK_CONTRACT_VERSION,
    reviewedAt: new Date().toISOString(),
    ...rawJson,
    // Enforce authoritative identifiers from control plane.
    taskId: taskSpec.taskId,
    runId,
    attempt,
    reviewerProvider,
  };

  try {
    return {
      review: ReviewResultSchema.parse(normalized),
      turn,
    };
  } catch (err) {
    throw new ProviderError(`Supervisor review JSON failed schema validation: ${redactSensitiveText(err.message)}`, {
      provider: reviewerProvider,
      code: 'malformed_supervisor_response',
      cause: err,
    });
  }
}

/**
 * Request the next bounded TaskSpec JSON from the selected Supervisor.
 * Validates both schema and workspace path scope.
 * @param {object} params
 */
export async function requestNextTaskSpec({
  supervisorAdapter,
  workspaceRoot,
  projectId,
  phaseId,
  planRevision,
  taskId,
  completedSummaries,
  nextGoal,
  allowedPaths,
  verification,
  dependencies,
  model,
  onEvent,
  abortSignal,
}) {
  const supervisorProvider = supervisorAdapter.capabilities().provider;

  const instructions = [
    'You are the Supervisor planner for Nexus AI IDE.',
    'Generate the next bounded TaskSpec JSON for Google Antigravity (the fixed Developer Agent).',
    'Respond with STRICT JSON ONLY matching this exact schema:',
    JSON.stringify({
      schemaVersion: TASK_CONTRACT_VERSION,
      taskId,
      projectId,
      planRevision,
      phaseId,
      title: 'short title',
      objective: 'clear bounded implementation objective',
      allowedPaths,
      forbiddenPaths: ['.env', '.git/', 'outside workspace'],
      dependencies,
      acceptanceCriteria: ['criterion 1', 'criterion 2'],
      verification,
      requiresApproval: false,
      maxCorrections: 3,
      maxTurns: 10,
      timeoutMs: 180000,
    }),
  ].join('\n');

  const prompt = JSON.stringify(
    {
      completedTasks: completedSummaries,
      nextGoal,
      requiredAllowedPaths: allowedPaths,
      requiredVerification: verification,
    },
    null,
    2,
  );

  const turn = await supervisorAdapter.sendTurn(
    {
      projectId,
      taskId,
      runId: `${taskId}-plan`,
      model,
      instructions,
      prompt,
    },
    onEvent,
    abortSignal,
  );

  if (turn.status !== 'completed') {
    throw new ProviderError(`Supervisor planning turn did not complete (status=${turn.status}).`, {
      provider: supervisorProvider,
      code: `plan_${turn.status}`,
      details: turn.error ?? undefined,
    });
  }

  const raw = extractJsonObject(turn.text);
  const candidate = {
    ...raw,
    schemaVersion: TASK_CONTRACT_VERSION,
    taskId,
    projectId,
    planRevision,
    phaseId,
    allowedPaths,
    dependencies,
    verification,
  };

  let parsed;
  try {
    parsed = TaskSpecSchema.parse(candidate);
  } catch (err) {
    throw new ProviderError(`Supervisor TaskSpec failed schema validation: ${redactSensitiveText(err.message)}`, {
      provider: supervisorProvider,
      code: 'malformed_supervisor_response',
      cause: err,
    });
  }

  return {
    taskSpec: validateTaskSpecScope(parsed, workspaceRoot),
    turn,
  };
}
