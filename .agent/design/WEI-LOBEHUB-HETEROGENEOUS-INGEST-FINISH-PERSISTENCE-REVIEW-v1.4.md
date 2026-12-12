# Wei Agent × LobeHub Heterogeneous Ingest and Finish Persistence Review v1.4

- Status: Phase A read-only source review
- Date: 2026-12-12
- Repository: `Q-org/lobehub`
- Reviewed source ref: `canary`
- Reviewed source baseline: `b5ec23e2780302f8fbea311ddfa052ccc29c41bb`
- Design branch: `docs/wei-agent-architecture-v1`
- Corrects: v1.3 where its interpretation of `heteroIngest` persistence was incomplete.

## 1. Executive conclusion

The deeper source trace establishes a more complete server-side lifecycle than the router comment alone suggested:

1. Desktop starts the embedded `lh hetero exec` child.
2. Device Gateway `agent_run_ack: accepted` is returned after the Desktop child emits `spawn`, the handler registers it for cancellation, and the input payload is written and stdin ended.
3. The CLI streams event batches to `aiAgent.heteroIngest`.
4. The server's `HeterogeneousAgentService.heteroIngest` calls `HeterogeneousPersistenceHandler.ingest`, which applies event reducers and persists message/thread state before publishing the corresponding runtime stream events.
5. The CLI calls `aiAgent.heteroFinish` at terminal process outcome.
6. The server flushes operation-scoped message state, settles the topic running marker, invokes `CompletionLifecycle`, and attempts to persist the terminal `agent_operations` row and thread status.

This means the previous v1.3 wording that characterized `heteroIngest` as pub/sub only was incorrect/incomplete. The router's nearby comment says "Phase 2a: pub/sub only — no DB persistence", but the current service implementation clearly delegates to a database-backed `HeterogeneousPersistenceHandler`. The implementation is the stronger evidence; the stale comment should not be used to describe current behavior.

However, this does **not** yet establish an end-to-end Wei delivery receipt contract. In particular, terminal operation persistence is explicitly best-effort in `CompletionLifecycle.persistCompletion`: a database outage is logged and does not necessarily block lifecycle hooks or the caller's finish path. Therefore a successful `heteroFinish` response is not, by itself, proof that the terminal `agent_operations` row was durably written.

## 2. Source baseline and blob evidence

All files below were read from `Q-org/lobehub@canary` at baseline commit `b5ec23e2780302f8fbea311ddfa052ccc29c41bb`.

| Source file | Blob SHA | Finding |
|---|---|---|
| `apps/server/src/routers/lambda/aiAgent/hetero.ts` | `fe3ff0a275db748e05f98e4ad5a3ecfad50161e0` | Exposes authenticated `heteroIngest` and terminal `heteroFinish` procedures. |
| `apps/server/src/services/heterogeneousAgent/index.ts` | `6c6584997072f2f5377796fe6e6960f75715d30f` | Coordinates ingest persistence, trace capture, terminal settlement, and completion lifecycle. |
| `apps/server/src/services/heterogeneousAgent/HeterogeneousPersistenceHandler/index.ts` | `b3d0323d415c76f4840d0635d5aba7c6cb35eca5` | Reducer-backed persistence of message/thread state; idempotent event handling. |
| `apps/server/src/services/agentRuntime/CompletionLifecycle/persistence.ts` | `b1aa6214ec1e905178ab48b32f896314abba2df5` | Terminal operation persistence is explicitly best-effort. |
| `apps/server/src/services/agentRuntime/CompletionLifecycle/index.ts` | `e250a03e02648ab50961569412fcab97d352cf71` | Shared completion lifecycle and terminal side effects. |
| `apps/server/src/modules/AgentRuntime/StreamEventManager.ts` | `e6a03d249b4ff8374a7be09c3b881fec0d8a67fb` | Redis stream event retention is two hours. |
| `apps/server/src/routers/lambda/aiAgent/operationStatus.ts` | `04a9c59cbe278f87a6809be78bde9df00f20bb07` | Exposes operation status/history read path; requires authorization and exact identity binding. |
| `apps/desktop/src/main/controllers/HeterogeneousAgentImpl.ts` | `e78a587e2fc2abff8912460858a717abc1a964a1` | Desktop process spawn, input delivery, and process-exit handling. |

The persistence-handler blob SHA must be read back and inserted before this report is treated as fully hash-complete. The file content itself was fetched and inspected in this review.

## 3. Corrected ingest semantics

The router procedure `aiAgent.heteroIngest` validates the operation callback and calls `HeterogeneousAgentService.heteroIngest`.

The service implementation:
- refreshes the running operation lease;
- redacts secrets from output events;
- calls `HeterogeneousPersistenceHandler.ingest`;
- persists message/thread state before publishing stream events;
- uses per-event idempotency keys based on event identity (including step index, type, and timestamp);
- marks events processed only after their handler succeeds;
- retries can safely replay already-processed events;
- rejects stale or terminal operations instead of silently treating their output as saved;
- records execution trace data through the trace recorder.

The persistence handler comments and implementation explicitly state that database writes propagate exceptions. A failed event remains unmarked so the producer can retry; already successful events in the same batch are skipped on retry.

The Redis runtime stream is a realtime/replay channel, not the sole durable content store. The runtime stream manager sets a two-hour retention. Message/thread persistence and the operation/trace lifecycle are separate evidence surfaces.

## 4. Corrected finish semantics

The Desktop CLI terminal callback calls `aiAgent.heteroFinish` with:
- `operationId`;
- `topicId`;
- `agentType`;
- `result` in `success | error | cancelled | interrupted`;
- optional `assistantMessageId`, error details, and native `sessionId`.

The server:
1. authenticates and authorizes the operation callback;
2. resolves the topic/workspace;
3. calls `HeterogeneousAgentService.heteroFinish`;
4. flushes operation-scoped message state through `persistenceHandler.finish`;
5. prepares trace finalization;
6. settles the topic's running operation marker;
7. reads operation metadata and assistant message content;
8. invokes `CompletionLifecycle`;
9. returns `{ ack: true }` if the procedure completes without throwing.

The service's completion path is designed to persist:
- assistant message content and related message state;
- thread terminal status;
- terminal `agent_operations` status and completion metadata;
- trace snapshot reference and aggregate metrics when available;
- lifecycle hooks and related side effects.

But the durability guarantee is not uniform across those writes.

## 5. Critical caveat: terminal operation row is best-effort

`CompletionLifecycle.persistCompletion` explicitly documents:
- terminal persistence to `agent_operations` is fire-and-forget;
- a database outage must not block hook dispatch or executor terminal cleanup;
- persistence exceptions are caught and logged;
- topic running-mark settlement is attempted only when terminal completion is durable.

This is a material limitation for an external delivery adapter. It means:
- a successful `heteroFinish` RPC is not sufficient proof that the terminal operation row was durably committed;
- an `agent_runtime_end` stream event is not sufficient proof of durable terminal state;
- the final assistant message being present is useful evidence of output persistence, but does not alone prove terminal operation state or successful execution;
- a durable `agent_operations` row read back with expected terminal status is stronger evidence, but must be correlated to the correct operation, topic, workspace, user/agent and task snapshot.

For the Wei integration, the safest evidence query is a supported authenticated read of the operation row/status plus the final persisted assistant message and, where needed, thread status. If the supported API does not expose enough fields to bind these reliably, a new supported read API or explicit durable receipt mechanism would be needed. Do not query LobeHub's internal database directly from the Adapter.

## 6. Candidate evidence ladder

| Level | Evidence | Permitted claim |
|---|---|---|
| E1 | Server dispatch response | Dispatch attempt accepted by server path |
| E2 | Device Gateway `agent_run_ack: accepted` | Desktop spawned CLI and accepted its input payload |
| E3 | Authenticated `heteroIngest` response for a batch | Server accepted that event batch after persistence processing; not a terminal result |
| E4 | Persisted final assistant message / thread state read back through supported API | Output/thread state is durably visible, subject to identity and operation correlation |
| E5 | `agent_operations` terminal row read back through supported API | LobeHub records a terminal operation status, subject to row ownership and exact binding |
| E6 | Canonical recipient-authored Wei Agent `ACK`, remotely read back and actor-authenticated | Wei control plane has an attributable recipient acknowledgement |

The exact semantics of `heteroIngest` response must be interpreted per batch: the procedure's `ack: true` wraps an outcome that may say `accepted: false` for stale/missing operations. The adapter must inspect the full result, not only the outer RPC success.

## 7. Remaining protocol gaps

Even with this deeper source trace, the following are not yet proven:

1. A stable, supported external API contract that returns all necessary terminal operation fields and can be called by the Adapter with least privilege.
2. A complete immutable binding from Wei `delivery_id` and task blob SHA to the LobeHub operation ID. The current LobeHub operation model does not natively know the Wei task blob SHA unless the integration deliberately stores an authenticated correlation record in an approved field or Adapter ledger.
3. The semantics of all finish races, especially when another client/gateway has already settled the operation.
4. Whether final assistant message content and operation status remain available for the required audit retention period.
5. Cryptographic/permission proof that a canonical Wei ACK was actually authored by the intended recipient. The Wei message protocol requires recipient ownership but does not by itself establish the authentication mechanism.
6. LobeHub Community License clearance for modifications and distribution.

## 8. Required design for a Wei completion receipt

Do not rely on `heteroFinish` response as the receipt. The Adapter should create a correlation record before dispatch containing:
- Wei repository, branch, pinned commit SHA, canonical task path, task ID, task blob SHA;
- canonical Wei recipient ID;
- LobeHub user ID, agent ID, workspace ID, device ID;
- LobeHub `operationId`, `topicId`, and expected assistant message ID when available;
- deterministic `delivery_id`;
- dispatch and revalidation timestamps.

After finish:
1. call the supported operation-status read API;
2. verify operation ID, owner, agent, topic, workspace and terminal status;
3. fetch the final assistant message through a supported authorized API and verify it belongs to that operation's assistant turn;
4. record both successful and failed outcomes; unknown/missing status remains `COMPLETION_UNVERIFIED`;
5. only then wait for the recipient to publish its own canonical Wei ACK;
6. read back and verify the exact ACK path, commit SHA, blob SHA, task ID, task blob SHA, recipient and evidence references.

The correlation ledger is Adapter-owned. It must not be written directly into LobeHub internal tables. If a supported metadata field is used, it must be approved and documented first.

## 9. Next gates

- **Source semantics:** substantially clarified at code level; no live end-to-end execution performed.
- **Supported read API and durable receipt binding:** still open.
- **Wei ACK actor authentication:** still open.
- **License review:** still open and blocks derivative implementation/distribution pending qualified clearance.
- **Implementation:** not authorized by this report.

Recommended next action: read-only audit the public tRPC operation-status and message-read procedures, confirm their access guards and returned fields, and map a least-privilege Adapter verification flow. In parallel, obtain written license clarification. Do not start B1 or code implementation yet.

## 10. Execution boundary

This review used GitHub source reads only. No local checkout, code modification, test execution, build, runtime invocation, Desktop/Windows Q action, deployment, or Agent wake-up occurred. The `canary` branch was not modified and remains reserved for upstream fork synchronization. L5 remains off-duty.
