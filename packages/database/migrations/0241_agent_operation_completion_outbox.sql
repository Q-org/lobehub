CREATE TABLE IF NOT EXISTS "agent_operation_completions" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "operation_id" text NOT NULL REFERENCES "agent_operations"("id") ON DELETE cascade,
  "payload_version" integer NOT NULL,
  "terminal_status" text NOT NULL,
  "completion_reason" text,
  "payload" jsonb NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "agent_operation_completions_payload_version_check" CHECK ("payload_version" > 0),
  CONSTRAINT "agent_operation_completions_terminal_status_check" CHECK ("terminal_status" IN ('abandoned', 'done', 'error', 'interrupted'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "agent_operation_completions_operation_unique"
  ON "agent_operation_completions" USING btree ("operation_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agent_operation_completions_created_idx"
  ON "agent_operation_completions" USING btree ("created_at");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "agent_operation_completion_effects" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "completion_id" uuid NOT NULL REFERENCES "agent_operation_completions"("id") ON DELETE cascade,
  "effect_key" text NOT NULL,
  "effect_type" text NOT NULL,
  "payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "status" text DEFAULT 'pending' NOT NULL,
  "attempts" integer DEFAULT 0 NOT NULL,
  "available_at" timestamp with time zone DEFAULT now() NOT NULL,
  "locked_until" timestamp with time zone,
  "lease_token" uuid,
  "last_error" text,
  "completed_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "agent_operation_completion_effects_attempts_check" CHECK ("attempts" >= 0),
  CONSTRAINT "agent_operation_completion_effects_status_check" CHECK ("status" IN ('pending', 'processing', 'completed', 'dead')),
  CONSTRAINT "agent_operation_completion_effects_lease_check" CHECK (
    ("status" = 'processing' AND "lease_token" IS NOT NULL AND "locked_until" IS NOT NULL)
    OR ("status" <> 'processing' AND "lease_token" IS NULL AND "locked_until" IS NULL)
  ),
  CONSTRAINT "agent_operation_completion_effects_completed_at_check" CHECK (
    ("status" = 'completed' AND "completed_at" IS NOT NULL)
    OR ("status" <> 'completed' AND "completed_at" IS NULL)
  )
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "agent_operation_completion_effects_key_unique"
  ON "agent_operation_completion_effects" USING btree ("completion_id", "effect_key");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agent_operation_completion_effects_claim_idx"
  ON "agent_operation_completion_effects" USING btree ("status", "available_at", "created_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agent_operation_completion_effects_lease_idx"
  ON "agent_operation_completion_effects" USING btree ("locked_until");
