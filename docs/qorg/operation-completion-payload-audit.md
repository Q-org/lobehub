# Agent Operation Completion Payload Audit

- Status: Source audit (implementation prerequisite)
- Date: 2026-12-24
- Scope: `feat/qorg-message-ledger-db`
- Related design: [Completion Outbox implementation design](./operation-completion-outbox-design.md)

## 1. Audit conclusion

A restart-safe completion record cannot be produced by serializing the current runtime `state` or the current lifecycle event wholesale.

`buildLifecycleEvent()` deliberately places the complete runtime state on `event.finalState`, including message history, error objects, origin, metadata, usage, and potentially runtime-only structures. That is useful for live hook consumers, but is too broad and insufficiently classified for a durable outbox payload. The event builder also derives user-facing text and attachments from `state.messages`, while some paths recover missing assistant content from the persisted message row.

The first durable payload should be a versioned, minimal snapshot plus stable database identities. It must not contain arbitrary runtime state, local handler functions, or unprotected webhook credentials.

## 2. Field-by-field classification

| Field / data | Current source and consumers | Classification | Durable replay rule |
|---|---|---|---|
| operationId, terminal reason/status | Completion call + `agent_operations` CAS | Reconstructible / authoritative | Store immutable winning values and operation identity. |
| userId, workspaceId, topicId, threadId, agentId, parentOperationId, trigger | `state.origin`; operation row fallback for recall | Reconstructible | Prefer scoped operation-row provenance; snapshot only values not reliably represented there (e.g. share visitor context). |
| assistantMessageId | `state.metadata.assistantMessageId`, or last assistant message id; synthetic completion input | Reconstructible if message identity is persisted | Store the selected message id, validate ownership/topic before effects. |
| final assistant text and outbound attachments | `normalizeCompletionMessages`, `findLastAssistantMessage`, attachment extraction; fallback via `recoverLastAssistantContent()` | Safe and necessary snapshot | Store normalized final deliverable and attachment descriptors, not full message history. Avoid re-reading a mutable “latest message” as the original event. |
| goal / first user turn | First user message in live `state.messages`; synthetic input.goal | Safe and necessary snapshot for verify | Store normalized goal text only if verify is an effect of this completion. |
| cost, usage, llmCalls, toolCalls, stepCount, duration | Runtime state; operation row fields; fee settlement and hook event | Snapshot plus reconstructible subset | Freeze exact completion totals before CAS; use operation row for audit/provenance but do not assume it has every pre-snapshot total. |
| model/provider | Runtime state; synthetic input; operation row | Reconstructible | Read from operation row where authoritative; preserve actual executed model/provider if operation row can be backfilled/changed. |
| error type/message/attribution/category/budget/dispatch context | Runtime error normalized by `formatErrorForState` and helper readers | Safe snapshot (redacted) | Store normalized taxonomy and a bounded, redacted display message. Do not persist arbitrary raw error object or stack by default. |
| errorDetail / `event.finalState` | Raw runtime state/error object | Runtime-only / unsafe wholesale | Exclude. Add narrowly typed, redacted diagnostic fields only when a consumer proves the need. |
| serialized webhook hooks | `state.host.hooks`, `OperationCompletionInput.serializedHooks`; `parseSerializedHooks()` validates schema | Requires protected representation | Store hook id/type/matcher and a versioned credential reference. Do not copy inline authorization headers or full webhook config into unprotected JSONB. |
| local hook handlers | `HookDispatcher.hooks` in process | Runtime-only | Cannot be reconstructed after restart. Define explicit product semantics or migrate required effects to webhook/durable handlers; never serialize functions. |
| runtime tool interceptors | `runtimeToolHooks` in process | Runtime-only | Not completion hooks; never put into completion payload. |
| share visitor identity | `state.principal.actor.shareVisitor` or synthetic input | Safe snapshot with strict scope | Store only required shareId/visitorUserId under strict access controls; never treat creator identity as visitor identity. |
| intervention Review batch | Tool/message/plugin rows and operation metadata | Reconstructible from durable rows | Re-query and validate sealed batch membership before publication; existing code already fails closed on mismatches. |
| verify plan / verify card | `verify_runs`, operation row, assistant message id, goal/deliverable | Reconstructible + minimal snapshot | Use unique operation linkage and idempotent schedule/card guards; do not snapshot the entire plan if it remains durable in verify_runs. |
| file Works | Work registry, sandbox export records, operation id, assistant anchor, final cost/usage | Reconstructible with missing terminal inputs snapshotted | Preserve operation id and assistant anchor; ensure per-file registration and anchor stamping are independently idempotent. Current in-memory `_fileWorksRegistered` marker is not a restart guarantee. |
| thread settlement | Thread row metadata + operation id + run usage baseline + final state totals | Reconstructible plus final totals | Revalidate thread ownership at execution time; never let replay settle a newer operation's thread. |
| run-slot release / fee settlement | operationId, userId, duration, reason; accounting/resource services | Requires idempotency proof | Use operation-key idempotency in the underlying service; do not mark exactly-once until implementation and tests prove it. |
| recall notification | trigger, parentOperationId, userId, topicId, agentId, duration, final text | Reconstructible + deliverable snapshot | Resolve trigger/child status from operation row; use notification idempotency key to prevent duplicate push. |
| Agent Signal / topic-settled callback | Runtime signal context and callback registration | Mixed; some runtime-only | Separate best-effort event delivery from durable terminal truth; callback closures cannot be serialized. |
| error message update | assistant message id + normalized error | Reconstructible + safe snapshot | Conditional update keyed by message/operation; do not update an unrelated/newer assistant message. |

## 3. Hook payload and secret boundary

Source observations:

- `CompletionLifecycle.recordStart()` explicitly avoids logging database errors when `params.metadata._hooks` is present, because hook configuration may contain inline authorization headers.
- `HookDispatcher.getSerializedHooks()` returns webhook configurations including the webhook object; the serialized hook schema validates shape but is not an encryption boundary.
- Queue mode can restore serialized hooks from `state.host.hooks`; local mode may instead hold JavaScript handler functions in a process-local map.
- `dispatchHooks()` unregisters local hooks after settlement, retaining them only for defined retry/park cases. That registration is not a durable recovery mechanism.

Required design before moving hooks to an outbox:

1. Persist a stable hook definition identity and immutable version, not an unbounded copy of runtime state.
2. Store secrets separately using the platform's protected secret facility; payload stores only a non-secret reference and version.
3. Define credential rotation/revocation semantics for already queued completions.
4. Do not include authorization headers, secret values, signed URLs, raw webhook request/response bodies, or credential-bearing error messages in logs, telemetry, or dead-letter summaries.
5. Local JavaScript handlers are not restart-replayable. Only explicitly durable webhook/server-owned effects can be moved to the worker without changing their contract.

## 4. Synthetic completion input is not equivalent to live runtime state

`buildStateFromInput()` currently creates only two messages (goal and deliverable), carries `serializedHooks` under `host.hooks`, sets a small metadata object, and mirrors selected origin fields. It does not recreate full message history, runtime interruption state, local hook handlers, or arbitrary execution context.

Consequently, payload schema must describe the completion facts actually available to each caller. A worker must not silently infer missing fields from a synthetic state or pretend it can reproduce all live-state hook event fields.

## 5. Effect-specific idempotency and replay requirements

| Effect | Existing source-level guard / observation | Remaining proof before worker migration |
|---|---|---|
| Critical webhook | Hook id/type, fallback policy; critical failure is surfaced | Receiver/provider idempotency or durable delivery receipt; immutable request body and credential reference. |
| Thread settlement | Operation ownership check against thread metadata | Concurrent newer-run test and replay convergence test. |
| Run-slot release | Keyed by operationId at service boundary | Verify duplicate call behavior and process-crash recovery. |
| Fee settlement | Keyed by operationId and reason | Verify ledger uniqueness/transaction boundary and duplicate settlement behavior. |
| Verify card | Lookup by operationId/topic before create | Add/verify DB uniqueness to close concurrent check-then-create race. |
| Verify scheduling | Durable verify-run state and schedule path | Verify repeated enqueue and crash-after-enqueue behavior. |
| Recall push | Operation context is available | Provider/notification idempotency and stable delivery receipt. |
| File Works | Per-operation/file existence check and GitHub version guard; state marker is process-local | Verify concurrent registration and anchor update retry independently. |
| Agent Signal | Existing event emission path | Define delivery SLO, deduplication identity, and whether best-effort is acceptable. |
| Error message update | Assistant message identity resolved from operation/message context | Conditional write guard against stale completion. |

These are audit findings, not claims that all effects are already exactly-once or restart-safe.

## 6. Minimal payload v1 candidate

The first schema should be intentionally small and versioned:

- `payloadVersion`
- `operationId`, winning `terminalStatus`, `completionReason`
- immutable scoped provenance: `userId`, `workspaceId`, `topicId`, `threadId`, `agentId`, `parentOperationId`, `trigger`
- `assistantMessageId`
- normalized `deliverableText` and attachment descriptors
- normalized `goalText` only when verify is enabled
- frozen `durationMs`, `cost`, `usage`, `stepCount`, `llmCalls`, `toolCalls`
- redacted error taxonomy/display message for error outcomes
- share visitor scope only when applicable
- versioned hook references without secrets, only after the protected credential-reference contract exists

Do not include full `state.messages`, `event.finalState`, raw `state.error`, full `state.host`, local handler functions, Redis snapshots, or opaque runtime metadata.

## 7. Implementation gate

Before schema/worker implementation:

1. Agree on the v1 effect set and explicitly classify best-effort effects.
2. Establish protected hook credential references and the policy for local-only handlers.
3. Extract a transaction-aware `recordCompletion` primitive while retaining the current wrapper.
4. In one transaction, perform the terminal CAS and insert the immutable completion record/effect rows.
5. Add tests for competing terminal writes, same-status replay preserving the first payload, rollback atomicity, and each migrated effect's idempotency.
6. Change terminal producers to distinguish durable enqueue, already-won, and retryable-not-enqueued; a swallowed retryable outcome must never be acknowledged as success.

This audit is static source analysis. No schema, runtime worker, migration, or effect migration is implemented here; tests and type checks were not run.
