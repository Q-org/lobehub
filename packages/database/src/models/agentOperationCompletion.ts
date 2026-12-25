import { isAgentOperationSettled, type AgentOperationStatus } from '@lobechat/types';
import { and, asc, eq, lte, or, sql } from 'drizzle-orm';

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
  /**
   * The caller already won a separate terminal CAS (for example, stale-run
   * abandonment). Only that explicit winner may create the missing event for
   * an already-terminal row; ordinary late callbacks cannot synthesize one.
   */
  terminalClaimed?: boolean;
  operation: Omit<RecordOperationCompletionParams, 'status'>;
  status: AgentOperationTerminalStatus;
}


export interface ClaimCompletionEffectsParams {
  /** Maximum number of effects to lease in one transaction. */
  limit?: number;
  /** Lease duration; defaults to 60 seconds. */
  leaseDurationMs?: number;
  /** Injectable clock for deterministic tests and worker scheduling. */
  now?: Date;
}

export interface SettleCompletionEffectParams {
  effectId: string;
  leaseToken: string;
  now?: Date;
}

export interface RetryCompletionEffectParams extends SettleCompletionEffectParams {
  /** Redacted diagnostic only; never pass credentials, request headers, or raw provider payloads. */
  error: string;
  maxAttempts?: number;
  /** Base delay; exponential backoff is capped at one hour. */
  baseBackoffMs?: number;
}

const DEFAULT_EFFECT_LEASE_MS = 60_000;
const DEFAULT_EFFECT_MAX_ATTEMPTS = 8;
const MAX_EFFECT_BACKOFF_MS = 60 * 60 * 1000;
const MAX_EFFECT_ERROR_LENGTH = 2_000;

export type RecordDurableOperationCompletionResult =
  | {
      completion: AgentOperationCompletionItem;
      effects: AgentOperationCompletionEffectItem[];
      outcome: 'created';
      parentOperationId: string | null;
      previousStatus: AgentOperationStatus;
      trigger: string | null;
    }
  | {
      completion: AgentOperationCompletionItem;
      effects: AgentOperationCompletionEffectItem[];
      outcome: 'replayed';
      parentOperationId: string | null;
      previousStatus: AgentOperationStatus;
      trigger: string | null;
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
    return this.db.transaction((tx) => this.recordCompletionInTransaction(tx, operationId, params));
  }


  /**
   * Claim pending work or reclaim an expired lease. Row locks are held only
   * while assigning fresh fencing tokens; handlers must run after this returns.
   */
  async claimEffects(
    params: ClaimCompletionEffectsParams = {},
  ): Promise<AgentOperationCompletionEffectItem[]> {
    const now = params.now ?? new Date();
    const limit = Math.max(1, Math.min(params.limit ?? 10, 100));
    const leaseDurationMs = Math.max(1_000, params.leaseDurationMs ?? DEFAULT_EFFECT_LEASE_MS);
    const lockedUntil = new Date(now.getTime() + leaseDurationMs);

    return this.db.transaction(async (tx) => {
      const candidates = await tx
        .select({ id: agentOperationCompletionEffects.id })
        .from(agentOperationCompletionEffects)
        .where(
          and(
            or(
              and(
                eq(agentOperationCompletionEffects.status, 'pending'),
                lte(agentOperationCompletionEffects.availableAt, now),
              ),
              and(
                eq(agentOperationCompletionEffects.status, 'processing'),
                lte(agentOperationCompletionEffects.lockedUntil, now),
              ),
            ),
          ),
        )
        .orderBy(
          asc(agentOperationCompletionEffects.availableAt),
          asc(agentOperationCompletionEffects.createdAt),
        )
        .limit(limit)
        .for('update', { skipLocked: true });

      const claimed: AgentOperationCompletionEffectItem[] = [];
      for (const candidate of candidates) {
        const [row] = await tx
          .update(agentOperationCompletionEffects)
          .set({
            attempts: sql`${agentOperationCompletionEffects.attempts} + 1`,
            leaseToken: sql`gen_random_uuid()`,
            lockedUntil,
            status: 'processing',
            updatedAt: now,
          })
          .where(eq(agentOperationCompletionEffects.id, candidate.id))
          .returning();
        if (row) claimed.push(row);
      }
      return claimed;
    });
  }


  /** Extend an active lease without changing its fencing token. */
  async extendEffectLease(params: SettleCompletionEffectParams & { leaseDurationMs?: number }): Promise<boolean> {
    const now = params.now ?? new Date();
    const leaseDurationMs = Math.max(1_000, params.leaseDurationMs ?? DEFAULT_EFFECT_LEASE_MS);
    const [row] = await this.db
      .update(agentOperationCompletionEffects)
      .set({
        lockedUntil: sql`GREATEST(
          ${agentOperationCompletionEffects.lockedUntil},
          ${new Date(now.getTime() + leaseDurationMs)},
        )`,
        updatedAt: now,
      })
      .where(
        and(
          eq(agentOperationCompletionEffects.id, params.effectId),
          eq(agentOperationCompletionEffects.status, 'processing'),
          eq(agentOperationCompletionEffects.leaseToken, params.leaseToken),
          sql`${agentOperationCompletionEffects.lockedUntil} > ${now}`,
        ),
      )
      .returning({ id: agentOperationCompletionEffects.id });
    return Boolean(row);
  }

  /** Complete only while the caller still owns an unexpired lease. */
  async acknowledgeEffect(params: SettleCompletionEffectParams): Promise<boolean> {
    const now = params.now ?? new Date();
    const [row] = await this.db
      .update(agentOperationCompletionEffects)
      .set({
        completedAt: now,
        lastError: null,
        leaseToken: null,
        lockedUntil: null,
        status: 'completed',
        updatedAt: now,
      })
      .where(
        and(
          eq(agentOperationCompletionEffects.id, params.effectId),
          eq(agentOperationCompletionEffects.status, 'processing'),
          eq(agentOperationCompletionEffects.leaseToken, params.leaseToken),
          sql`${agentOperationCompletionEffects.lockedUntil} > ${now}`,
        ),
      )
      .returning({ id: agentOperationCompletionEffects.id });
    return Boolean(row);
  }

  /**
   * Release a valid lease with bounded exponential backoff, or dead-letter it
   * after the configured attempt budget. Expired/stale workers cannot settle.
   */
  async retryEffect(params: RetryCompletionEffectParams): Promise<boolean> {
    const now = params.now ?? new Date();
    const maxAttempts = Math.max(1, params.maxAttempts ?? DEFAULT_EFFECT_MAX_ATTEMPTS);
    const baseBackoffMs = Math.max(1_000, params.baseBackoffMs ?? 1_000);
    const [current] = await this.db
      .select({
        attempts: agentOperationCompletionEffects.attempts,
      })
      .from(agentOperationCompletionEffects)
      .where(
        and(
          eq(agentOperationCompletionEffects.id, params.effectId),
          eq(agentOperationCompletionEffects.status, 'processing'),
          eq(agentOperationCompletionEffects.leaseToken, params.leaseToken),
          sql`${agentOperationCompletionEffects.lockedUntil} > ${now}`,
        ),
      )
      .limit(1);
    if (!current) return false;

    const dead = current.attempts >= maxAttempts;
    const exponent = Math.min(Math.max(current.attempts - 1, 0), 20);
    const delay = Math.min(baseBackoffMs * 2 ** exponent, MAX_EFFECT_BACKOFF_MS);
    const [row] = await this.db
      .update(agentOperationCompletionEffects)
      .set({
        availableAt: dead ? now : new Date(now.getTime() + delay),
        lastError: params.error.slice(0, MAX_EFFECT_ERROR_LENGTH),
        leaseToken: null,
        lockedUntil: null,
        status: dead ? 'dead' : 'pending',
        updatedAt: now,
      })
      .where(
        and(
          eq(agentOperationCompletionEffects.id, params.effectId),
          eq(agentOperationCompletionEffects.status, 'processing'),
          eq(agentOperationCompletionEffects.leaseToken, params.leaseToken),
          sql`${agentOperationCompletionEffects.lockedUntil} > ${now}`,
        ),
      )
      .returning({ id: agentOperationCompletionEffects.id });
    return Boolean(row);
  }

  /** Caller-owned transaction variant for producers that already hold a DB transaction. */
  async recordCompletionInTransaction(
    tx: Transaction,
    operationId: string,
    params: RecordDurableOperationCompletionParams,
  ): Promise<RecordDurableOperationCompletionResult> {
    if (!isAgentOperationSettled(params.status)) {
      throw new Error(`Completion outbox requires a settled status, received: ${params.status}`);
    }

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

    const settled = await this.operationModel.recordCompletionInTransaction(tx, operationId, {
      ...params.operation,
      status: params.status,
    }, { immutableTerminalReplay: true });

    if (!settled) return { outcome: 'not-found-or-not-transitionable' };

    const payload: AgentOperationCompletionPayload = {
      ...params.payload,
      parentOperationId: settled.parentOperationId,
      trigger: settled.trigger,
      userId: this.userId,
      workspaceId: this.workspaceId ?? null,
    };

    // A same-status callback is a replay. Return the first immutable event if it
    // exists, but never replace its payload or add effects from a later callback.
    if (isAgentOperationSettled(settled.previousStatus)) {
      const [existing] = await tx
        .select()
        .from(agentOperationCompletions)
        .where(eq(agentOperationCompletions.operationId, operationId))
        .limit(1);

      if (!existing && !params.terminalClaimed) {
        // Legacy terminal rows predate the outbox. A later callback cannot safely
        // reconstruct the original event, so leave the row untouched.
        return {
          outcome: 'already-terminal-without-event',
          previousStatus: settled.previousStatus,
        };
      }

      if (existing) {
        const effects = await tx
          .select()
          .from(agentOperationCompletionEffects)
          .where(eq(agentOperationCompletionEffects.completionId, existing.id));

        return {
          completion: existing,
          effects,
          outcome: 'replayed',
          parentOperationId: settled.parentOperationId,
          previousStatus: settled.previousStatus,
          trigger: settled.trigger,
        };
      }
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
      parentOperationId: settled.parentOperationId,
      previousStatus: settled.previousStatus,
      trigger: settled.trigger,
    };
  }
}
