import path from 'node:path';
import { z } from 'zod';
import { WorkspaceBoundaryError } from '../errors.js';
import { isSecretPath, resolvePathInWorkspace } from '../security/workspace-guard.js';

export const TASK_CONTRACT_VERSION = 1;

export const VerificationSpecSchema = z.object({
  type: z.enum(['test', 'lint', 'build', 'custom']),
  commandId: z.string().min(1),
  targetFile: z.string().min(1).optional(),
  required: z.boolean().default(true),
});

export const TaskSpecSchema = z.object({
  schemaVersion: z.literal(TASK_CONTRACT_VERSION),
  taskId: z.string().min(1).regex(/^[a-zA-Z0-9._-]+$/),
  projectId: z.string().min(1),
  planRevision: z.number().int().positive(),
  phaseId: z.string().min(1),
  title: z.string().min(1),
  objective: z.string().min(1),
  allowedPaths: z.array(z.string().min(1)).min(1),
  forbiddenPaths: z.array(z.string().min(1)).default(['.env', '.git/', 'outside workspace']),
  dependencies: z.array(z.string().min(1)).default([]),
  acceptanceCriteria: z.array(z.string().min(1)).min(1),
  verification: z.array(VerificationSpecSchema).default([]),
  requiresApproval: z.boolean().default(false),
  maxCorrections: z.number().int().min(0).max(5).default(3),
  maxTurns: z.number().int().min(1).max(50).default(10),
  timeoutMs: z.number().int().min(5_000).max(1_800_000).default(180_000),
});

export const TaskResultSchema = z.object({
  schemaVersion: z.literal(TASK_CONTRACT_VERSION),
  taskId: z.string().min(1),
  runId: z.string().min(1),
  attempt: z.number().int().positive(),
  status: z.enum(['completed', 'failed', 'canceled', 'timeout', 'soft_denied', 'interrupted', 'blocked']),
  summary: z.string(),
  claimedChangedFiles: z.array(z.string()).default([]),
  actualChangedFiles: z.array(z.string()).default([]),
  actualDiffRef: z.string().nullable().default(null),
  commandsExecuted: z.array(z.string()).default([]),
  testEvidenceRefs: z.array(z.string()).default([]),
  artifacts: z.array(z.string()).default([]),
  blockers: z.array(z.string()).default([]),
  providerSessionId: z.string().nullable().default(null),
  startedAt: z.string().min(1),
  completedAt: z.string().min(1),
  error: z.record(z.string(), z.unknown()).nullable().default(null),
});

export const ReviewFindingSchema = z.object({
  severity: z.enum(['error', 'warning', 'suggestion']),
  criterion: z.string().min(1),
  path: z.string().min(1),
  location: z.string().optional(),
  evidence: z.string().min(1),
  suggestedFix: z.string().min(1),
});

export const ReviewResultSchema = z
  .object({
    schemaVersion: z.literal(TASK_CONTRACT_VERSION),
    taskId: z.string().min(1),
    runId: z.string().min(1),
    attempt: z.number().int().positive(),
    reviewerProvider: z.string().min(1),
    verdict: z.enum(['PASS', 'CHANGES_REQUIRED', 'BLOCKED']),
    summary: z.string().min(1),
    findings: z.array(ReviewFindingSchema).default([]),
    missingEvidence: z.array(z.string()).default([]),
    correctionPrompt: z.string().nullable().default(null),
    nextAction: z.enum(['advance', 'correct', 'block']),
    reviewedAt: z.string().min(1),
  })
  .superRefine((val, ctx) => {
    if (
      val.verdict === 'CHANGES_REQUIRED' &&
      (!val.correctionPrompt || val.correctionPrompt.trim().length === 0) &&
      val.findings.length === 0
    ) {
      ctx.addIssue({
        code: 'custom',
        message: 'CHANGES_REQUIRED verdict requires non-empty correctionPrompt or at least one finding.',
        path: ['correctionPrompt'],
      });
    }
    if (val.verdict === 'PASS' && val.missingEvidence.length > 0) {
      ctx.addIssue({
        code: 'custom',
        message: 'PASS verdict is forbidden when missingEvidence is non-empty.',
        path: ['missingEvidence'],
      });
    }
  });

export const AgentMessageSchema = z.object({
  schemaVersion: z.literal(TASK_CONTRACT_VERSION),
  messageId: z.string().min(1),
  projectId: z.string().min(1),
  taskId: z.string().min(1),
  runId: z.string().min(1),
  from: z.string().min(1),
  to: z.string().min(1),
  kind: z.enum([
    'task_assignment',
    'task_result',
    'review_request',
    'review_result',
    'correction_request',
    'blocker',
    'status',
  ]),
  content: z.string(),
  structuredPayload: z.record(z.string(), z.unknown()).nullable().default(null),
  timestamp: z.string().min(1),
});

export const RunEventSchema = z.object({
  schemaVersion: z.literal(TASK_CONTRACT_VERSION),
  eventId: z.string().min(1),
  projectId: z.string().min(1),
  taskId: z.string().min(1),
  runId: z.string().min(1),
  source: z.string().min(1),
  type: z.string().min(1),
  timestamp: z.string().min(1),
  payload: z.record(z.string(), z.unknown()),
});

export const VerificationResultSchema = z.object({
  schemaVersion: z.literal(TASK_CONTRACT_VERSION),
  verificationId: z.string().min(1),
  taskId: z.string().min(1),
  runId: z.string().min(1),
  commandId: z.string().min(1),
  commandDisplay: z.string().min(1),
  cwd: z.string().min(1),
  exitCode: z.number().int().nullable(),
  passed: z.boolean(),
  timedOut: z.boolean().default(false),
  durationMs: z.number().nonnegative(),
  stdoutExcerpt: z.string(),
  stderrExcerpt: z.string(),
  verifiedAt: z.string().min(1),
});

export const ProjectRunStateSchema = z.object({
  schemaVersion: z.literal(TASK_CONTRACT_VERSION),
  projectId: z.string().min(1),
  workspaceRoot: z.string().min(1),
  activeSupervisor: z.string().min(1),
  developerProvider: z.string().min(1),
  status: z.enum([
    'DRAFT',
    'READY',
    'TASK_QUEUED',
    'PRECHECK',
    'IMPLEMENTING',
    'EVIDENCE_CAPTURE',
    'VERIFYING',
    'REVIEWING',
    'CORRECTION_REQUIRED',
    'TASK_VERIFIED',
    'PROJECT_COMPLETE',
    'PAUSED',
    'BLOCKED',
    'FAILED',
    'CANCELING',
    'CANCELED',
  ]),
  currentTaskId: z.string().nullable().default(null),
  activeRunId: z.string().nullable().default(null),
  completedTaskIds: z.array(z.string()).default([]),
  taskStates: z.record(z.string(), z.record(z.string(), z.unknown())).default({}),
  recoveryRequired: z.boolean().default(false),
  updatedAt: z.string().min(1),
});

/**
 * Validate that every allowedPaths entry in a TaskSpec is a safe relative path
 * inside workspaceRoot and not flagged as a sensitive/secret path.
 * @param {z.infer<typeof TaskSpecSchema>} taskSpec
 * @param {string} workspaceRoot
 */
export function validateTaskSpecScope(taskSpec, workspaceRoot) {
  const parsed = TaskSpecSchema.parse(taskSpec);
  for (const rawAllowed of parsed.allowedPaths) {
    if (path.isAbsolute(rawAllowed)) {
      throw new WorkspaceBoundaryError(
        `TaskSpec allowedPaths must be relative, not absolute: "${rawAllowed}"`,
      );
    }
    const cleanRel = rawAllowed.replace(/\\/g, '/').replace(/\/+$/, '');
    if (!cleanRel || cleanRel === '.' || cleanRel.includes('..')) {
      throw new WorkspaceBoundaryError(
        `TaskSpec allowedPaths entry is too broad or traverses outside scope: "${rawAllowed}"`,
      );
    }
    if (isSecretPath(cleanRel)) {
      throw new WorkspaceBoundaryError(
        `TaskSpec allowedPaths cannot include sensitive/secret path: "${rawAllowed}"`,
      );
    }
    resolvePathInWorkspace(workspaceRoot, cleanRel);
  }
  return parsed;
}
