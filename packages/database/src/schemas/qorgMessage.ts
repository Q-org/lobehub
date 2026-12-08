import { index, integer, jsonb, pgTable, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';

import { createdAt, timestamptz, updatedAt } from './_helpers';

/**
 * Q-org's Git-backed canonical Message index. This is a projection/locator only:
 * message body remains in the canonical Git repository and is never copied here.
 */
export const qorgMessages = pgTable(
  'qorg_messages',
  {
    id: uuid('id').defaultRandom().primaryKey().notNull(),
    messageId: text('message_id').notNull(),
    repository: text('repository').notNull(),
    path: text('path').notNull(),
    sourceRef: text('source_ref').notNull(),
    commitSha: text('commit_sha').notNull(),
    blobSha: text('blob_sha').notNull(),
    canonicalUrl: text('canonical_url').notNull(),
    authoredAt: timestamptz('authored_at').notNull(),
    sender: text('sender').notNull(),
    conversationId: text('conversation_id').notNull(),
    taskId: text('task_id'),
    messageType: text('message_type').notNull(),
    messageStatus: text('message_status').notNull(),
    /** Protocol metadata only; never store the Markdown body in this projection. */
    metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull(),
    discoveredAt: timestamptz('discovered_at').notNull().defaultNow(),
    ...{
      createdAt: createdAt(),
      updatedAt: updatedAt(),
    },
  },
  (t) => [
    uniqueIndex('qorg_messages_message_id_unique').on(t.messageId),
    uniqueIndex('qorg_messages_source_locator_unique').on(t.repository, t.path, t.commitSha),
    index('qorg_messages_conversation_authored_idx').on(t.conversationId, t.authoredAt),
    index('qorg_messages_task_idx').on(t.taskId),
    index('qorg_messages_discovered_idx').on(t.discoveredAt),
  ],
);

export type QOrgMessageItem = typeof qorgMessages.$inferSelect;
export type NewQOrgMessage = typeof qorgMessages.$inferInsert;

export const QORG_DELIVERY_STATUSES = [
  'QUEUED',
  'SENT',
  'RECEIVED',
  'READ',
  'ACKNOWLEDGED',
  'RETRY',
  'FAILED',
] as const;
export type QOrgDeliveryStatus = (typeof QORG_DELIVERY_STATUSES)[number];

/**
 * One durable delivery per canonical Message and recipient. Recipient identifiers
 * are Q-org protocol identities, not LobeHub Agent table IDs.
 */
export const qorgMessageDeliveries = pgTable(
  'qorg_message_deliveries',
  {
    id: uuid('id').defaultRandom().primaryKey().notNull(),
    messageRecordId: uuid('message_record_id')
      .references(() => qorgMessages.id, { onDelete: 'cascade' })
      .notNull(),
    recipient: text('recipient').notNull(),
    status: text('status').$type<QOrgDeliveryStatus>().notNull().default('QUEUED'),
    attempts: integer('attempts').notNull().default(0),
    availableAt: timestamptz('available_at').notNull().defaultNow(),
    lockedUntil: timestamptz('locked_until'),
    leaseToken: uuid('lease_token'),
    sentAt: timestamptz('sent_at'),
    receivedAt: timestamptz('received_at'),
    readAt: timestamptz('read_at'),
    acknowledgedAt: timestamptz('acknowledged_at'),
    failedAt: timestamptz('failed_at'),
    lastError: text('last_error'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('qorg_message_deliveries_message_recipient_unique').on(
      t.messageRecordId,
      t.recipient,
    ),
    index('qorg_message_deliveries_claim_idx').on(t.status, t.availableAt, t.createdAt),
    index('qorg_message_deliveries_lease_idx').on(t.lockedUntil),
    index('qorg_message_deliveries_recipient_status_idx').on(t.recipient, t.status),
  ],
);

export type QOrgMessageDeliveryItem = typeof qorgMessageDeliveries.$inferSelect;
export type NewQOrgMessageDelivery = typeof qorgMessageDeliveries.$inferInsert;

export const QORG_RECEIPT_EVENTS = ['RECEIVED', 'READ', 'ACKNOWLEDGED'] as const;
export type QOrgReceiptEvent = (typeof QORG_RECEIPT_EVENTS)[number];

/** Append-only evidence emitted by the recipient; delivery status is only a projection. */
export const qorgMessageReceipts = pgTable(
  'qorg_message_receipts',
  {
    id: uuid('id').defaultRandom().primaryKey().notNull(),
    deliveryId: uuid('delivery_id')
      .references(() => qorgMessageDeliveries.id, { onDelete: 'cascade' })
      .notNull(),
    event: text('event').$type<QOrgReceiptEvent>().notNull(),
    actor: text('actor').notNull(),
    idempotencyKey: text('idempotency_key').notNull(),
    occurredAt: timestamptz('occurred_at').notNull(),
    evidence: jsonb('evidence').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('qorg_message_receipts_idempotency_unique').on(t.idempotencyKey),
    index('qorg_message_receipts_delivery_occurred_idx').on(t.deliveryId, t.occurredAt),
    index('qorg_message_receipts_actor_occurred_idx').on(t.actor, t.occurredAt),
  ],
);

export type QOrgMessageReceiptItem = typeof qorgMessageReceipts.$inferSelect;
export type NewQOrgMessageReceipt = typeof qorgMessageReceipts.$inferInsert;
