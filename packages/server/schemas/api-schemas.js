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
    'APPLICATION_ERROR',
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
