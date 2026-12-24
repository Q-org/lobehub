# Agent Operation Completion Outbox — Implementation Design

- Status: Proposed design
- Date: 2026-12-24
- Parent decision: [ADR 0003](./adr/0003-durable-operation-completion-recovery.md)
- Scope: `Q-org/lobehub` on `feat/qorg-message-ledger-db`

## 1. Findings from repository reuse audit

This design deliberately reuses two existing PostgreSQL delivery implementations:

| Existing implementation | Reusable contract | What completion needs to add |
|---|---|---|
| `packages/database/src/schemas/ftsSearchSyncOutbox.ts` + `packages/database/src/repositories/ftsSearchSyncOutbox/index.ts` | `available_at`, `attempts`, `locked_until`, bounded retry/backoff, lease-expiry recovery, `FOR UPDATE SKIP LOCKED`, exact lease fencing, dead-letter visibility | Immutable operation completion identity and a durable replay payload / effect ledger |
| `packages/database/src/schemas/qorgMessage.ts` (`qorg_message_deliveries`) | Per-recipient delivery identity, status, attempts, availability, lease token, sent/failed timestamps and error | Per-effect completion identity rather than per-recipient identity |

Do not introduce a second queue abstraction or Redis-only retry list. Reuse the SQL claim/lease/fencing approach and repository test conventions from FTS Search Sync, but do not copy its coalescing semantics: completion events are immutable and must never be overwritten by a newer revision for the same operation.

## 2. Payload audit

The field-level source audit and secret/idempotency boundaries are documented in [Completion Payload Audit](./operation-completion-payload-audit.md). This audit is a prerequisite to choosing the immutable v1 payload; do not serialize the live runtime state wholesale.

## 3. Existing completion transaction boundary

Current source facts:

- `AgentOperationModel.recordCompletion()` in `packages/database/src/models/agentOperation.ts` remains the compatibility wrapper. It now delegates to `recordCompletionInTransaction(tx, operationId, params)`, which accepts the repository's exported Drizzle `Transaction` type, locks the operation row with `FOR UPDATE`, validates the allowed prior status, and returns the previous status plus operation provenance. This enables a caller-owned transaction to include the terminal CAS and future completion/outbox inserts atomically.
- Focused database tests were added for caller-transaction commit/rollback and competing terminal statuses. They are source changes only; test execution and type checking have not been performed in this environment.
- `CompletionLifecycle.persistCompletion()` in `apps/server/src/services/agentRuntime/CompletionLifecycle/persistence.ts` now calls `AgentOperationCompletionModel.recordCompletion()` for settled terminal statuses. For ordinary terminal transitions, the model owns one transaction that performs the operation CAS and inserts the immutable completion event. A separately pre-claimed terminal outcome (currently stale-run abandonment) may create its missing event only when the caller passes explicit `terminalClaimed` proof; ordinary late callbacks still cannot synthesize an event for legacy terminal rows. The worker-effect list is currently empty because production side-effect handlers have not yet been migrated. Parked statuses continue through the legacy operation model path because they are resumable and are not completion events. Topic/thread projections and downstream lifecycle work remain outside this transaction and retain their existing best-effort/retry semantics.
- `CompletionLifecycle.dispatchHooks()` in `apps/server/src/services/agentRuntime/CompletionLifecycle/index.ts` performs a long sequence after terminal persistence: intervention handling, thread settlement, run-slot and fee settlement, hook dispatch, user recall, verify-card / verify scheduling, file-work registration, and error-message updates.
- `completeOperation()` currently returns `Promise<void>`; a retryable persistence result is consumed inside `dispatchHooks()` and is invisible to the caller.
- `state.host.hooks` is used by hook dispatch. In queue mode serialized hooks can be supplied to synthetic completion input, while in-process state may carry richer runtime-only data. A durable worker cannot assume either an in-memory hook registration or a Redis snapshot will still exist.

Therefore, the first implementation change must extract a transaction-aware terminal CAS primitive. It must accept the caller's Drizzle transaction (or a transaction-scoped repository) and return the same winner/provenance information. Keep a convenience wrapper for existing callers if needed, but the completion persistence boundary must own the transaction that includes both the CAS and outbox insert.

## 4. Proposed durable records

Prefer one immutable completion event plus per-effect delivery rows. This separates the terminal winner from independently retryable side effects.

### 4.1 `agent_operation_completions`

One row per winning terminal transition:

- `id`: UUID primary key.
- `operation_id`: FK to `agent_operations.id`; unique for the terminal completion event. Parked states are excluded unless a separately named park event is explicitly required.
- `terminal_status`, `completion_reason`: canonical winning outcome.
- `user_id`, `workspace_id`, `topic_id`, `thread_id`, `agent_id`, `parent_operation_id`: scoped immutable provenance needed by consumers.
- `payload_version`: integer for forward-compatible payload decoding.
- `payload`: JSONB containing only the minimum immutable lifecycle snapshot required to replay the defined effects.
- `created_at`, `updated_at`.

The operation CAS and completion event insert MUST commit or roll back together. A conflicting terminal callback must not create a second event. A same-status replay must return the existing event identity rather than overwrite its original payload.

### 4.2 `agent_operation_completion_effects`

One row per required or explicitly retryable effect:

- `id`: UUID primary key.
- `completion_id`: FK to `agent_operation_completions.id`.
- `effect_key`: stable semantic name, e.g. `on_complete_hook:<hook-id>`, `on_error_hook:<hook-id>`, `thread_settlement`, `verify_schedule`.
- `status`: `pending | delivered | dead`.
- `attempts`, `available_at`, `locked_until`, `lease_token`.
- `delivered_at`, `dead_at`, `last_error`.
- Unique constraint on `(completion_id, effect_key)`; claim and settlement indexes following the FTS outbox pattern.

If a separate effect table is not justified by the first narrow slice, a single outbox row may be used initially only if the worker can persist per-effect progress without replaying already successful non-idempotent effects. Do not ship a one-row all-or-nothing dispatcher that repeats every side effect after a partial failure.

## 5. Replay payload and secret handling

The payload must be sufficient to rebuild a deterministic completion event after Redis and process memory are gone. It should include stable identifiers and the final user-facing event fields needed by consumers, not a copy of the entire runtime snapshot by default.

Before implementation, audit each field currently read by `buildLifecycleEvent()`, `hookDispatcher.dispatch()`, recall, verify, and file-work registration. Classify each as:

1. Reconstructible from durable database rows.
2. Safe and necessary to snapshot into the completion payload.
3. Runtime-only and therefore not eligible for durable replay without a separate persistence change.

Serialized hooks require special handling. Hook configuration may contain inline authorization headers (the existing `recordStart()` code explicitly avoids logging these). Do not duplicate credentials into an unprotected JSONB payload or logs. Prefer durable hook identity plus a protected credential reference; if current hook definitions only exist in runtime state, add an encrypted/versioned representation with strict access controls and retention policy before claiming restart-safe hook delivery.

Payload schema changes must be versioned. A worker must fail closed on an unknown payload version and surface it as an actionable dead letter rather than silently skipping effects.

## 6. Effect classification before worker implementation

The current lifecycle mixes required external delivery, durable database projection, and best-effort work. They must not share one retry policy.

| Current effect | Initial classification | Required safety property |
|---|---|---|
| Critical `hookDispatcher` delivery | Required / retryable | Stable hook identity, provider idempotency key or durable receipt, bounded retry and dead-letter alert |
| Terminal operation row | Authoritative, not a worker effect | CAS winner and completion event atomic in one DB transaction |
| Thread settlement and topic running/usage projection | Durable projection | Conditional ownership checks; replay must converge without regressing a newer run |
| Run-slot release and fee settlement | Required accounting / resource effects | Existing operation-key idempotency must be proven or added before replay |
| Verify schedule / verify card | Required handoff with independent durable state | Reuse verify-run uniqueness and schedule deduplication; worker must distinguish already scheduled from failed |
| Agent Signal event / user recall | Best-effort or separately retryable product delivery | Explicit product SLO; no accidental blocking of terminal truth |
| File Work registration | Durable projection | Reuse existing source identity and idempotency; do not duplicate Works |
| Error-message update | Durable projection | Conditional update keyed by operation/message identity |

This table is a starting classification, not proof that every effect already satisfies the stated idempotency property. Each existing implementation must be inspected and tested before moving it to a retrying worker.

### 6.1 User completion recall audit (2026-12-24)

The first candidate, `recallUserOnCompletion`, is **not ready for Outbox migration**:

- `apps/server/src/services/agentRuntime/CompletionLifecycle/recall.ts` gates delivery by resolving the operation trigger and excluding child runs. The allowlist is Chat, Cron, Scheduled, McpEvent, and Webhook; unknown trigger is intentionally allowed for human-approval continuations.
- `CompletionLifecycle.dispatchHooks()` invokes recall only for success-like reasons, excludes sub-agents, group members, and Agent Share visitor runs, and currently launches it fire-and-forget. A failure is logged as non-fatal; there is no durable retry receipt at this call site.
- The imported business contract resolves to `packages/business-server/src/agent-run/notifyAgentRunCompleted.ts`, whose default implementation is an empty no-op. The repository source inspected here therefore does not establish a production push/inbox transport, provider idempotency key, or delivery receipt. It is not safe to invent a durable effect handler around this abstraction or claim that a retry would reach a user exactly once.
- The candidate event inputs (operationId, userId, workspaceId, topicId, agentId, duration, final assistant text) can be minimized and reconstructed from the completion payload, but payload availability alone does not make the external delivery idempotent.

**Decision:** leave recall on its existing best-effort path and do not enqueue a recall effect yet. Revisit only after a concrete deployment implementation of `notifyAgentRunCompleted` is identified and its transport provides either a stable idempotency key based on `operationId` or a durable consumer-side receipt. Required follow-up tests: duplicate invocation with the same operation id, crash after provider acceptance but before outbox ACK, and retry after process restart. Until then, enabling a worker handler would either be a no-op or risk duplicate user notifications.

### 6.2 Lifecycle webhook delivery audit (2026-12-24)

The critical webhook path is more concrete than user recall, but it is **not yet safe to move wholesale into the completion Outbox**:

- `HookDispatcher.dispatchHooks()` resolves webhook definitions from the operation's serialized `host.hooks` (queue mode) or in-process registrations (local mode), builds the projected payload, and calls `deliverWebhook()`. Local function handlers are process-local and cannot be replayed by a durable worker.
- `deliverWebhook()` supports direct HTTP `fetch` and QStash publication. Direct fetch treats any 2xx as accepted and discards the response body; it has no receiver receipt or idempotency contract. QStash accepts an optional `deduplicationId`, but the current `HookDispatcher` call site passes only webhook config and payload, so lifecycle retries do not currently supply a stable deduplication key. QStash's optional provider deduplication is not a durable consumer receipt and cannot establish exactly-once delivery.
- A webhook with `fallback: 'none'` is classified as critical: failures are surfaced as `CriticalHookDeliveryError` and propagated after terminal persistence. Other webhook failures are logged and non-fatal. This is useful delivery policy, but not durable per-hook progress: if one hook succeeds and a later critical hook fails, replay may call the successful hook again.
- Webhook headers can contain inline values or environment templates. Templates are resolved at send time from explicitly allowlisted environment variables; the server environment hook uses `AGENT_HOOK_WEBHOOK_TOKEN` as a template. Caller-supplied serialized hook configs are stored in runtime state and may include inline authorization headers. A completion payload must not snapshot these raw configs or resolved headers. A restart-safe effect needs a protected credential reference / versioned configuration source, not a copied header map.
- The event builder can enrich webhook payloads with user email at delivery time and applies event-field projection/redaction. A durable worker must preserve those projection rules and avoid persisting unselected event data or `finalState`.

**Implemented follow-up (2026-12-24):** `HookDispatcher` now passes a deterministic `operationId:hookId:hookType` key to `deliverWebhook` for `onComplete` and `onError`; the transport encodes it through the existing QStash deduplication helper. Tests cover stable keys for both terminal event types and confirm non-terminal hooks do not receive the terminal key. This narrows duplicate risk for QStash retries only; it does not change direct-fetch semantics or establish receiver-side exactly-once delivery. The tests are authored but not executed.

**Decision:** do not migrate the entire hook list as one Outbox effect. Before the first webhook effect, split one webhook into its own durable effect row keyed by `completionId + hookId + hookType`, snapshot only the already-projected immutable event payload, resolve hook configuration through a protected stable reference, and require receiver idempotency/receipt semantics. For QStash-only delivery, pass a deterministic deduplication ID derived from operation ID, hook ID, and terminal hook type as an additional best-effort guard; direct-fetch delivery must remain explicitly at-least-once unless the receiver implements an idempotency receipt. Add tests for partial multi-hook success followed by critical failure, replay after process restart, same-key duplicate delivery, config/credential rotation, and redaction. No production handler is registered until these conditions are met.

## 7. Transaction and worker sequence

1. Build and validate the immutable completion payload while the caller still has the authoritative state.
2. Begin one database transaction.
3. Lock and validate the operation row using the existing terminal CAS rules.
4. If another terminal owner won, return the durable winner and do not enqueue this caller's effects.
5. If this call wins, write the terminal operation row, completion event, and the initial effect rows in the same transaction.
6. Commit. Only now may the producer release transient runtime resources or discard trace partials.
7. Worker claims effect rows using `FOR UPDATE SKIP LOCKED`, increments attempts, assigns an unguessable lease token and expiry, then commits the claim.
8. Execute one effect outside the claim transaction.
9. Acknowledge or retry using `completion_id + effect_key + lease_token` fencing. A stale worker cannot settle a newer lease.
10. A recovery sweep reclaims expired leases. Exhausted or permanent failures become visible dead letters with redacted error summaries.

Do not hold a database transaction open while making HTTP/webhook calls.

## 8. Schema foundation implemented

The first persistence layer is now represented in Drizzle schema and migration:

- `agent_operation_completions`: one immutable, versioned payload per operation, enforced by a unique operation id.
- `agent_operation_completion_effects`: independently tracked effects with stable effect keys, attempts, availability, lease token/expiry, terminal status, and per-effect payload.
- Completion events have database checks for positive payload versions and terminal-only statuses (`abandoned`, `done`, `error`, `interrupted`).
- Effect rows have database checks for valid status, non-negative attempts, lease-state consistency, and completion timestamp consistency.
- Both tables are linked to their parent records with cascading foreign keys; the completion event is unique per operation and each effect key is unique within its event.
- `AgentOperationCompletionModel.recordCompletionInTransaction()` now shares the operation row lock/CAS transaction with immutable event insertion and initial effect insertion.
- First terminal transition creates one event and its effect rows; same-status replay returns the original event/effects without replacing payloads; a conflicting terminal writer cannot create a second event.
- A legacy terminal operation with no event is deliberately left without a synthetic event: a later callback cannot prove that its payload is the original winning completion.
- The repository accepts only settled statuses and supplies owner/workspace identity from its constructor. Payload remains a constrained v1 snapshot, not a replay-complete representation of every lifecycle effect.

Files:
- `packages/database/src/schemas/agentOperationCompletion.ts`
- `packages/database/migrations/0241_agent_operation_completion_outbox.sql`
- `packages/database/migrations/meta/_journal.json`
- `packages/database/src/models/agentOperationCompletion.ts`
- `packages/database/src/models/__tests__/agentOperationCompletion.test.ts`
- `packages/database/src/index.ts`

The transactional repository, database worker primitives, and an injectable polling worker are implemented. `claimEffects()` leases pending rows and reclaims expired leases under `FOR UPDATE SKIP LOCKED`, increments attempts, and assigns a fresh UUID fencing token. `extendEffectLease()` renews only the matching unexpired token; `acknowledgeEffect()` and `retryEffect()` likewise require the current unexpired token. Retry uses bounded exponential backoff and dead-letters after the attempt budget. `CompletionOutboxWorker` provides single-flight polling, bounded batches, lease renewal during long handlers, safe error redaction, and handler registration by effect type. Missing handlers are dead-lettered rather than silently acknowledged. Tests cover the database repository/lease protocol, proven pre-claimed terminal event creation, CompletionLifecycle producer snapshots and parked-state exclusion, handler dispatch, redacted failures, lost leases, and overlapping poll ticks, but have not been executed. The worker is exported for integration but is not yet started by server boot and no production effect handlers are registered; the terminal completion producer is now connected to `CompletionLifecycle` and writes immutable completion events atomically with the operation terminal CAS; migration application, typecheck, build, and end-to-end recovery remain unverified. Lease fencing prevents stale workers from settling rows, but cannot undo an external side effect already started by a worker whose lease later expires. Effect handlers must therefore be idempotent; delivery is at-least-once, not exactly-once.

## 9. Narrow implementation order

1. **Payload audit only**: document every field read by the current completion lifecycle and prove which are durable/reconstructible. No schema change yet.
2. **Transaction primitive**: make the existing operation terminal CAS transaction-aware; add DB concurrency tests proving only one winner.
3. **Schema + repository**: completion event/effect tables and the transaction-aware terminal repository are implemented. Remaining work: server boot wiring, production effect handlers/effect definitions, migration application, and executed concurrency/recovery tests for competing workers, lease expiry, stale lease fencing, retry backoff, and dead letters.
4. **Worker**: add one bounded drain service and an explicit runtime/cron/queue trigger. Ensure both QStash and local deployments can invoke it; do not depend on an HTTP request staying alive.
5. **First effect migration**: move only one well-understood idempotent effect at a time, starting with a critical webhook path after its provider idempotency contract is verified.
6. **Lifecycle integration**: change callers to distinguish `durably_enqueued`, `already_won`, and `retryable_not_enqueued`. A terminal producer may acknowledge only after durable enqueue; it must not treat a swallowed retryable result as success.
7. **Remove process-local recovery assumptions** only after restart and partial-effect replay tests pass.

## 10. Required tests and acceptance

- Two concurrent terminal callbacks with different statuses: exactly one operation winner and exactly one completion event.
- Same-status replay preserves the first payload/effects; conflicting terminal status cannot enqueue a second event.
- A legacy terminal operation without an outbox event is not backfilled from an untrusted late callback.
- Transaction rollback: neither terminal status nor completion event/effects remain committed.
- Two workers claim concurrently: no effect is concurrently owned by both.
- Expired lease and stale worker: only the current lease token can acknowledge/retry.
- Crash after external delivery but before acknowledgement: provider idempotency or consumer receipt prevents duplicate effect.
- Crash after some effects succeeded: only pending effects replay.
- Redis unavailable / process restart: worker can reconstruct all required effect inputs from durable rows.
- Secret redaction: hook credentials never appear in logs, telemetry, dead-letter summaries, or unprotected payloads.
- Parked statuses: async-tool/client parks do not create terminal completion events; human-intervention park behavior remains explicit and tested.
- QStash and local mode: both reach the same durable worker contract without re-running an Agent step.

The schema, migration, transaction-aware completion repository, database claim/ack/retry primitives, and injectable polling worker described in section 8 are implemented. Repository/worker tests are authored but not executed. The worker is not started by server boot and no production effect handler/effect definition is registered. The terminal producer is connected to `CompletionLifecycle` for settled statuses and captures a minimized final assistant text/usage snapshot; parked statuses deliberately bypass it. Producer and worker tests are authored but not executed. Migration application, typecheck, build, and end-to-end recovery remain unverified. Side-effect delivery remains at-least-once and requires idempotent handlers.

### 6.3 Persisted webhook configuration and credential-reference audit (2026-12-24)

The current hook configuration is durable in more than one runtime-facing form, but that does **not** establish a safe, independently addressable credential source for an Outbox worker:

- `AgentOperationModel.recordStart()` persists caller-supplied operation `metadata` in the `agent_operations` JSONB column. `CompletionLifecycle.recordStart()` explicitly inspects `metadata._hooks` when suppressing potentially sensitive database-error logging. The serialized hook contract is also carried in `AgentState.host.hooks` for runtime restore. These are operation/runtime snapshots, not a versioned webhook-configuration registry.
- `packages/types/src/agentHook.ts` defines `AgentHookWebhookConfig`. Its schema permits `url`, `headers`, `body`, `allowedEnvVars`, `delivery`, `fallback`, `eventFields`, and timeout policy. It rejects URL username/password and non-HTTP(S) absolute URLs, but does not reject secret-bearing URL query parameters, inline authorization header values, or secret-like values in body fields. Therefore schema validity is not proof that a serialized config is safe to copy into another JSONB payload.
- `apps/server/src/services/agentRuntime/hooks/httpWebhook.ts` resolves header templates at send time. The resolver checks each referenced variable against the config's `allowedEnvVars` and the worker process environment. That list is supplied with the hook config; it is not itself a credential reference, authorization policy, or durable secret-store lookup.
- `apps/server/src/services/agentRuntime/hooks/serverHooks.ts` constructs the server-owned hook from environment configuration and uses the template `${AGENT_HOOK_WEBHOOK_TOKEN}`. This is a useful deployment-owned pattern, but it does not solve arbitrary user/agent hook configuration, URL secret handling, configuration rotation, or worker authorization for a persisted operation.
- Local function handlers remain process-local and cannot be reconstructed by a worker after restart. They must not be serialized as durable webhook effects.

**Decision:** no credential table, webhook-config registry, or webhook Outbox effect is introduced by this audit. The source inspected establishes operation metadata/runtime-state persistence and environment-template resolution, but not a general protected, versioned configuration reference with ownership checks and restart-safe secret resolution. Do not copy raw `_hooks`, URL strings, headers, or body values into completion/effect payloads.

**Prerequisite for a future webhook effect slice:** identify and reuse an existing authoritative secret/configuration store, or obtain an explicit product/security decision to introduce one. The contract must provide an opaque stable config ID plus immutable version, user/workspace ownership checks, worker-scoped read authorization, secret resolution at delivery time, rotation semantics, and deletion/retention behavior. Before registration, add validation/redaction that rejects or safely handles secret-bearing URL query values and inline credential headers; preserve only environment variable names where the worker's deployment policy independently allowlists them. Persist the projected event payload separately from the config reference. A config version change must not silently mutate an already-enqueued effect's delivery target or credentials.

Required tests before enabling the handler: no credentials in completion/effect payloads or diagnostics; cross-workspace reference access is denied; worker restart resolves the same config version; rotation has explicit old-version/new-version semantics; deleted/revoked references fail closed; duplicate delivery uses a stable provider/receiver idempotency contract; and partial multi-hook success does not replay acknowledged effects.

### 6.4 Existing encrypted credential storage reuse audit (2026-12-24)

A follow-up source inspection located the actual implementation and traced the authenticated settings write path. The existing User Key Vault is a user-scoped encrypted blob, not a per-secret credential service.

- `apps/server/src/modules/KeyVaultsEncrypt/index.ts` implements `KeyVaultsGateKeeper`. It reads `KEY_VAULTS_SECRET` and optional `KEY_VAULTS_FALLBACK_SECRET` from server DB configuration, imports 16/24/32-byte base64 keys as AES-GCM keys, and encrypts with a fresh 12-byte IV. The stored text format is `iv:authTag:ciphertext` in hex. Decryption tries the active key, then the configured fallback key, and reports an unauthentic result if neither succeeds. The inspected format does not bind ciphertext to a user/workspace through AES-GCM additional authenticated data; the user association is enforced by the database access path, not cryptographically encoded in the ciphertext.
- `KeyVaultsGateKeeper.getUserKeyVaults(encryptedKeyVaults, userId)` decrypts the complete blob and parses the complete JSON object as `UserKeyVaults`. The `userId` is used in parse-error logging; it is not a per-secret authorization argument. There is no typed lookup by secret ID, immutable version, workspace scope, or revocation state in this API.
- `apps/server/src/routers/lambda/user/settings.ts` implements `updateSettings`. It detects field presence separately from truthiness, so an explicit `keyVaults: null` clears the stored blob, while an update omitting `keyVaults` leaves it untouched. When supplied with a value, it serializes the entire object with `JSON.stringify`, encrypts it through `KeyVaultsGateKeeper.initWithEnvKey().encrypt()`, then writes the ciphertext through `ctx.userModel.updateSetting()`.
- The write route is protected by `userProcedure` from `apps/server/src/routers/lambda/user/procedures.ts`. That procedure is authenticated and constructs `UserModel(ctx.serverDB, ctx.userId)`, binding the write to the authenticated user. Restricted API keys must additionally have `model:write` to modify or clear credential-bearing `keyVaults`/market fields; full-access API keys pass this scope check. Workspace RBAC checks in `updateSettings` apply to selected owner/member setting fields after credential fields are removed from that check, so they do not turn this personal Key Vault into a workspace-owned secret store.
- `UserModel.getUserState()` and `UserModel.getUserApiKeys()` invoke an injected decryptor for the complete blob. The concrete service adapter `apps/server/src/services/user/index.ts` passes `KeyVaultsGateKeeper.getUserKeyVaults` to `UserModel.getUserApiKeys()`. This proves a server-side decrypt path for a user API-key retrieval service, but not a durable Outbox worker contract or a narrowly scoped authorization API.
- The separate `api_keys` table/model stores LobeHub-issued API keys, with encrypted `key` and lookup `key_hash`; its ownership filtering is not a reason to place arbitrary third-party webhook credentials in that table.

**Decision:** reuse the GateKeeper's AES-GCM implementation only as a cryptographic implementation reference, not as an approved webhook credential source. Do not let an Outbox worker decrypt the entire User Key Vault blob, inspect arbitrary provider fields, or use guessed key names. The current blob is user-scoped, whole-object, and has no per-secret identity/version, workspace ownership, worker authorization, or revocation contract. If future product requirements explicitly permit sharing an existing user-owned credential with a webhook, design a narrow adapter with explicit owner consent, stable secret identity/version, workspace binding, worker-scoped authorization, rotation/revocation semantics, and no exposure of unrelated vault entries. Otherwise, obtain a separate security decision before adding credential storage. Do not register a production webhook effect until that contract exists.

Verified source files:
- `apps/server/src/modules/KeyVaultsEncrypt/index.ts`
- `apps/server/src/routers/lambda/user/settings.ts`
- `apps/server/src/routers/lambda/user/procedures.ts`
- `apps/server/src/services/user/index.ts`
- `packages/database/src/models/user.ts`
- `packages/database/src/schemas/user.ts`
- `packages/database/src/models/apiKey.ts`
- `packages/database/src/schemas/apiKey.ts`

No schema, credential storage, or production webhook handler is added by this audit. Source inspection only; no tests, typecheck, or build were run.

### 6.5 Connector and Agent Account credential reuse audit (2026-12-24)

The repository has narrower encrypted credential models than the personal User Key Vault. They are materially better reuse candidates, but their domain and authorization contracts must remain intact.

- `packages/database/src/schemas/connector.ts` stores encrypted MCP connector credentials in `user_connectors.credentials`. The row is bound to `userId`, optional `workspaceId`, optional `agentId`, connector identity, status, and visibility. The schema documents AES-GCM encryption through `KeyVaultsGateKeeper`; `tokenExpiresAt` is separately indexed for background OAuth refresh.
- `apps/server/src/routers/lambda/connector/procedures.ts` constructs `ConnectorModel` and `ConnectorLinkModel` with the authenticated user, current workspace, and a server-configured `KeyVaultsGateKeeper`. This is a request-scoped adapter, not evidence of a worker-scoped principal or a durable authorization contract.
- `packages/database/src/models/connectorScope.ts` defines management access and runtime access separately. Management access uses workspace visibility (shared rows are visible to workspace members; private rows remain with their creator). Runtime access is stricter: private connector credentials are available only to the owner's private agent in its own direct, non-shared topic; shared conversations and share/channel/bot transcripts do not inherit those credentials. An Outbox worker must not replace these rules with a simple workspace ID check.
- `packages/database/src/models/connectorLink.ts` stores multiple OAuth accounts encrypted together in the connector row. `listByConnectorIds(ids)` scopes rows using the model's user/workspace context, decrypts the connector's stored account collection, and returns decrypted link credentials. `findById(connectorId, linkId)` selects a link from that collection; link IDs are unique only within a connector. This API is therefore not a narrow one-secret read: using it in a worker can decrypt every OAuth account attached to the selected connector. It also returns live token material and must not be serialized into completion/effect payloads or exposed to models/client responses.
- `packages/database/src/models/connector.ts` provides scoped connector lookups and decrypts connector rows through the injected gatekeeper. It supports both static connector credentials and OAuth-backed rows. Credential reads must preserve the connector's owner/workspace/agent resolution and the existing OAuth refresh serialization; bypassing those rules risks using a stale, revoked, or wrong-account token.
- `packages/database/src/models/agentAccount.ts` is a more explicit narrow-read pattern: `getCredential(id)` selects only the requested account's encrypted credential and applies `buildWorkspaceWhere` plus `agentUsableBy` for owner/workspace/agent visibility. List/detail views omit the ciphertext entirely. `revoke()` purges the credential by default. However, the method is an agent identity-asset API (mail, wallet, service login), not a generic webhook-secret API; it is constructed with a user/workspace principal and an injected gatekeeper. Also, `revoke({ purgeCredential: false })` is supported and `getCredential()` itself does not add a revoked-status predicate, so callers cannot treat the ID lookup alone as proof that an account is live.

**Decision:** do not make arbitrary webhook delivery consume Connector OAuth tokens or Agent Account credentials. Connector's multi-account decrypt API is broader than the desired least-privilege read, and its runtime scope includes topic/agent visibility semantics that a background worker must deliberately preserve. AgentAccount demonstrates a useful narrow credential API, but its identity-asset lifecycle is not interchangeable with user-configured outbound webhook authentication. These systems are implementation references, not approved credential sources for lifecycle webhooks.

A future worker integration must define an explicit effect-to-credential binding and worker principal. At minimum it must persist only an opaque credential reference plus immutable version; re-authorize owner, workspace, agent and visibility at delivery time; check connection/account status and revocation; retrieve only the selected secret; coordinate token refresh where relevant; redact credentials from logs/errors; and define behavior for credential rotation/deletion while an effect is pending. Until that contract is approved, keep webhook credentials out of Outbox payloads and do not register a production webhook effect.

Verified source files:
- `packages/database/src/schemas/connector.ts`
- `packages/database/src/models/connector.ts`
- `packages/database/src/models/connectorLink.ts`
- `packages/database/src/models/connectorScope.ts`
- `apps/server/src/routers/lambda/connector/procedures.ts`
- `packages/database/src/schemas/agentAccount.ts`
- `packages/database/src/models/agentAccount.ts`

No schema, credential storage, or production webhook handler is added by this audit. Source inspection only; no tests, typecheck, or build were run.

### 6.6 Hook configuration lifecycle, ownership, and snapshot audit (2026-12-24)

This pass traced the dispatcher, serialized contract, lifecycle persistence, and server-owned environment hook. It did **not** establish a user-facing CRUD API or a durable, independently authorized webhook configuration registry.

- `apps/server/src/services/agentRuntime/hooks/HookDispatcher.ts` is an execution adapter. `register(operationId, hooks)` validates the supplied batch and stores it in a process-local map; `getSerializedHooks(operationId)` projects webhook-only hooks into the wire format; queue-mode dispatch restores those serialized hooks from `AgentState.host.hooks`. There is no owner, workspace, role, or actor parameter in this registration API, and no create/update/delete operation for a durable hook resource here. Validation establishes shape, not authority to configure the destination or credentials.
- Hook identity is caller-supplied `id`. The dispatcher requires a string and merges by reserved server prefix, but the inspected contract does not provide a registry-issued immutable identity, configuration version, revision history, or revocation state. A stable hook ID therefore identifies a callback within a runtime snapshot; it does not identify an authorized, versioned credential binding.
- `packages/types/src/agentHook.ts` permits arbitrary webhook `url`, `headers`, and `body` values, plus caller-provided `allowedEnvVars`. URL validation rejects credentials embedded as URL username/password and rejects non-HTTP(S) absolute URLs, but it does not reject secret-bearing query strings or inline authorization header/body values. `allowedEnvVars` only authorizes template expansion against the worker's process environment; it is not a separate deployment allowlist or secret reference. Consequently a valid serialized hook can still contain secret material.
- `apps/server/src/services/agentRuntime/CompletionLifecycle/index.ts` confirms that operation metadata may include `_hooks`; the error path deliberately avoids logging DB errors with bound metadata because hook configuration may contain inline authorization headers. The same lifecycle builds synthetic restore state with `host.hooks`, and retains those snapshots across async-tool/human-intervention continuations and queue redelivery. This is an operation-scoped execution snapshot, not a pointer to a live configuration record.
- Snapshot semantics are therefore effectively copy-at-operation/continuation time: an already-started operation can continue with the serialized hook values it carries even if some upstream agent configuration changes. The inspected files do not expose a version check or revocation lookup during dispatch. This is useful for deterministic execution but means configuration edits/deletion cannot be assumed to revoke in-flight callbacks.
- `apps/server/src/services/agentRuntime/hooks/serverHooks.ts` is a distinct deployment-owned source. It derives hooks from server environment configuration, uses stable reserved IDs under `server-env-webhook:`, and injects the environment token through a template. `mergeServerHooks` removes serialized entries with that reserved prefix and replaces them with the current server configuration. These IDs and values are server-owned, not user-editable configuration.
- Local function handlers are a third category: they exist only in the in-process `HookDispatcher` map and are not part of the serialized webhook shape. They cannot be reconstructed as durable worker effects after process restart. Runtime tool interceptors are separately registered as server-created local handlers and must not be accepted as user wire configuration.

**Authorization finding:** within the inspected hook subsystem there is no authenticated owner/workspace/agent-scoped API that creates, validates, versions, revokes, and authorizes arbitrary webhook destinations or credentials. The operation/runtime state is already associated with a user/workspace elsewhere, but that association alone is not proof that every serialized URL/header/body was approved by the relevant owner or workspace role. This audit does not claim that no upstream UI/config path exists anywhere in the repository; it establishes that the dispatcher and lifecycle persistence layer do not enforce such a contract, and the inspected files do not identify a canonical hook CRUD authority.

**Decision:** keep three sources separate: (1) user/agent-provided serialized webhook hooks, whose authoritative write/permission path remains unproven; (2) deployment-owned environment hooks, resolved from server configuration and replaced on restore; and (3) process-local function handlers, which are not durable. Do not turn `agent_operations.metadata._hooks` or `AgentState.host.hooks` into a credential store, do not copy their raw values into Outbox effects, and do not treat `allowedEnvVars` as an authorization grant. Do not register a production webhook Outbox effect on the basis of the current hook ID.

**Required design before user-configured webhook effects:** introduce or identify a canonical authenticated configuration write path with explicit owner and workspace role checks; issue opaque config IDs and immutable versions server-side; bind each hook/effect to a specific config version; reject inline secrets and secret-bearing URL query parameters in persisted hook snapshots; store secret material only in a narrowly scoped encrypted credential store; re-authorize the worker against owner/workspace/agent visibility and revocation at delivery time; and define whether edits affect only new operations or explicitly revoke pending/in-flight versions. A separate deployment policy must govern environment variable names, rather than trusting a per-hook `allowedEnvVars` list. Keep local function handlers out of the durable effect model.

Verified source files:
- `apps/server/src/services/agentRuntime/hooks/HookDispatcher.ts`
- `apps/server/src/services/agentRuntime/hooks/types.ts`
- `apps/server/src/services/agentRuntime/hooks/serverHooks.ts`
- `apps/server/src/services/agentRuntime/hooks/httpWebhook.ts`
- `packages/types/src/agentHook.ts`
- `apps/server/src/services/agentRuntime/CompletionLifecycle/index.ts`
- `apps/server/src/services/agentRuntime/CompletionLifecycle/persistence.ts`

This is a source audit and design decision only. No schema, runtime behavior, or production webhook handler was changed. No tests, typecheck, or build were run.

### 6.7 Operation hook ingress and durable snapshot boundary (2026-12-24)

A further trace reached the operation creation boundary. It confirms where arbitrary hooks enter the runtime, but still does not identify the upstream authenticated configuration owner.

- `apps/server/src/services/agentRuntime/AgentRuntimeService/createOperation.ts` receives `hooks` as an `OperationCreationParams` input. It extracts webhook-only entries, validates them with `parseSerializedHooks()`, and writes them into `agent_operations.metadata._hooks` before execution. This durable write is intentionally done before dispatch so pending work can recover after Redis state expiry.
- The same input is passed to `hookDispatcher.register(operationId, hooks ?? [])`. The dispatcher validates shape and handler/webhook combinations, but `register()` receives only an operation ID and hook array. It has no authenticated principal, workspace role, agent ownership, configuration ID/version, or permission callback. This is a downstream runtime boundary, not an authorization boundary.
- After initial state persistence, `createOperation()` writes the serialized webhook-only projection to `AgentState.host.hooks`. The durable operation metadata and runtime snapshot therefore contain copies of caller-provided webhook config; neither is an authoritative configuration record.
- `createOperation()` does contain a distinct, explicit authorization check for `webhookRouteGrant`: it compares trigger, agent ID, user ID, and workspace ID against the assembled operation. That grant protects the inbound webhook route capability; it does not authorize outbound lifecycle hook destinations, headers, or credentials. These two webhook concepts must not be conflated.
- `runtimeFactory.ts` separately registers server-created evaluation/tool interceptors via `registerRuntimeToolHooks()`. The dispatcher enforces that these are local `beforeToolCall` handlers without webhook config. This is a trusted server runtime hook path, not user-persisted outbound webhook configuration.
- Repository search did not identify an authoritative hook CRUD/write API or a direct callsite that proves where the `OperationCreationParams.hooks` value is sourced and permission-checked. This is a bounded negative finding: the inspected creation/dispatcher boundary does not prove the upstream source, and absence from the inspected search results is not proof that no upstream path exists.

**Decision:** the current security boundary is incomplete for arbitrary outbound hooks. Keep authorization at the upstream operation-construction/configuration layer and do not infer it from the operation's user/workspace association, `webhookRouteGrant`, schema validation, or dispatcher registration. Before durable webhook effects are enabled, trace and enforce the producer contract that supplies `hooks`: authenticated actor, agent owner, workspace membership/role, permitted destination policy, and explicit consent for secret use. Then bind the operation snapshot to an opaque config ID and immutable version; do not persist raw inline credentials in either `metadata._hooks` or `host.hooks`.

Verified source files:
- `apps/server/src/services/agentRuntime/AgentRuntimeService/createOperation.ts`
- `apps/server/src/services/agentRuntime/AgentRuntimeService/runtimeFactory.ts`
- `apps/server/src/services/agentRuntime/AgentRuntimeService/types.ts`
- `apps/server/src/services/agentRuntime/hooks/HookDispatcher.ts`

No runtime or schema code was changed. No tests, typecheck, or build were run.


### 6.8 Agent-turn hook producer chain and configuration separation (2026-12-24)

This pass moved one layer above createOperation() and identified the immediate producer chain. It narrows the source of the hook array to the execAgent turn parameters, but does not yet prove which external callers may populate that field or what authorization they perform.

- apps/server/src/services/agentRuntime/types.ts defines OperationCreationParams.hooks?: AgentHook[] as an external lifecycle-hook input. The runtime service context binds createOperation as a lower-level operation constructor; it is not the owner of Agent configuration or the authenticated request pipeline.
- apps/server/src/services/aiAgent/types.ts defines InternalExecAgentParams extends ExecAgentParams and separately declares hooks?: AgentHook[] as external lifecycle hooks. The same interface contains explicitly server-only fields with comments such as “never client-passable”; the inspected hooks declaration itself has no equivalent provenance or authorization contract. Because the base ExecAgentParams comes from @lobechat/types, this declaration alone does not establish whether a public router accepts the field: the public input schema and route mapping must be checked independently.
- apps/server/src/services/aiAgent/pipeline/execTurn.ts destructures hooks directly from InternalExecAgentParams. It resolves agentConfig through resolveRunAgentConfig() in a separate stage, but passes the destructured hooks value onward as its own field to the operation-start path. In the inspected segment, hooks are not derived from agentConfig, nor are they bound to an agent-config ID or revision.
- The operation-start parameter bundle forwards hooks to the runtime creation path; createOperation() then performs the already documented serialization/registration. This establishes a parameter pass-through chain: InternalExecAgentParams.hooks -> execAgentTurn() -> operation-start parameters -> OperationCreationParams.hooks -> createOperation().
- apps/server/src/services/aiAgent/index.ts constructs AiAgentService with user/workspace-scoped models and delegates execution into the extracted pipeline. That service context is useful for ordinary agent access control, but the presence of userId / workspaceId on the service does not itself authorize each outbound destination, header, body, or secret reference.
- This pass did not establish that persisted Agent/Assistant configuration has a first-class hooks field, that resolveRunAgentConfig() loads such a field, or that a canonical hook CRUD endpoint exists. It also did not establish that a client can set ExecAgentParams.hooks: the public @lobechat/types input contract, router validators, REST request schema, and all service callsites remain to be traced. These are explicit unknowns, not negative proof.
- The webhookRouteGrant check remains unrelated: it authorizes a specific inbound route capability, not outbound lifecycle callback configuration. Likewise, agent/workspace resolution and share-run authorization do not by themselves prove that an outbound hook destination was approved by the owner or a workspace role.

**Decision:** treat hooks as an independently injected execution parameter until its upstream producer is proven. Do not infer that it is an Agent configuration property, and do not infer that it is client-controlled. Before using it as the source for durable webhook effects, trace every public and internal producer, establish which schemas permit it, and identify the exact actor/role/destination authorization at each entrypoint. If the field is intended to be server-only, enforce that at public request validation and document the trusted injection boundary. If it is intended to be user-configurable, persist it as a separately authorized, versioned configuration resource and pass only an opaque immutable reference into the operation snapshot.

Verified source files:
- apps/server/src/services/agentRuntime/types.ts
- apps/server/src/services/aiAgent/types.ts
- apps/server/src/services/aiAgent/pipeline/execTurn.ts
- apps/server/src/services/aiAgent/index.ts
- apps/server/src/services/agentRuntime/AgentRuntimeService/createOperation.ts

No runtime or schema code was changed. No tests, typecheck, or build were run.


### 6.9 Public execAgent boundary and the actual Task lifecycle hook producer (2026-12-24)

This pass resolved the most important open question from §6.8 for the primary tRPC composer entrypoint: arbitrary lifecycle hooks are not part of the public execAgent request contract. The concrete hook producer found in this path is a server-created Task lifecycle integration, not a user-configured outbound webhook destination.

- packages/types/src/agentExecution/index.ts defines the public ExecAgentParams interface. Its complete interface has no hooks property. apps/server/src/routers/lambda/aiAgent/execSchemas.ts defines ExecAgentFieldsSchema / ExecAgentSchema for the tRPC execAgent input; the schema has no hooks field either. The public execAgent mutation validates with ExecAgentSchema, performs workspace-agent and conversation ownership checks, then passes the parsed request to startComposerRun. With the ordinary Zod object schema, unknown input properties are not part of the parsed output; a client-supplied hooks property is therefore not forwarded as a trusted hook configuration by this route.
- apps/server/src/services/aiAgent/composerRun.ts defines ComposerRunRequest as a Pick of InternalExecAgentParams that deliberately does not include hooks. startComposerRun constructs the internal execAgent call itself. Only when the current topic resolves to an ownable Task run does it inject hooks: createTaskRunHooks(...), alongside the Task run reopen callback. This is server-side conditional injection, not a field copied from the request or Agent config.
- apps/server/src/services/task/runHooks.ts constructs one fixed onComplete hook with id task-on-complete. Its local handler calls TaskLifecycleService.onTopicComplete using the server-created db/user/workspace scope and event data. Its webhook projection is fixed to the internal path /api/workflows/task/on-topic-complete, QStash delivery, fallback none, and a static body containing task/run identity plus user/workspace IDs. The caller does not supply URL, headers, body, delivery mode, or credential values.
- runHooks.ts documents the paired producer paths: the Task runner (scheduled, heartbeat and ad-hoc runs) and the composer when a user answers a Task's own conversation. The composer path was directly verified in composerRun.ts. The Task runner implementation still needs its own callsite verification, but the hook factory itself is a fixed server-owned integration.
- The public tRPC route's workspace-agent and conversation checks authorize the agent run and conversation. They are not authorization for arbitrary webhook destinations; that arbitrary-destination capability is not exposed through this public schema. The Task callback is instead a server-owned workflow endpoint with a server-constructed payload.
- This finding is scoped to the inspected tRPC execAgent composer path. It does not prove that every REST, bot, cron, task-runner, heterogeneous-provider, or internal service entrypoint uses the same boundary. Nor does it prove that no other internal caller can construct AgentHook[]; the internal runtime API still accepts the generic type.

**Decision update:** do not design a user webhook configuration store as though the current tRPC execAgent input already exposes arbitrary hooks. The concrete producer established here is Task lifecycle, which should remain a server-owned effect with a fixed endpoint and narrowly constructed payload. For Outbox migration, treat this Task hook separately from user-configured webhooks: trace its task lifecycle callback authentication/idempotency and define a durable Task effect contract before registering it. Continue to exclude arbitrary hook snapshots from production Outbox effects until every non-tRPC producer and internal injection boundary has been inventoried.

Verified source files:
- packages/types/src/agentExecution/index.ts
- apps/server/src/routers/lambda/aiAgent/execSchemas.ts
- apps/server/src/routers/lambda/aiAgent/exec.ts
- apps/server/src/services/aiAgent/composerRun.ts
- apps/server/src/services/task/runHooks.ts
- apps/server/src/services/task/runHooks.test.ts

No runtime or schema code was changed. No tests, typecheck, or build were run.


### 6.10 Task completion callback authentication, replay, and idempotency audit (2026-12-24)

This pass traced the fixed Task lifecycle callback from route registration through its handler, Redis delivery guard, and lifecycle/reconciliation boundary. The callback is authenticated as a QStash-originated request, but its current duplicate-suppression protocol is not a durable, fully fenced idempotency contract.

**Ingress authentication and payload trust**
- apps/server/src/router-hono/workflows/task/index.ts registers POST /on-topic-complete with qstashAuth(). The parent apps/server/src/router-hono/workflows/index.ts mounts the Task router under /api/workflows/task and applies workflowAuth() to the workflow app. qstashAuth() verifies the Upstash-Signature against the raw request body through verifyQStashSignature(); invalid signatures return 401 before the handler. This is provider-signature authentication, not end-user authentication.
- The route is therefore not an unauthenticated public callback. However, the handler treats taskId, userId, operationId, and the fallback workspaceId in the signed JSON body as trusted producer claims. When the Task row exists it derives workspaceId from that row; when the row is absent it falls back to body.workspaceId. It does not independently resolve the operation row and prove that operationId belongs to taskId/userId/workspaceId, nor does it perform a separate callback actor authorization check. The trust boundary is the QStash signing key plus the trusted producer that constructed the signed payload.
- The workflow parent middleware and route-specific qstashAuth are both present in the route stack. workflowAuth() delegates to signature verification when the signing-key pair is unavailable; the Task route also explicitly applies qstashAuth(). Deployment-specific verification behavior should be confirmed in integration tests/configuration before simplifying either layer. The handler unit test mocks the handler dependencies and does not test real signature verification.
- No handler-level event nonce, immutable delivery ID, or DB-backed replay ledger is visible in onTopicComplete.ts. This does not establish whether QStash itself suppresses a particular replay; the application handler must still be correct under duplicate delivery.

**Current duplicate and retry behavior**
- The handler calls isRunAlreadySettled() before entering TaskLifecycleService. This is a read-side check over task_topics and task state. It is not an atomic claim: concurrent failed deliveries can both observe an unsettled run and both enter lifecycle processing.
- Only successful (reason === 'done') deliveries acquire redisService.taskRunDelivery.claim(operationId). Failed/error deliveries do not use that Redis claim at all; they rely solely on the preceding read check. A 409 is returned when the successful-run claim reports in-progress. A completed marker returns 200 and skips lifecycle processing.
- taskRunDelivery.ts uses SET NX with a 10-minute TTL for the settling lease and a three-day TTL for settled. The claim has no unique fencing token. markSettled() unconditionally overwrites the key, and release() unconditionally deletes it. If a lifecycle execution outlives the lease, a later delivery may acquire a new claim; the stale first execution can then mark the newer claim settled or delete it on failure. There is no lease renewal. Redis unavailability returns 'unavailable', and the handler deliberately proceeds with lifecycle processing without arbitration.
- The Task lifecycle can perform handoff/brief synthesis, status changes, automation scheduling/fuse updates, follow-up callbacks, and channel delivery. Some sub-effects are best-effort, and the full lifecycle is not enclosed in one transaction. Repeating it can therefore repeat externally visible or non-transactional effects even if a topic row has already been marked terminal.
- The orphan reconciliation path has a stronger DB-side claim pattern through TaskRunClaimRepo.claim()/release(), while the webhook callback path does not use that claim. isRunAlreadySettled() is a predicate, not the same atomic ownership primitive. The TaskTopicModel.settleRunRow write uses reportedOperationId to stop a superseded operation from taking over a newer run, but this protects run ownership, not duplicate delivery ownership.
- Existing onTopicComplete.test.ts covers the normal callback, missing Task fallback, already-settled skip, successful-run Redis claim states, release on thrown lifecycle failure, and Redis-unavailable fail-open. It does not cover concurrent error deliveries, lease expiry while a prior owner is still executing, stale-owner markSettled/release, malformed or cross-bound payload identity, nor real QStash signature verification. Tests were inspected, not executed.

**Outbox migration decision and required contract**
- Do not migrate the current callback by merely wrapping the same handler in a Completion Outbox effect. The present Redis lease is a best-effort transport duplicate guard, not the authoritative terminal winner and not a durable effect receipt.
- Prefer a DB-owned Task lifecycle receipt keyed by immutable operationId (and a fixed effect key such as task.on-topic-complete), claimed atomically with a fencing token/lease. The claim must cover both success and failure outcomes. Every lifecycle write/effect must either be idempotent under that key or be represented as a separately acknowledged durable effect; a handler-level completion marker must not be written before all required effects are durably accepted.
- Bind the effect to trusted immutable identity from the originating operation/completion record: operationId, taskId, userId, workspaceId, topicId, terminal reason/status, and the server-owned Task hook version. On delivery, revalidate that the referenced operation/completion belongs to the Task/user/workspace tuple; do not rely on caller-provided taskId/userId/workspaceId alone. Define behavior when the Task or workspace has been deleted.
- If retaining a lease-based worker, require token-fenced ACK/retry/release and lease renewal; stale owners must not mutate a successor's claim. Redis outage must not silently convert an at-most-once path into concurrent at-least-once execution without a durable DB fence.
- Keep QStash signature verification at ingress as transport authentication. Add tests for forged signatures, valid duplicate delivery, concurrent success and error delivery, lease expiry/stale owner, Redis outage, operation/task identity mismatch, and crash points between lifecycle writes and effect acknowledgement. Verify any QStash retry/dedup guarantees separately; do not label this path exactly-once.

Verified source files:
- apps/server/src/router-hono/workflows/index.ts
- apps/server/src/router-hono/workflows/task/index.ts
- apps/server/src/router-hono/workflows/middlewares/qstashAuth.ts
- apps/server/src/router-hono/workflows/task/handlers/onTopicComplete.ts
- apps/server/src/router-hono/workflows/task/handlers/onTopicComplete.test.ts
- apps/server/src/services/redis/taskRunDelivery.ts
- apps/server/src/services/taskLifecycle/reconcile.ts
- apps/server/src/services/taskLifecycle/index.ts

No runtime or schema code was changed. No tests, typecheck, or build were run.


### 6.11 TaskRunClaimRepo versus Completion Outbox leases: atomicity and crash-recovery gap (2026-12-24)

This pass located the actual repository implementation at packages/database/src/repositories/taskRunClaim/index.ts (not under apps/server). It confirms that the orphan sweep uses a database transaction and conditional row update, but also exposes a recovery gap that prevents treating this repository as a durable worker-lease implementation.

**What TaskRunClaimRepo already guarantees**
- claim(topicId, operationId, status) opens one database transaction, calls TaskTopicModel.claimRunIfRunning(), and — for terminal statuses — calls markTopicEnded() before commit. The conditional UPDATE requires the same topicId, operationId, status='running', and the TaskTopicModel ownership predicate. A newer operation or an already-settled run therefore loses the claim.
- The run-row transition and topics.completedAt stamp commit or roll back together. packages/database/src/models/__tests__/task.orphanedRuns.test.ts explicitly injects a failing topics UPDATE and asserts that the task_topics row remains running and completedAt remains null. This is a meaningful atomicity property and a reusable pattern for DB-owned state transitions.
- release(topicId, operationId, fromStatus) also uses one transaction: it conditionally reopens only the row still owned by that operation and in the expected status, then clears topics.completedAt. This prevents a different operation that has taken over the row from being reopened.
- The repository is scoped with userId and optional workspaceId, and TaskTopicModel applies that ownership predicate to both claim and release.

**What it does not guarantee**
- This is a business-row state transition, not a separate processing lease. There is no claim ID, lease token, expiresAt, heartbeat/renewal, attempts counter, or reclaim query for a claim whose process disappeared.
- The claim writes a terminal task_topics status before TaskLifecycleService.onTopicComplete() performs the rest of the lifecycle. The orphan finder only selects running task-topic rows; the tests explicitly assert that already-settled rows are ignored. If the process crashes after claim commits but before the lifecycle completes, the exception handler cannot call release(), and the next orphan sweep will not rediscover that row. The Task may remain running with a terminal run row until another delivery or repair path happens to converge it.
- The explicit rollback test covers a database failure inside claim() itself (the topic stamp), not a process crash after claim() has committed. The latter is a distinct failure window and is not covered by the current tests.
- release() is guarded by operationId and expected business status, not by a unique claim token. It is adequate for the current single-owner catch-and-hand-back flow, but it is not a general stale-worker fencing primitive. A durable effect worker must fence ACK, retry, release, and lease extension with the exact claim token and an unexpired lease, as the Completion Outbox repository does for effect rows.
- TaskRunClaimRepo does not make the multi-step TaskLifecycleService idempotent. Handoff/brief synthesis, status transitions, automation fuse updates, notifications, callbacks, and Channel delivery remain outside the claim transaction and need their own idempotency/effect boundaries.

**Comparison with Completion Outbox worker primitives**
- TaskRunClaimRepo provides a useful template for conditional ownership checks and grouping multiple DB writes in one transaction. It should not be copied as the Outbox effect claim implementation.
- agent_operation_completion_effects already has a separate processing state, attempts, availableAt, lockedUntil, and UUID lease token. claimEffects() can reclaim expired processing rows; acknowledgeEffect(), retryEffect(), and extendEffectLease() require the matching unexpired token. This is the right shape for recoverable background work, subject to worker scheduling and handler idempotency.
- A Task lifecycle effect should therefore have its own durable receipt/effect row keyed by immutable operation/completion identity and effectKey. Claiming the effect must not prematurely mutate task_topics to terminal as a substitute for recording that the lifecycle work is in progress. The TaskTopic transition can be one idempotent effect step, committed with its receipt/ACK where possible, while non-transactional external effects remain independently retryable.

**Implementation direction**
1. Keep TaskRunClaimRepo as the guarded DB primitive for the existing orphan reconciliation path; do not silently change its business semantics while the lifecycle recovery design is being approved.
2. For the Outbox-backed Task lifecycle, create or reuse a durable effect record with claim token, lease expiry, attempt count, retry scheduling, and dead-letter state. Bind it to the completion event's immutable operationId and server-owned Task effect version.
3. Make the effect handler idempotent at each DB boundary. Where Task topic/task state changes and effect acknowledgement share the same database, commit them in one transaction. For channel posts, notifications, and callbacks, use downstream idempotency keys or separate durable effects; do not claim exactly-once delivery.
4. Add crash-injection tests at: before effect claim; after claim commit; after task_topics transition; after each Task DB transition; after external acceptance but before ACK; and during lease expiry/takeover. Assert that a restarted worker can recover without losing the Task or duplicating irreversible effects.
5. Add a repair path for legacy/in-flight rows that are already terminal in task_topics while their Task remains running. Do not rely solely on the current orphan finder, because its eligibility predicate intentionally excludes terminal run rows.

Verified source files:
- packages/database/src/repositories/taskRunClaim/index.ts
- packages/database/src/models/taskTopic.ts
- packages/database/src/models/task/queries.ts
- packages/database/src/models/__tests__/task.orphanedRuns.test.ts
- packages/database/src/services/agentOperationCompletion.ts (Completion Outbox DB lease primitives, previously audited)
- apps/server/src/services/taskLifecycle/reconcile.ts
- apps/server/src/services/taskLifecycle/index.ts

No runtime or schema code was changed. No tests, typecheck, or build were run.
