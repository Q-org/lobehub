import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  AgentOperationCompletionModel,
  type AgentOperationCompletionEffectItem,
} from '@/database/models/agentOperationCompletion';

import { CompletionOutboxWorker } from './worker';

const effect = (effectType = 'notify'): AgentOperationCompletionEffectItem =>
  ({
    attempts: 1,
    availableAt: new Date(),
    completionId: 'completion-1',
    createdAt: new Date(),
    effectKey: 'user-inbox',
    effectType,
    id: 'effect-1',
    leaseToken: 'lease-1',
    lockedUntil: new Date(Date.now() + 60_000),
    payload: { recipientId: 'user-1' },
    status: 'processing',
    updatedAt: new Date(),
  }) as AgentOperationCompletionEffectItem;

const createModel = (overrides: Record<string, unknown> = {}) =>
  ({
    claimEffects: vi.fn().mockResolvedValue([effect()]),
    acknowledgeEffect: vi.fn().mockResolvedValue(true),
    extendEffectLease: vi.fn().mockResolvedValue(true),
    retryEffect: vi.fn().mockResolvedValue(true),
    ...overrides,
  }) as unknown as AgentOperationCompletionModel;

describe('CompletionOutboxWorker', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('runs a registered handler and acknowledges with its lease token', async () => {
    const model = createModel();
    const handler = vi.fn().mockResolvedValue(undefined);
    const worker = new CompletionOutboxWorker(model, {
      handlers: { notify: handler },
      leaseDurationMs: 60_000,
    });

    const result = await worker.runOnce();

    expect(handler).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'effect-1', effectKey: 'user-inbox' }),
      { idempotencyKey: 'completion-1:user-inbox' },
    );
    expect(model.acknowledgeEffect).toHaveBeenCalledWith({
      effectId: 'effect-1',
      leaseToken: 'lease-1',
    });
    expect(result).toMatchObject({ claimed: 1, acknowledged: 1, retried: 0 });
  });

  it('dead-letters an effect whose handler is not registered', async () => {
    const model = createModel();
    const worker = new CompletionOutboxWorker(model, { handlers: {} });

    const result = await worker.runOnce();

    expect(model.retryEffect).toHaveBeenCalledWith({
      effectId: 'effect-1',
      error: 'handler_not_registered',
      leaseToken: 'lease-1',
      maxAttempts: 1,
    });
    expect(result.deadLettered).toBe(1);
    expect(model.acknowledgeEffect).not.toHaveBeenCalled();
  });

  it('retries handler failures without persisting raw exception details', async () => {
    const model = createModel();
    const handler = vi.fn().mockRejectedValue(new Error('Bearer secret-token'));
    const worker = new CompletionOutboxWorker(model, {
      handlers: { notify: handler },
    });

    const result = await worker.runOnce();

    expect(model.retryEffect).toHaveBeenCalledWith({
      effectId: 'effect-1',
      error: 'handler_failed',
      leaseToken: 'lease-1',
    });
    expect(JSON.stringify(model.retryEffect.mock.calls)).not.toContain('secret-token');
    expect(result.retried).toBe(1);
  });

  it('does not acknowledge when the lease is lost while a handler is running', async () => {
    const model = createModel({
      extendEffectLease: vi.fn().mockResolvedValue(false),
    });
    const handler = vi.fn().mockImplementation(
      () => new Promise<void>((resolve) => setTimeout(resolve, 1_800)),
    );
    const worker = new CompletionOutboxWorker(model, {
      handlers: { notify: handler },
      leaseDurationMs: 5_000,
    });

    const result = await worker.runOnce();

    expect(model.acknowledgeEffect).not.toHaveBeenCalled();
    expect(result.leaseLost).toBe(1);
  });
  it('coalesces overlapping poll ticks into one in-flight batch', async () => {
    let resolveClaim: ((value: AgentOperationCompletionEffectItem[]) => void) | undefined;
    const claimEffects = vi.fn(
      () =>
        new Promise<AgentOperationCompletionEffectItem[]>((resolve) => {
          resolveClaim = resolve;
        }),
    );
    const model = createModel({ claimEffects });
    const worker = new CompletionOutboxWorker(model, { handlers: {} });

    const first = worker.runOnce();
    const second = worker.runOnce();
    expect(second).toBe(first);
    expect(claimEffects).toHaveBeenCalledTimes(1);

    resolveClaim?.([]);
    await first;
  });

});
