import { z } from 'zod';

export const SettingsPatchSchema = z
  .object({
    theme: z.enum(['dark', 'light']).optional(),
    defaultSupervisor: z.enum(['chatgpt', 'gemini', 'claude']).optional(),
    fontSize: z.number().int().min(11).max(22).optional(),
    tabSize: z.number().int().min(2).max(8).optional(),
    wordWrap: z.enum(['off', 'on']).optional(),
    autosave: z.boolean().optional(),
    compactMode: z.boolean().optional(),
    showRightPanel: z.boolean().optional(),
    explorerWidth: z.number().int().min(180).max(480).optional(),
  })
  .strict();

export const SseEventEnvelopeSchema = z.object({
  eventId: z.string().min(1),
  timestamp: z.string().min(1),
  type: z.enum([
    'APP_READY',
    'PROVIDER_STATUS_CHANGED',
    'SETTINGS_UPDATED',
    'WORKSPACE_FILES_CHANGED',
    'CHAT_RUN_STARTED',
    'CHAT_MESSAGE_DELTA',
    'CHAT_MESSAGE_COMPLETED',
    'CHAT_RUN_CANCELED',
    'CHAT_RUN_FAILED',
    'MOCK_RUN_STARTED',
    'MOCK_TASK_ASSIGNED',
    'MOCK_TASK_COMPLETED',
    'MOCK_REVIEW_COMPLETED',
    'MOCK_RUN_COMPLETED',
    'TASK_PROPOSED',
    'APPROVAL_REQUIRED',
    'APPROVAL_RESOLVED',
    'TASK_QUEUED',
    'DEVELOPER_STARTED',
    'PROVIDER_TEXT_DELTA',
    'TOOL_ACTIVITY_SUMMARY',
    'FILE_CHANGE_OBSERVED',
    'PROVIDER_WARNING',
    'DEVELOPER_COMPLETED',
    'VERIFICATION_STARTED',
    'VERIFICATION_COMPLETED',
    'SUPERVISOR_REVIEW_STARTED',
    'SUPERVISOR_REVIEW_COMPLETED',
    'CORRECTION_REQUESTED',
    'TASK_VERIFIED',
    'RUN_BLOCKED',
    'RUN_FAILED',
    'CANCELLATION_REQUESTED',
    'CANCELLATION_VERIFIED',
    'PROJECT_RUN_COMPLETED',
    'APPLICATION_ERROR',
    'PLAN_PROPOSAL',
    'TASK_ASSIGNMENT',
    'IMPLEMENTATION_STARTED',
    'IMPLEMENTATION_RESULT',
    'EVIDENCE_REPORT',
    'VERIFICATION_REQUEST',
    'VERIFICATION_RESULT',
    'REVIEW_REQUEST',
    'REVIEW_RESULT',
    'CORRECTION_REQUEST',
    'TASK_COMPLETED',
    'NEXT_TASK_PROPOSAL',
    'PHASE_GATE',
    'RUN_CANCELED',
    'TERMINAL_OUTPUT',
    'TERMINAL_EXITED',
    'PROCESS_UPDATED',
  ]),
  schemaVersion: z.literal(1),
  payload: z.record(z.string(), z.unknown()),
});

export const CreateConversationSchema = z.object({
  workspaceId: z.string().nullable().optional(),
  title: z.string().min(1).max(140).optional(),
  providerId: z.enum(['chatgpt', 'gemini', 'claude', 'mock']).default('chatgpt'),
  modelId: z.string().nullable().optional(),
});

export const UpdateConversationSchema = z
  .object({
    title: z.string().min(1).max(140).optional(),
    providerId: z.enum(['chatgpt', 'gemini', 'claude', 'mock']).optional(),
    modelId: z.string().nullable().optional(),
  })
  .strict();

export const SendMessageSchema = z.object({
  text: z.string().min(1).max(32_000),
  selectedFiles: z.array(z.string().min(1)).max(20).optional(),
  activeSnippet: z
    .object({
      path: z.string().optional(),
      text: z.string().max(16_000),
    })
    .nullable()
    .optional(),
  includeGitDiff: z.boolean().optional(),
  imageAttachments: z
    .array(
      z.object({
        name: z.string().min(1),
        mimeType: z.string().min(1),
        base64Data: z.string().optional(),
        workspaceRelPath: z.string().optional(),
        sizeBytes: z.number().nonnegative().optional(),
      }),
    )
    .max(4)
    .optional(),
});

export const ProposeTaskSchema = z.object({
  workspaceId: z.string().min(1),
  workspacePath: z.string().min(1).optional(),
  title: z.string().min(3).max(160),
  objective: z.string().min(5).max(4000),
  allowedPaths: z.array(z.string().min(1)).min(1).max(30).default(['.']),
  forbiddenPaths: z.array(z.string().min(1)).max(20).default(['.env', '.git/', 'outside workspace']),
  acceptanceCriteria: z.array(z.string().min(1)).min(1).max(20).default(['Implementation matches objective']),
  verification: z
    .array(
      z.object({
        type: z.enum(['test', 'syntax', 'lint']).default('test'),
        commandId: z.enum(['node-test', 'node-test-file', 'node-syntax-check']),
        targetFile: z.string().optional(),
        required: z.boolean().default(true),
      }),
    )
    .max(10)
    .default([{ type: 'test', commandId: 'node-test', required: true }]),
  dependencies: z.array(z.string()).max(20).default([]),
  relevantContext: z.string().max(8000).optional(),
  maxCorrections: z.number().int().min(0).max(3).default(3),
});

export const StartTaskSchema = z.object({
  approvalId: z.string().min(1),
  workspaceId: z.string().min(1),
  supervisorId: z.enum(['chatgpt', 'gemini', 'claude']).default('chatgpt'),
});

export const VerifyRunSchema = z.object({
  approvalId: z.string().min(1),
});
