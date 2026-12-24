// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { qorgMessageDeliveries, qorgMessageReceipts, qorgMessages } from '../../schemas';
import { QOrgMessageLedgerRepo } from './index';

const db = await getTestDB();
const repo = new QOrgMessageLedgerRepo(db);

const message = (messageId: string) => ({
  messageId,
  repository: 'Q-org/wei-agent',
  path: 'messages/example.md',
  sourceRef: 'main',
  commitSha: 'a'.repeat(40),
  blobSha: 'b'.repeat(40),
  byteSize: 128,
  canonicalUrl: 'https://github.com/Q-org/wei-agent/blob/main/messages/example.md',
  authoredAt: new Date('2026-12-24T00:00:00.000Z'),
  sender: 'agent:sender',
  conversationId: 'conversation:test',
  messageType: 'TASK',
  messageStatus: 'READY',
  metadata: {},
});

afterEach(async () => {
  await db.delete(qorgMessages);
});

describe('QOrgMessageLedgerRepo', () => {
  it('registers a message idempotently without duplicating the canonical row', async () => {
    const first = await repo.registerMessage(message('qorg:test:message:1'));
    const second = await repo.registerMessage(message('qorg:test:message:1'));

    expect(second.id).toBe(first.id);
    expect(await db.select().from(qorgMessages)).toHaveLength(1);
  });

  it('keeps deliveries independent for different recipients', async () => {
    const row = await repo.registerMessage(message('qorg:test:message:2'));
    const first = await repo.ensureDelivery({ messageRecordId: row.id, recipient: 'agent:a' });
    const duplicate = await repo.ensureDelivery({ messageRecordId: row.id, recipient: 'agent:a' });
    const second = await repo.ensureDelivery({ messageRecordId: row.id, recipient: 'agent:b' });

    expect(duplicate.id).toBe(first.id);
    expect(second.id).not.toBe(first.id);
    expect(await db.select().from(qorgMessageDeliveries)).toHaveLength(2);
  });

  it('stores receipts against their delivery and deduplicates idempotency keys', async () => {
    const row = await repo.registerMessage(message('qorg:test:message:3'));
    const delivery = await repo.ensureDelivery({ messageRecordId: row.id, recipient: 'agent:c' });
    const receipt = {
      deliveryId: delivery.id,
      event: 'ACKNOWLEDGED' as const,
      actor: 'agent:c',
      idempotencyKey: 'qorg:test:receipt:1',
      occurredAt: new Date('2026-12-24T00:01:00.000Z'),
      evidence: { authenticated: true },
    };
    const first = await repo.recordReceipt(receipt);
    const duplicate = await repo.recordReceipt(receipt);

    expect(duplicate.id).toBe(first.id);
    expect(await db.select().from(qorgMessageReceipts)).toHaveLength(1);
    expect(first.deliveryId).toBe(delivery.id);
  });
});
