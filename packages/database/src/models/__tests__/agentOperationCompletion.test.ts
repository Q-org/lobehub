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
import { AgentOperationCompletionModel } from '../agentOperationCompletion';
import { AgentOperationModel } from '../agentOperation';

const serverDB: LobeChatDatabase = await getTestDB();
const userId = 'agent-operation-completion-test-user';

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
      operation: { completionReason: 'done', completedAt: new Date() },
      payload: { deliverableText: 'original' },
      effects: [{ effectKey: 'notify:user', effectType: 'notify', payload: { version: 1 } }],
      status: 'done',
    });
    const replay = await completions.recordCompletion('completion-replay', {
      operation: { completionReason: 'done', completedAt: new Date('2026-01-01') },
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
});
