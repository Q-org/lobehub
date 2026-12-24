import type { AgentOperationStatus } from '@lobechat/types';
import { sql } from 'drizzle-orm';
import {
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { createdAt, timestamptz, updatedAt } from './_helpers';
import { agentOperations } from './agentOperations';

/**
 * Immutable winning completion facts. The payload is a versioned, minimized
 * snapshot; it must never contain runtime state or unprotected credentials.
 */
export interface AgentOperationCompletionPayloadV1 {
  agentId?: string | null;
  assistantMessageId?: string | null;
  deliverableText?: string;
  durationMs?: number | null;
  goalText?: string;
  llmCalls?: number | null;
  parentOperationId?: string | null;
  provider?: string | null;
  threadId?: string | null;
  topicId?: string | null;
  totalCost?: number | null;
  totalInputTokens?: number | null;
  totalOutputTokens?: number | null;
  totalTokens?: number | null;
  trigger?: string | null;
  userId: string;
  workspaceId?: string | null;
}

export type AgentOperationCompletionPayload = AgentOperationCompletionPayloadV1;

export const agentOperationCompletions = pgTable(
  'agent_operation_completions',
  {
    id: uuid('id').defaultRandom().primaryKey().notNull(),
    operationId: text('operation_id')
      .references(() => agentOperations.id, { onDelete: 'cascade' })
      .notNull(),
    payloadVersion: integer('payload_version').notNull(),
    terminalStatus: text('terminal_status').$type<AgentOperationStatus>().notNull(),
    completionReason: text('completion_reason'),
    payload: jsonb('payload').$type<AgentOperationCompletionPayload>().notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    uniqueIndex('agent_operation_completions_operation_unique').on(table.operationId),
    index('agent_operation_completions_created_idx').on(table.createdAt),
    check('agent_operation_completions_payload_version_check', sql`${table.payloadVersion} > 0`),
    check(
      'agent_operation_completions_terminal_status_check',
      sql`${table.terminalStatus} IN ('abandoned', 'done', 'error', 'interrupted')`,
    ),
  ],
);

export type AgentOperationCompletionItem = typeof agentOperationCompletions.$inferSelect;
export type NewAgentOperationCompletion = typeof agentOperationCompletions.$inferInsert;

export const AGENT_OPERATION_COMPLETION_EFFECT_STATUSES = [
  'pending',
  'processing',
  'completed',
  'dead',
] as const;
export type AgentOperationCompletionEffectStatus =
  (typeof AGENT_OPERATION_COMPLETION_EFFECT_STATUSES)[number];

/** Independently leased and retryable side effect of one immutable completion. */
export const agentOperationCompletionEffects = pgTable(
  'agent_operation_completion_effects',
  {
    id: uuid('id').defaultRandom().primaryKey().notNull(),
    completionId: uuid('completion_id')
      .references(() => agentOperationCompletions.id, { onDelete: 'cascade' })
      .notNull(),
    effectKey: text('effect_key').notNull(),
    effectType: text('effect_type').notNull(),
    /** Minimal, versioned effect arguments; never store credentials or raw runtime state. */
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull().default({}),
    status: text('status')
      .$type<AgentOperationCompletionEffectStatus>()
      .default('pending')
      .notNull(),
    attempts: integer('attempts').default(0).notNull(),
    availableAt: timestamptz('available_at').defaultNow().notNull(),
    lockedUntil: timestamptz('locked_until'),
    leaseToken: uuid('lease_token'),
    lastError: text('last_error'),
    completedAt: timestamptz('completed_at'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex('agent_operation_completion_effects_key_unique').on(
      table.completionId,
      table.effectKey,
    ),
    index('agent_operation_completion_effects_claim_idx').on(
      table.status,
      table.availableAt,
      table.createdAt,
    ),
    index('agent_operation_completion_effects_lease_idx').on(table.lockedUntil),
    check('agent_operation_completion_effects_attempts_check', sql`${table.attempts} >= 0`),
    check(
      'agent_operation_completion_effects_status_check',
      sql`${table.status} IN ('pending', 'processing', 'completed', 'dead')`,
    ),
    check(
      'agent_operation_completion_effects_lease_check',
      sql`(${table.status} = 'processing' AND ${table.leaseToken} IS NOT NULL AND ${table.lockedUntil} IS NOT NULL) OR (${table.status} <> 'processing' AND ${table.leaseToken} IS NULL AND ${table.lockedUntil} IS NULL)`,
    ),
    check(
      'agent_operation_completion_effects_completed_at_check',
      sql`(${table.status} = 'completed' AND ${table.completedAt} IS NOT NULL) OR (${table.status} <> 'completed' AND ${table.completedAt} IS NULL)`,
    ),
  ],
);

export type AgentOperationCompletionEffectItem =
  typeof agentOperationCompletionEffects.$inferSelect;
export type NewAgentOperationCompletionEffect =
  typeof agentOperationCompletionEffects.$inferInsert;
