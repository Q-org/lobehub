CREATE TABLE IF NOT EXISTS "qorg_messages" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "message_id" text NOT NULL,
  "repository" text NOT NULL,
  "path" text NOT NULL,
  "source_ref" text NOT NULL,
  "commit_sha" text NOT NULL,
  "blob_sha" text NOT NULL,
  "byte_size" integer NOT NULL,
  "canonical_url" text NOT NULL,
  "authored_at" timestamp with time zone NOT NULL,
  "sender" text NOT NULL,
  "conversation_id" text NOT NULL,
  "task_id" text,
  "message_type" text NOT NULL,
  "message_status" text NOT NULL,
  "metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "discovered_at" timestamp with time zone DEFAULT now() NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "qorg_message_deliveries" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "message_record_id" uuid NOT NULL REFERENCES "qorg_messages"("id") ON DELETE cascade,
  "recipient" text NOT NULL,
  "status" text DEFAULT 'QUEUED' NOT NULL,
  "attempts" integer DEFAULT 0 NOT NULL,
  "available_at" timestamp with time zone DEFAULT now() NOT NULL,
  "locked_until" timestamp with time zone,
  "lease_token" uuid,
  "sent_at" timestamp with time zone,
  "received_at" timestamp with time zone,
  "read_at" timestamp with time zone,
  "acknowledged_at" timestamp with time zone,
  "failed_at" timestamp with time zone,
  "last_error" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "qorg_message_receipts" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "delivery_id" uuid NOT NULL REFERENCES "qorg_message_deliveries"("id") ON DELETE cascade,
  "event" text NOT NULL,
  "actor" text NOT NULL,
  "idempotency_key" text NOT NULL,
  "occurred_at" timestamp with time zone NOT NULL,
  "evidence" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "qorg_messages_message_id_unique" ON "qorg_messages" USING btree ("message_id");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "qorg_messages_source_locator_unique" ON "qorg_messages" USING btree ("repository", "path", "commit_sha");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "qorg_messages_conversation_authored_idx" ON "qorg_messages" USING btree ("conversation_id", "authored_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "qorg_messages_task_idx" ON "qorg_messages" USING btree ("task_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "qorg_messages_discovered_idx" ON "qorg_messages" USING btree ("discovered_at");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "qorg_message_deliveries_message_recipient_unique" ON "qorg_message_deliveries" USING btree ("message_record_id", "recipient");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "qorg_message_deliveries_claim_idx" ON "qorg_message_deliveries" USING btree ("status", "available_at", "created_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "qorg_message_deliveries_lease_idx" ON "qorg_message_deliveries" USING btree ("locked_until");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "qorg_message_deliveries_recipient_status_idx" ON "qorg_message_deliveries" USING btree ("recipient", "status");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "qorg_message_receipts_idempotency_unique" ON "qorg_message_receipts" USING btree ("idempotency_key");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "qorg_message_receipts_delivery_occurred_idx" ON "qorg_message_receipts" USING btree ("delivery_id", "occurred_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "qorg_message_receipts_actor_occurred_idx" ON "qorg_message_receipts" USING btree ("actor", "occurred_at");
