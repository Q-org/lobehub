// @vitest-environment node
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import {
  agentOperationCompletionEffects,
  agentOperationCompletions,
  agentOperations,
  users,
} from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { AgentOperationModel } from '../agentOperation';
import { AgentOperationCompletionModel } from '../agentOperationCompletion';

const serverDB: LobeChatDatabase = await getTestDB();
const userId = 'agent-operation-completion-test-user';


const createPendingEffect = async (operationId: string, effectKey = 'notify:user') => {
  const operations = new AgentOperationModel(serverDB, userId);
  const completions = new AgentOperationCompletionModel(serverDB, userId);
  await operations.recordStart({ operationId });
  const result = await completions.recordCompletion(operationId, {
    operation: { completionReason: 'done', completedAt: new Date() },
    payload: {},
    effects: [{ effectKey, effectType: 'notify', payload: { destination: 'inbox' } }],
    status: 'done',
  });
  if (result.outcome !== 'created') throw new Error('Expected completion event creation');
  return result.effects[0].id;
};

beforeEach(async () => {
  await serverDB.delete(users);
  await serverDB.insert(users).values({ id: userId });
});

afterEach(async () => {
  await serverDB.delete(agentOperations);
  await serverDB.delete(users);
});

describe('AgentOperationCompletionModel', () => {
  it('commits the terminal CAS, immutable event, and effect rows together', async () => {
    const operations = new AgentOperationModel(serverDB, userId);
    const completions = new AgentOperationCompletionModel(serverDB, userId);
    await operations.recordStart({ operationId: 'completion-created' });

    const result = await completions.recordCompletion('completion-created', {
      operation: { completionReason: 'done', completedAt: new Date() },
      payload: { deliverableText: 'The verified result' },
      effects: [
        { effectKey: 'notify:user', effectType: 'notify', payload: { channel: 'inbox' } },
        { effectKey: 'audit:completion', effectType: 'audit' },
      ],
      status: 'done',
    });

    expect(result.outcome).toBe('created');
    if (result.outcome !== 'created') throw new Error('Expected a newly created completion');
    expect(result.previousStatus).toBe('running');
    expect(result.completion).toMatchObject({
      operationId: 'completion-created',
      payload: { deliverableText: 'The verified result', userId },
      payloadVersion: 1,
      terminalStatus: 'done',
    });
    expect(result.effects).toHaveLength(2);
    expect((await operations.findById('completion-created'))?.status).toBe('done');
  });

  it('rolls back the operation transition and all outbox rows together', async () => {
    const operations = new AgentOperationModel(serverDB, userId);
    const completions = new AgentOperationCompletionModel(serverDB, userId);
    await operations.recordStart({ operationId: 'completion-rollback' });

    await expect(
      serverDB.transaction(async (tx) => {
        await completions.recordCompletionInTransaction(tx, 'completion-rollback', {
          operation: { completionReason: 'done', completedAt: new Date() },
          payload: { deliverableText: 'must roll back' },
          effects: [{ effectKey: 'notify:user', effectType: 'notify' }],
          status: 'done',
        });
        throw new Error('force rollback');
      }),
    ).rejects.toThrow('force rollback');

    expect((await operations.findById('completion-rollback'))?.status).toBe('running');
    expect(
      await serverDB
        .select()
        .from(agentOperationCompletions)
        .where(eq(agentOperationCompletions.operationId, 'completion-rollback')),
    ).toHaveLength(0);
    expect(await serverDB.select().from(agentOperationCompletionEffects)).toHaveLength(0);
  });

  it('replays the first immutable event without replacing its payload or effects', async () => {
    const operations = new AgentOperationModel(serverDB, userId);
    const completions = new AgentOperationCompletionModel(serverDB, userId);
    await operations.recordStart({ operationId: 'completion-replay' });

    const first = await completions.recordCompletion('completion-replay', {
      operation: { completionReason: 'done', completedAt: new Date(), totalTokens: 123 },
      payload: { deliverableText: 'original' },
      effects: [{ effectKey: 'notify:user', effectType: 'notify', payload: { version: 1 } }],
      status: 'done',
    });
    const replay = await completions.recordCompletion('completion-replay', {
      operation: { completionReason: 'done', completedAt: new Date('2026-01-01'), totalTokens: 999 },
      payload: { deliverableText: 'late conflicting payload' },
      effects: [
        { effectKey: 'notify:user', effectType: 'notify', payload: { version: 2 } },
        { effectKey: 'new-effect', effectType: 'audit' },
      ],
      status: 'done',
    });

    expect(first.outcome).toBe('created');
    expect(replay.outcome).toBe('replayed');
    if (first.outcome !== 'created' || replay.outcome !== 'replayed') {
      throw new Error('Expected create followed by replay');
    }
    expect(replay.completion.id).toBe(first.completion.id);
    expect(replay.completion.payload).toMatchObject({ deliverableText: 'original' });
    expect(replay.effects).toHaveLength(1);
    expect(replay.effects[0].payload).toEqual({ version: 1 });
    expect((await operations.findById('completion-replay'))?.totalTokens).toBe(123);
  });

  it('does not let a conflicting terminal status create another event', async () => {
    const operations = new AgentOperationModel(serverDB, userId);
    const completions = new AgentOperationCompletionModel(serverDB, userId);
    await operations.recordStart({ operationId: 'completion-conflict' });

    await completions.recordCompletion('completion-conflict', {
      operation: { completionReason: 'done', completedAt: new Date() },
      payload: { deliverableText: 'winner' },
      status: 'done',
    });
    const loser = await completions.recordCompletion('completion-conflict', {
      operation: { completionReason: 'error', completedAt: new Date() },
      payload: { deliverableText: 'loser' },
      status: 'error',
    });

    expect(loser.outcome).toBe('not-found-or-not-transitionable');
    expect((await operations.findById('completion-conflict'))?.status).toBe('done');
    expect(
      await serverDB
        .select()
        .from(agentOperationCompletions)
        .where(eq(agentOperationCompletions.operationId, 'completion-conflict')),
    ).toHaveLength(1);
  });

  it('rejects duplicate effect keys before writing the operation terminal state', async () => {
    const operations = new AgentOperationModel(serverDB, userId);
    const completions = new AgentOperationCompletionModel(serverDB, userId);
    await operations.recordStart({ operationId: 'completion-duplicate-effects' });

    await expect(
      completions.recordCompletion('completion-duplicate-effects', {
        operation: { completionReason: 'done' },
        payload: {},
        effects: [
          { effectKey: 'same-key', effectType: 'notify' },
          { effectKey: 'same-key', effectType: 'audit' },
        ],
        status: 'done',
      }),
    ).rejects.toThrow('Duplicate completion effect key');
    expect((await operations.findById('completion-duplicate-effects'))?.status).toBe('running');
  });
  it('allows only one winner when different terminal callbacks race', async () => {
    const operations = new AgentOperationModel(serverDB, userId);
    const completions = new AgentOperationCompletionModel(serverDB, userId);
    await operations.recordStart({ operationId: 'completion-race' });

    const results = await Promise.all([
      completions.recordCompletion('completion-race', {
        operation: { completionReason: 'done', completedAt: new Date() },
        payload: { deliverableText: 'done winner candidate' },
        status: 'done',
      }),
      completions.recordCompletion('completion-race', {
        operation: { completionReason: 'error', completedAt: new Date() },
        payload: { deliverableText: 'error winner candidate' },
        status: 'error',
      }),
    ]);

    expect(results.filter((result) => result.outcome === 'created')).toHaveLength(1);
    expect(
      results.filter((result) => result.outcome === 'not-found-or-not-transitionable'),
    ).toHaveLength(1);
    expect(
      await serverDB
        .select()
        .from(agentOperationCompletions)
        .where(eq(agentOperationCompletions.operationId, 'completion-race')),
    ).toHaveLength(1);
  });

  it('does not synthesize an event for a legacy terminal row without one', async () => {
    const operations = new AgentOperationModel(serverDB, userId);
    const completions = new AgentOperationCompletionModel(serverDB, userId);
    await operations.recordStart({ operationId: 'completion-legacy-terminal' });
    await operations.recordCompletion('completion-legacy-terminal', {
      completionReason: 'done',
      completedAt: new Date(),
      status: 'done',
    });

    const result = await completions.recordCompletion('completion-legacy-terminal', {
      operation: { completionReason: 'done', completedAt: new Date() },
      payload: { deliverableText: 'cannot prove this was the original payload' },
      status: 'done',
    });

    expect(result.outcome).toBe('already-terminal-without-event');
    expect(
      await serverDB
        .select()
        .from(agentOperationCompletions)
        .where(eq(agentOperationCompletions.operationId, 'completion-legacy-terminal')),
    ).toHaveLength(0);
  });

  it('rejects parked statuses before changing the operation row', async () => {
    const operations = new AgentOperationModel(serverDB, userId);
    const completions = new AgentOperationCompletionModel(serverDB, userId);
    await operations.recordStart({ operationId: 'completion-parked' });

    await expect(
      completions.recordCompletion('completion-parked', {
        operation: { completionReason: 'waiting_for_human' },
        payload: {},
        status: 'waiting_for_human' as never,
      }),
    ).rejects.toThrow('requires a settled status');

    expect((await operations.findById('completion-parked'))?.status).toBe('running');
    expect(
      await serverDB
        .select()
        .from(agentOperationCompletions)
        .where(eq(agentOperationCompletions.operationId, 'completion-parked')),
    ).toHaveLength(0);
  });
  it('records an event when the caller proves it already won the terminal claim', async () => {
    const operations = new AgentOperationModel(serverDB, userId);
    const completions = new AgentOperationCompletionModel(serverDB, userId);
    await operations.recordStart({ operationId: 'completion-preclaimed-abandon' });
    expect(
      await operations.settleStaleRunning(
        'completion-preclaimed-abandon',
        new Date(Date.now() + 1_000),
      ),
    ).toBe(true);

    const result = await completions.recordCompletion('completion-preclaimed-abandon', {
      operation: { completionReason: 'lease_expired', completedAt: new Date() },
      payload: { deliverableText: 'stale run retired' },
      status: 'abandoned',
      terminalClaimed: true,
    });

    expect(result.outcome).toBe('created');
    expect((await operations.findById('completion-preclaimed-abandon'))?.status).toBe(
      'abandoned',
    );
    expect(
      await serverDB
        .select()
        .from(agentOperationCompletions)
        .where(eq(agentOperationCompletions.operationId, 'completion-preclaimed-abandon')),
    ).toHaveLength(1);
  });

  it('claims pending effects and reclaims expired leases with a new fencing token', async () => {
    const effectId = await createPendingEffect('completion-lease-recovery');
    const completions = new AgentOperationCompletionModel(serverDB, userId);
    const start = new Date('2030-06-01T00:00:00.000Z');

    const [first] = await completions.claimEffects({
      now: start,
      leaseDurationMs: 1_000,
      limit: 1,
    });
    expect(first.id).toBe(effectId);
    expect(first.status).toBe('processing');
    expect(first.attempts).toBe(1);
    expect(first.leaseToken).toBeTruthy();

    const reclaimedAt = new Date(start.getTime() + 1_001);
    const [second] = await completions.claimEffects({
      now: reclaimedAt,
      leaseDurationMs: 5_000,
      limit: 1,
    });
    expect(second.id).toBe(effectId);
    expect(second.status).toBe('processing');
    expect(second.attempts).toBe(2);
    expect(second.leaseToken).not.toBe(first.leaseToken);

    expect(
      await completions.acknowledgeEffect({
        effectId,
        leaseToken: first.leaseToken!,
        now: reclaimedAt,
      }),
    ).toBe(false);
    expect(
      await completions.acknowledgeEffect({
        effectId,
        leaseToken: second.leaseToken!,
        now: reclaimedAt,
      }),
    ).toBe(true);
    const [completed] = await serverDB
      .select()
      .from(agentOperationCompletionEffects)
      .where(eq(agentOperationCompletionEffects.id, effectId));
    expect(completed.status).toBe('completed');
    expect(completed.leaseToken).toBeNull();
  });

  it('rejects acknowledgement after lease expiry even before another worker reclaims it', async () => {
    const effectId = await createPendingEffect('completion-expired-ack');
    const completions = new AgentOperationCompletionModel(serverDB, userId);
    const start = new Date('2030-06-02T00:00:00.000Z');
    const [claim] = await completions.claimEffects({
      now: start,
      leaseDurationMs: 1_000,
      limit: 1,
    });

    expect(
      await completions.acknowledgeEffect({
        effectId,
        leaseToken: claim.leaseToken!,
        now: new Date(start.getTime() + 1_001),
      }),
    ).toBe(false);
  });

  it('retries with exponential backoff and dead-letters after the attempt budget', async () => {
    const effectId = await createPendingEffect('completion-retry-backoff');
    const completions = new AgentOperationCompletionModel(serverDB, userId);
    const start = new Date('2030-06-03T00:00:00.000Z');
    const [first] = await completions.claimEffects({
      now: start,
      leaseDurationMs: 10_000,
      limit: 1,
    });

    expect(
      await completions.retryEffect({
        effectId,
        leaseToken: first.leaseToken!,
        error: 'temporary failure',
        now: new Date(start.getTime() + 100),
        baseBackoffMs: 1_000,
        maxAttempts: 2,
      }),
    ).toBe(true);

    const [pending] = await serverDB
      .select()
      .from(agentOperationCompletionEffects)
      .where(eq(agentOperationCompletionEffects.id, effectId));
    expect(pending.status).toBe('pending');
    expect(pending.availableAt.getTime()).toBeGreaterThan(start.getTime() + 100);
    expect(pending.lastError).toBe('temporary failure');

    expect(
      await completions.claimEffects({
        now: new Date(start.getTime() + 500),
        leaseDurationMs: 10_000,
        limit: 1,
      }),
    ).toHaveLength(0);

    const [second] = await completions.claimEffects({
      now: pending.availableAt,
      leaseDurationMs: 10_000,
      limit: 1,
    });
    expect(second.attempts).toBe(2);
    expect(
      await completions.retryEffect({
        effectId,
        leaseToken: second.leaseToken!,
        error: 'retry budget exhausted',
        now: new Date(pending.availableAt.getTime() + 100),
        baseBackoffMs: 1_000,
        maxAttempts: 2,
      }),
    ).toBe(true);

    const [dead] = await serverDB
      .select()
      .from(agentOperationCompletionEffects)
      .where(eq(agentOperationCompletionEffects.id, effectId));
    expect(dead.status).toBe('dead');
    expect(dead.leaseToken).toBeNull();
    expect(dead.lockedUntil).toBeNull();
    expect(dead.lastError).toBe('retry budget exhausted');
  });

  it('does not let a stale lease owner retry after another worker has reclaimed the effect', async () => {
    const effectId = await createPendingEffect('completion-stale-retry');
    const completions = new AgentOperationCompletionModel(serverDB, userId);
    const start = new Date('2030-06-04T00:00:00.000Z');
    const [first] = await completions.claimEffects({
      now: start,
      leaseDurationMs: 1_000,
      limit: 1,
    });
    const [second] = await completions.claimEffects({
      now: new Date(start.getTime() + 1_001),
      leaseDurationMs: 10_000,
      limit: 1,
    });

    expect(
      await completions.retryEffect({
        effectId,
        leaseToken: first.leaseToken!,
        error: 'stale worker error',
        now: new Date(start.getTime() + 1_002),
      }),
    ).toBe(false);
    expect(second.leaseToken).not.toBe(first.leaseToken);
  });

  it('does not lease the same pending effect to two concurrent workers', async () => {
    const effectId = await createPendingEffect('completion-concurrent-claim');
    const completions = new AgentOperationCompletionModel(serverDB, userId);
    const now = new Date('2030-06-05T00:00:00.000Z');

    const claims = await Promise.all([
      completions.claimEffects({ now, leaseDurationMs: 10_000, limit: 1 }),
      completions.claimEffects({ now, leaseDurationMs: 10_000, limit: 1 }),
    ]);

    const claimed = claims.flat();
    expect(claimed.filter((effect) => effect.id === effectId)).toHaveLength(1);
    expect(claimed).toHaveLength(1);
  });
  it('renews an active lease without changing its fencing token', async () => {
    const effectId = await createPendingEffect('completion-lease-renewal');
    const completions = new AgentOperationCompletionModel(serverDB, userId);
    const start = new Date('2030-06-06T00:00:00.000Z');
    const [claim] = await completions.claimEffects({
      now: start,
      leaseDurationMs: 5_000,
      limit: 1,
    });

    expect(
      await completions.extendEffectLease({
        effectId,
        leaseToken: claim.leaseToken!,
        now: new Date(start.getTime() + 1_000),
        leaseDurationMs: 10_000,
      }),
    ).toBe(true);

    const [renewed] = await serverDB
      .select()
      .from(agentOperationCompletionEffects)
      .where(eq(agentOperationCompletionEffects.id, effectId));
    expect(renewed.leaseToken).toBe(claim.leaseToken);
    expect(renewed.lockedUntil.getTime()).toBe(start.getTime() + 11_000);

    expect(
      await completions.extendEffectLease({
        effectId,
        leaseToken: 'stale-lease-token',
        now: new Date(start.getTime() + 2_000),
      }),
    ).toBe(false);
  });

  it('never shortens a lease when renewal requests complete out of order', async () => {
    const effectId = await createPendingEffect('completion-lease-renewal-monotonic');
    const completions = new AgentOperationCompletionModel(serverDB, userId);
    const start = new Date('2030-06-07T00:00:00.000Z');
    const [claim] = await completions.claimEffects({
      now: start,
      leaseDurationMs: 5_000,
      limit: 1,
    });

    // A later renewal extends the lease. A delayed earlier renewal must not
    // overwrite that later deadline with a shorter one.
    expect(
      await completions.extendEffectLease({
        effectId,
        leaseToken: claim.leaseToken!,
        now: new Date(start.getTime() + 2_000),
        leaseDurationMs: 10_000,
      }),
    ).toBe(true);

    expect(
      await completions.extendEffectLease({
        effectId,
        leaseToken: claim.leaseToken!,
        now: new Date(start.getTime() + 1_000),
        leaseDurationMs: 1_000,
      }),
    ).toBe(true);

    const [renewed] = await serverDB
      .select()
      .from(agentOperationCompletionEffects)
      .where(eq(agentOperationCompletionEffects.id, effectId));
    expect(renewed.lockedUntil.getTime()).toBe(start.getTime() + 12_000);
  });



});
