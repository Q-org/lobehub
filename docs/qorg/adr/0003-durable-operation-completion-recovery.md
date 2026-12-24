# ADR: Durable Agent Operation Completion Recovery

- Status: Proposed
- Date: 2026-12-24
- Scope: `Q-org/lobehub` on `feat/qorg-message-ledger-db`
- Decision owners: LobeHub Q maintainers

## Context

The operation terminal protocol now distinguishes three outcomes from durable completion persistence:

- A durable terminal winner was accepted.
- Another terminal owner already won; this caller must not dispatch its hooks.
- Persistence failed transiently; no terminal winner has been proven and the completion must be retried.

The third outcome is currently represented by `{ retryable: true }` from `CompletionLifecycle.persistCompletion()`. However, `CompletionLifecycle.dispatchHooks()` currently retains in-memory hook registrations and returns normally for this outcome. That is not a recovery mechanism: callers cannot tell that terminal persistence is pending.

The call paths have materially different delivery guarantees:

1. **QStash run-step path** — `apps/server/src/router-hono/agent/handlers/runStep.ts` converts an uncaught execution error into HTTP 500. `QStashQueueServiceImpl.scheduleMessage()` configures three retries by default. This can redeliver a failed run-step invocation, subject to the queue's retry policy and idempotent step guards.
2. **Local queue path** — `apps/server/src/services/queue/impls/local.ts` catches and logs callback errors, then drops the delivery. It does not redeliver. The current local callback only retries `DurableStatusUnavailableError`, not completion persistence failures.
3. **Heterogeneous CLI finish** — `apps/server/src/services/heterogeneousAgent/index.ts` explicitly preserves trace material until `completeOperation()` succeeds, with comments relying on a thrown failure to make the producer retry. A swallowed retryable result violates that contract.
4. **Remote agent notify** — `apps/server/src/routers/lambda/agentNotify.ts` invokes `completeOperation()` from the terminal notification path. Terminal stream failures are propagated, but the current swallowed persistence failure can still make the mutation appear successful.

A process-local hook registration cannot survive process restart and is not a durable retry record. Simply throwing from the shared lifecycle is also insufficient: it would activate QStash redelivery but local queue delivery explicitly drops exceptions, and re-running a step is not a safe substitute for replaying only terminal finalization.

## Decision (proposed)

Introduce a durable completion-finalization outbox, separate from step execution and from user-facing message delivery.

### 1. Durable intent

- Persist a completion-finalization intent keyed uniquely by `operationId` and terminal transition identity.
- The intent records the canonical terminal reason and the minimum immutable payload/reference required to reconstruct lifecycle dispatch.
- Persist the operation terminal winner and its outbox intent atomically in one database transaction. A terminal transition that loses the operation CAS MUST NOT create a dispatchable outbox intent.
- If the existing model transaction boundaries cannot provide this atomicity, refactor the persistence boundary rather than relying on two sequential writes.

### 2. Dispatch and retry

- A worker claims pending intents with a lease / compare-and-set so multiple workers cannot concurrently own the same attempt.
- Transient database, process, and downstream delivery failures leave the intent retryable with bounded backoff and observable attempt/error metadata.
- A completed intent is marked dispatched only after the required lifecycle work reaches its defined durable completion point.
- The worker must be runnable in both QStash-backed deployments and self-hosted/local deployments; local mode must not silently discard failed finalization.
- Recovery must scan expired claims and pending intents after process restart.

### 3. Idempotency and ordering

- The database operation row remains the authority for terminal winner selection.
- Hooks and side effects must be idempotent by operation + hook identity; an outbox retry must not double-charge, double-count, duplicate verify cards, or duplicate user-visible notifications.
- Publish terminal stream events only after the durable terminal winner and required runtime projection are established.
- A losing terminal callback must never publish its own terminal event.
- Do not re-execute the agent step or LLM call merely to retry finalization.

### 4. Compatibility

- Preserve the current public completion entry points while routing their durable work through the outbox.
- Keep `waiting_for_human`, `waiting_for_async_tool`, and `waiting_for_client` as parked/resumable states, not terminal outbox completions unless their existing lifecycle contract explicitly requires a park notification.
- Preserve heterogeneous finish trace partials until the outbox has durably accepted the completion payload; cleanup may follow successful durable handoff, not merely an in-memory return.
- Keep existing hook ordering and critical-hook semantics explicit in the worker contract.

## Consequences

Positive:

- Completion recovery no longer depends on a live request, in-memory hook registration, or the producer correctly retrying.
- QStash and local queue deployments share one durable recovery contract.
- Step execution and terminal side-effect delivery become independently retryable.

Costs and risks:

- Requires a schema migration, transactional persistence refactor, worker lifecycle, leases, observability, and idempotency review of every hook.
- The outbox does not by itself make arbitrary external side effects exactly-once. Consumers still need idempotency keys or a durable delivery receipt.
- Existing hook dispatch behavior must be classified into required, retryable, and best-effort effects before migration.

## Required implementation slices

1. Define the outbox schema, unique constraints, lease fields, retry schedule, and terminal transition identity.
2. Refactor terminal CAS + outbox insert into one transaction and add database concurrency tests.
3. Add a worker with lease recovery, bounded backoff, and idempotent dispatch.
4. Adapt `CompletionLifecycle` so callers distinguish accepted, already-won, and durably-enqueued outcomes; do not swallow retryable persistence failure as success.
5. Add parity tests for QStash and local queue modes, process-restart recovery, duplicate terminal callbacks, and hook idempotency.
6. Only then remove reliance on process-local hook retention as a recovery strategy.

## Non-goals

- Do not re-run an agent step to replay completion hooks.
- Do not treat a successful stream publish as proof that completion persistence succeeded.
- Do not equate hook dispatch with user-visible message delivery or task completion.
- Do not add the outbox before the transaction and idempotency contracts are reviewed.

## Evidence reviewed

- `apps/server/src/services/agentRuntime/CompletionLifecycle/index.ts`
- `apps/server/src/services/agentRuntime/CompletionLifecycle/persistence.ts`
- `apps/server/src/services/agentRuntime/AgentRuntimeService/executeStep/completion.ts`
- `apps/server/src/services/agentRuntime/AgentRuntimeService/runtimeFactory.ts`
- `apps/server/src/services/heterogeneousAgent/index.ts`
- `apps/server/src/routers/lambda/agentNotify.ts`
- `apps/server/src/router-hono/agent/handlers/runStep.ts`
- `apps/server/src/services/queue/impls/qstash.ts`
- `apps/server/src/services/queue/impls/local.ts`

This is a static source audit. No tests, type checks, migrations, or runtime queue deliveries were executed as part of this ADR.
