import debug from 'debug';

import {
  AgentOperationCompletionModel,
  type AgentOperationCompletionEffectItem,
} from '@/database/models/agentOperationCompletion';

const log = debug('lobe-server:completion-outbox-worker');

export interface CompletionEffectContext {
  /** Stable idempotency identity for the external effect. */
  idempotencyKey: string;
}

export type CompletionEffectHandler = (
  effect: AgentOperationCompletionEffectItem,
  context: CompletionEffectContext,
) => Promise<void>;

export interface CompletionOutboxWorkerOptions {
  batchSize?: number;
  handlers: Record<string, CompletionEffectHandler>;
  leaseDurationMs?: number;
  pollIntervalMs?: number;
}

export interface CompletionOutboxBatchResult {
  acknowledged: number;
  claimed: number;
  deadLettered: number;
  leaseLost: number;
  retried: number;
}

/**
 * Polls the durable completion-effect outbox. Handlers execute outside database
 * transactions and must be idempotent: lease recovery provides at-least-once
 * delivery, not exactly-once external side effects.
 */
export class CompletionOutboxWorker {
  private readonly batchSize: number;
  private readonly handlers: Record<string, CompletionEffectHandler>;
  private readonly leaseDurationMs: number;
  private readonly pollIntervalMs: number;
  private inFlight?: Promise<CompletionOutboxBatchResult>;
  private timer?: ReturnType<typeof setInterval>;

  constructor(
    private readonly completionModel: AgentOperationCompletionModel,
    options: CompletionOutboxWorkerOptions,
  ) {
    this.batchSize = Math.max(1, Math.min(options.batchSize ?? 10, 100));
    this.handlers = options.handlers;
    this.leaseDurationMs = Math.max(5_000, options.leaseDurationMs ?? 60_000);
    this.pollIntervalMs = Math.max(250, options.pollIntervalMs ?? 2_000);
  }

  /** Start polling once; repeated starts do not create duplicate timers. */
  start(): void {
    if (this.timer) return;
    void this.runOnce();
    this.timer = setInterval(() => void this.runOnce(), this.pollIntervalMs);
    this.timer.unref?.();
  }

  /** Stop polling and wait for the current batch to finish. */
  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    await this.inFlight;
  }

  /** Single-flight batch execution; overlapping timer ticks are coalesced. */
  runOnce(): Promise<CompletionOutboxBatchResult> {
    if (this.inFlight) return this.inFlight;

    const run = this.processBatch()
      .catch(() => {
        // Database/claim failures are retried by the next poll. Avoid logging
        // raw errors because lower layers may attach query parameters.
        log('Completion outbox batch failed before all leases were settled');
        return {
          acknowledged: 0,
          claimed: 0,
          deadLettered: 0,
          leaseLost: 0,
          retried: 0,
        };
      })
      .finally(() => {
        if (this.inFlight === run) this.inFlight = undefined;
      });
    this.inFlight = run;
    return run;
  }

  private async processBatch(): Promise<CompletionOutboxBatchResult> {
    const effects = await this.completionModel.claimEffects({
      leaseDurationMs: this.leaseDurationMs,
      limit: this.batchSize,
    });
    const result: CompletionOutboxBatchResult = {
      acknowledged: 0,
      claimed: effects.length,
      deadLettered: 0,
      leaseLost: 0,
      retried: 0,
    };

    // Keep execution sequential per worker instance. Multiple instances safely
    // compete through SKIP LOCKED and independent per-effect lease tokens.
    for (const effect of effects) {
      const leaseToken = effect.leaseToken;
      if (!leaseToken) {
        result.leaseLost += 1;
        continue;
      }

      const handler = this.handlers[effect.effectType];
      if (!handler) {
        const deadLettered = await this.completionModel.retryEffect({
          effectId: effect.id,
          error: 'handler_not_registered',
          leaseToken,
          maxAttempts: 1,
        });
        if (deadLettered) result.deadLettered += 1;
        else result.leaseLost += 1;
        continue;
      }

      let leaseLost = false;
      const renewTimer = setInterval(() => {
        void this.completionModel
          .extendEffectLease({
            effectId: effect.id,
            leaseDurationMs: this.leaseDurationMs,
            leaseToken,
          })
          .then((renewed) => {
            if (!renewed) leaseLost = true;
          })
          .catch(() => {
            leaseLost = true;
          });
      }, Math.max(1_000, Math.floor(this.leaseDurationMs / 3)));
      renewTimer.unref?.();

      try {
        await handler(effect, {
          idempotencyKey: `${effect.completionId}:${effect.effectKey}`,
        });
        if (leaseLost) {
          result.leaseLost += 1;
          continue;
        }
        const acknowledged = await this.completionModel.acknowledgeEffect({
          effectId: effect.id,
          leaseToken,
        });
        if (acknowledged) result.acknowledged += 1;
        else result.leaseLost += 1;
      } catch {
        // Never persist raw exception messages: provider errors can contain
        // authorization headers, request bodies, or other sensitive material.
        const retried = await this.completionModel.retryEffect({
          effectId: effect.id,
          error: 'handler_failed',
          leaseToken,
        });
        if (retried) result.retried += 1;
        else result.leaseLost += 1;
      } finally {
        clearInterval(renewTimer);
      }
    }

    if (effects.length) log('Processed completion outbox batch: %O', result);
    return result;
  }
}
