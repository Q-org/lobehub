import { isAgentOperationSettled, type AgentOperationStatus } from '@lobechat/types';

import {
  agentOperationCompletionEffects,
  agentOperationCompletions,
  type AgentOperationCompletionEffectItem,
  type AgentOperationCompletionPayload,
  type AgentOperationCompletionPayloadV1,
  type AgentOperationCompletionItem,
} from '../schemas/agentOperationCompletion';
import type { LobeChatDatabase, Transaction } from '../type';
import {
  AgentOperationModel,
  type RecordOperationCompletionParams,
} from './agentOperation';

export type AgentOperationTerminalStatus = Extract<
  AgentOperationStatus,
  'abandoned' | 'done' | 'error' | 'interrupted'
>;

export interface CompletionEffectInput {
  effectKey: string;
  effectType: string;
  payload?: Record<string, unknown>;
}

export interface RecordDurableOperationCompletionParams {
  /** Minimal, credential-free snapshot. Ownership fields are supplied by this model. */
  payload: Omit<AgentOperationCompletionPayloadV1, 'userId' | 'workspaceId'>;
  /** Duplicate keys are rejected rather than silently selecting one payload. */
  effects?: CompletionEffectInput[];
  operation: Omit<RecordOperationCompletionParams, 'status'>;
  status: AgentOperationTerminalStatus;
}

export type RecordDurableOperationCompletionResult =
  | {
      completion: AgentOperationCompletionItem;
      effects: AgentOperationCompletionEffectItem[];
      outcome: 'created';
      previousStatus: AgentOperationStatus;
    }
  | {
      completion: AgentOperationCompletionItem;
      effects: AgentOperationCompletionEffectItem[];
      outcome: 'replayed';
      previousStatus: AgentOperationStatus;
    }
  | {
      outcome: 'already-terminal-without-event' | 'not-found-or-not-transitionable';
      previousStatus?: AgentOperationStatus;
    };

/**
 * Atomically settles an operation and records its immutable completion event
 * plus initial effect rows. The operation row lock/CAS is the single-winner
 * serialization point; all outbox writes share that transaction.
 */
export class AgentOperationCompletionModel {
  private readonly db: LobeChatDatabase;
  private readonly userId: string;
  private readonly workspaceId?: string;
  private readonly operationModel: AgentOperationModel;

  constructor(db: LobeChatDatabase, userId: string, workspaceId?: string) {
    this.db = db;
    this.userId = userId;
    this.workspaceId = workspaceId;
    this.operationModel = new AgentOperationModel(db, userId, workspaceId);
  }

  async recordCompletion(
    operationId: string,
    params: RecordDurableOperationCompletionParams,
  ): Promise<RecordDurableOperationCompletionResult> {
    const effectKeys = new Set<string>();
    for (const effect of params.effects ?? []) {
      if (!effect.effectKey.trim() || !effect.effectType.trim()) {
        throw new Error('Completion effects require non-empty effectKey and effectType');
      }
      if (effectKeys.has(effect.effectKey)) {
        throw new Error(`Duplicate completion effect key: ${effect.effectKey}`);
      }
      effectKeys.add(effect.effectKey);
    }

    return this.db.transaction((tx) => this.recordCompletionInTransaction(tx, operationId, params));
  }

  /** Caller-owned transaction variant for producers that already hold a DB transaction. */
  async recordCompletionInTransaction(
    tx: Transaction,
    operationId: string,
    params: RecordDurableOperationCompletionParams,
  ): Promise<RecordDurableOperationCompletionResult> {
    if (params.payload.userId !== undefined && params.payload.userId !== this.userId) {
      throw new Error('Completion payload userId must match the operation owner');
    }
    if (
      params.payload.workspaceId !== undefined &&
      params.payload.workspaceId !== (this.workspaceId ?? null)
    ) {
      throw new Error('Completion payload workspaceId must match the operation workspace');
    }

    const settled = await this.operationModel.recordCompletionInTransaction(tx, operationId, {
      ...params.operation,
      status: params.status,
    });

    if (!settled) return { outcome: 'not-found-or-not-transitionable' };

    const payload: AgentOperationCompletionPayload = {
      ...params.payload,
      userId: this.userId,
      workspaceId: this.workspaceId ?? null,
    };

    // A same-status callback is a replay. Return the first immutable event if it
    // exists, but never replace its payload or add effects from a later callback.
    if (isAgentOperationSettled(settled.previousStatus)) {
      const [existing] = await tx
        .select()
        .from(agentOperationCompletions)
        .where((await import('drizzle-orm')).eq(agentOperationCompletions.operationId, operationId))
        .limit(1);

      if (!existing) {
        // Legacy terminal rows predate the outbox. A later callback cannot safely
        // reconstruct the original event, so leave the row untouched.
        return {
          outcome: 'already-terminal-without-event',
          previousStatus: settled.previousStatus,
        };
      }

      const effects = await tx
        .select()
        .from(agentOperationCompletionEffects)
        .where((await import('drizzle-orm')).eq(agentOperationCompletionEffects.completionId, existing.id));

      return {
        completion: existing,
        effects,
        outcome: 'replayed',
        previousStatus: settled.previousStatus,
      };
    }

    const [completion] = await tx
      .insert(agentOperationCompletions)
      .values({
        completionReason: params.operation.completionReason ?? null,
        operationId,
        payload,
        payloadVersion: 1,
        terminalStatus: params.status,
      })
      .returning();

    if (!completion) {
      throw new Error('Completion event insert did not return a row');
    }

    const effects = params.effects?.length
      ? await tx
          .insert(agentOperationCompletionEffects)
          .values(
            params.effects.map((effect) => ({
              completionId: completion.id,
              effectKey: effect.effectKey,
              effectType: effect.effectType,
              payload: effect.payload ?? {},
            })),
          )
          .returning()
      : [];

    return {
      completion,
      effects,
      outcome: 'created',
      previousStatus: settled.previousStatus,
    };
  }
}
