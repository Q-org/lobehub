import { and, eq } from 'drizzle-orm';

import type { LobeChatDatabase } from '../../type';
import {
  qorgMessageDeliveries,
  qorgMessageReceipts,
  qorgMessages,
} from '../../schemas/qorgMessage';
import type {
  NewQOrgMessage,
  NewQOrgMessageDelivery,
  NewQOrgMessageReceipt,
} from '../../schemas/qorgMessage';

/**
 * Durable database ledger for Git-backed Q-org messages.
 *
 * This repository stores locators and delivery evidence only. It deliberately
 * has no scheduler, network, inbox, runtime, or ACK-authentication side effects.
 */
export class QOrgMessageLedgerRepo {
  constructor(private readonly db: LobeChatDatabase) {}

  /** Register a canonical message once, keyed by the protocol message_id. */
  registerMessage = async (input: NewQOrgMessage) => {
    const [inserted] = await this.db
      .insert(qorgMessages)
      .values(input)
      .onConflictDoNothing({ target: qorgMessages.messageId })
      .returning();

    if (inserted) return inserted;

    const [existing] = await this.db
      .select()
      .from(qorgMessages)
      .where(eq(qorgMessages.messageId, input.messageId))
      .limit(1);

    if (!existing) throw new Error(`Q-org message registration conflicted without a row: ${input.messageId}`);
    return existing;
  };

  findMessage = async (messageId: string) => {
    const [row] = await this.db
      .select()
      .from(qorgMessages)
      .where(eq(qorgMessages.messageId, messageId))
      .limit(1);
    return row ?? null;
  };

  /** Create one independent durable delivery per message/recipient pair. */
  ensureDelivery = async (input: NewQOrgMessageDelivery) => {
    const [inserted] = await this.db
      .insert(qorgMessageDeliveries)
      .values(input)
      .onConflictDoNothing({
        target: [qorgMessageDeliveries.messageRecordId, qorgMessageDeliveries.recipient],
      })
      .returning();

    if (inserted) return inserted;

    const [existing] = await this.db
      .select()
      .from(qorgMessageDeliveries)
      .where(
        and(
          eq(qorgMessageDeliveries.messageRecordId, input.messageRecordId),
          eq(qorgMessageDeliveries.recipient, input.recipient),
        ),
      )
      .limit(1);

    if (!existing) throw new Error('Q-org delivery conflicted without a row');
    return existing;
  };

  /** Append a receipt once per idempotency key; callers authenticate the actor first. */
  recordReceipt = async (input: NewQOrgMessageReceipt) => {
    const [inserted] = await this.db
      .insert(qorgMessageReceipts)
      .values(input)
      .onConflictDoNothing({ target: qorgMessageReceipts.idempotencyKey })
      .returning();

    if (inserted) return inserted;

    const [existing] = await this.db
      .select()
      .from(qorgMessageReceipts)
      .where(eq(qorgMessageReceipts.idempotencyKey, input.idempotencyKey))
      .limit(1);

    if (!existing) throw new Error('Q-org receipt conflicted without a row');
    return existing;
  };
}
