import crypto from 'node:crypto';
import { z } from 'zod';
import {
  CONNECTION_STATUS,
  NORMALIZED_EVENT_TYPES,
  PROVIDER_CONTRACT_VERSION,
  PROVIDER_ROLES,
} from '../contracts/provider-adapter.js';

export const ConnectionStatusSchema = z.enum(Object.values(CONNECTION_STATUS));
export const NormalizedEventTypeSchema = z.enum(Object.values(NORMALIZED_EVENT_TYPES));
export const ProviderRoleSchema = z.enum(Object.values(PROVIDER_ROLES));

export const CapabilitiesSchema = z.object({
  provider: z.string().min(1),
  contractVersion: z.literal(PROVIDER_CONTRACT_VERSION),
  isMock: z.boolean().default(false),
  roles: z.array(ProviderRoleSchema),
  streaming: z.boolean(),
  structuredOutputs: z.boolean(),
  readOnlyMode: z.boolean(),
  cancellation: z.enum(['native', 'process_tree', 'abort_controller', 'none']),
  quotaMetadata: z.enum(['available', 'partial', 'unknown']),
  approvalSupport: z.enum(['interactive', 'acp', 'soft_deny', 'nexus_managed', 'none']),
  notes: z.string().optional(),
});

export const UsageSnapshotSchema = z.object({
  status: z.enum(['available', 'unknown', 'unavailable']),
  provider: z.string().min(1),
  source: z.string().min(1),
  limits: z.array(z.record(z.string(), z.unknown())).optional(),
  tokens: z
    .object({
      inputTokens: z.number().nonnegative().optional(),
      outputTokens: z.number().nonnegative().optional(),
      thinkingTokens: z.number().nonnegative().optional(),
      cacheReadTokens: z.number().nonnegative().optional(),
      totalTokens: z.number().nonnegative().optional(),
    })
    .optional(),
  manageUrl: z.string().url().optional(),
  note: z.string().optional(),
  observedAt: z.string().min(1),
});

export const NormalizedEventSchema = z.object({
  eventId: z.string().min(1),
  schemaVersion: z.literal(PROVIDER_CONTRACT_VERSION),
  projectId: z.string().min(1),
  taskId: z.string().min(1),
  runId: z.string().min(1),
  source: z.string().min(1),
  type: NormalizedEventTypeSchema,
  timestamp: z.string().min(1),
  payload: z.record(z.string(), z.unknown()),
});

export const TurnResultSchema = z.object({
  runId: z.string().min(1),
  conversationId: z.string().nullable(),
  status: z.enum(['completed', 'failed', 'canceled', 'timeout', 'soft_denied', 'interrupted']),
  text: z.string(),
  softDenied: z.boolean().default(false),
  softDenyReasons: z.array(z.string()).default([]),
  usage: UsageSnapshotSchema.nullable().default(null),
  warnings: z.array(z.string()).default([]),
  malformedLineCount: z.number().int().nonnegative().default(0),
  terminationVerified: z.boolean().nullable().default(null),
  error: z.record(z.string(), z.unknown()).nullable().default(null),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

/**
 * Validate a normalized event envelope.
 * @param {unknown} event
 */
export function validateNormalizedEvent(event) {
  return NormalizedEventSchema.parse(event);
}

/**
 * Construct and validate a normalized event envelope.
 * @param {object} fields
 */
export function createNormalizedEvent(fields) {
  return NormalizedEventSchema.parse({
    eventId: fields.eventId ?? crypto.randomUUID(),
    schemaVersion: PROVIDER_CONTRACT_VERSION,
    projectId: fields.projectId ?? 'poc-project',
    taskId: fields.taskId ?? 'poc-task',
    runId: fields.runId ?? 'poc-run',
    source: fields.source,
    type: fields.type,
    timestamp: fields.timestamp ?? new Date().toISOString(),
    payload: fields.payload ?? {},
  });
}
