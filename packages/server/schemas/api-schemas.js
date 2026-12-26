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
