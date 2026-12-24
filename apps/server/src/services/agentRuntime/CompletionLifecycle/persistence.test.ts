// @vitest-environment node
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import { AgentOperationModel } from '@/database/models/agentOperation';
import { MessageModel } from '@/database/models/message';
import { agentOperationCompletions, agentOperations, users } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';

import { persistCompletion } from './persistence';

const serverDB: LobeChatDatabase = await getTestDB();
const userId = 'completion-lifecycle-outbox-test-user';

beforeEach(async () => {
  await serverDB.delete(users);
  await serverDB.insert(users).values({ id: userId });
});

afterEach(async () => {
  await serverDB.delete(agentOperations);
  await serverDB.delete(users);
});

describe('CompletionLifecycle durable producer', () => {
  it('atomically records a terminal event with a minimized final deliverable snapshot', async () => {
    const operationId = 'completion-lifecycle-outbox-created';
    const agentOperationModel = new AgentOperationModel(serverDB, userId);
    await agentOperationModel.recordStart({ operationId });

    const result = await persistCompletion(
      {
        agentOperationModel,
        includeShareVisitor: false,
        messageModel: new MessageModel(serverDB, userId),
        serverDB,
        userId,
      },
      operationId,
      {
        createdAt: new Date('2030-01-01T00:00:00.000Z'),
        cost: { total: 0.25 },
        messages: [
          { content: 'Summarize the result', role: 'user' },
          { content: 'The verified deliverable', id: 'assistant-message-1', role: 'assistant' },
        ],
        metadata: { assistantMessageId: 'assistant-message-1' },
        origin: { userId },
        usage: { llm: { tokens: { input: 10, output: 20, total: 30 } } },
      },
      'done',
    );

    expect(result).not.toBe(false);
    const [operation] = await serverDB
      .select()
      .from(agentOperations)
      .where(eq(agentOperations.id, operationId));
    const [completion] = await serverDB
      .select()
      .from(agentOperationCompletions)
      .where(eq(agentOperationCompletions.operationId, operationId));

    expect(operation.status).toBe('done');
    expect(completion).toMatchObject({
      operationId,
      payloadVersion: 1,
      terminalStatus: 'done',
      payload: {
        assistantMessageId: 'assistant-message-1',
        deliverableText: 'The verified deliverable',
        totalInputTokens: 10,
        totalOutputTokens: 20,
        totalTokens: 30,
        userId,
      },
    });
  });

  it('keeps parked operation states outside the terminal completion outbox', async () => {
    const operationId = 'completion-lifecycle-outbox-parked';
    const agentOperationModel = new AgentOperationModel(serverDB, userId);
    await agentOperationModel.recordStart({ operationId });

    await persistCompletion(
      {
        agentOperationModel,
        includeShareVisitor: false,
        messageModel: new MessageModel(serverDB, userId),
        serverDB,
        userId,
      },
      operationId,
      { origin: { userId }, messages: [] },
      'waiting_for_async_tool',
    );

    const [operation] = await serverDB
      .select()
      .from(agentOperations)
      .where(eq(agentOperations.id, operationId));
    expect(operation.status).toBe('waiting_for_async_tool');
    expect(
      await serverDB
        .select()
        .from(agentOperationCompletions)
        .where(eq(agentOperationCompletions.operationId, operationId)),
    ).toHaveLength(0);
  });
});
