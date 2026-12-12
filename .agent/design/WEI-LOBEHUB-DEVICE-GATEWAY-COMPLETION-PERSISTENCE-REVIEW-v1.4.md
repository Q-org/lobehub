# Wei Agent × LobeHub Device Gateway Completion and Persistence Review v1.4

- Status: Phase A read-only source audit
- Date: 2026-12-12
- Repository: `Q-org/lobehub`
- Source branch: `canary` (upstream-sync branch; read only)
- Source HEAD verified during review: `b5ec23e2780302f8fbea311ddfa052ccc29c41bb`
- Design branch: `docs/wei-agent-architecture-v1`
- Related design: `.agent/design/WEI-LOBEHUB-AUTOMATIC-MESSAGE-DELIVERY-ARCHITECTURE-v1.2.md`
- Related protocol review: `.agent/design/WEI-LOBEHUB-DEVICE-GATEWAY-PROTOCOL-SEMANTICS-REVIEW-v1.3.md`

## 1. Executive conclusion

The read-only source trace establishes a complete **LobeHub-side execution reporting path** for Device Gateway runs:

`Device Gateway → Desktop Agent Run handler → embedded lh hetero exec → authenticated tRPC event ingest → server persistence → CLI terminal finish callback → LobeHub CompletionLifecycle`

This materially improves the evidence available beyond `agent_run_ack`.

Key conclusions:

1. `agent_run_ack: accepted` is only the Desktop process-spawn/input-acceptance ACK.
2. The embedded CLI then streams adapted events to `aiAgent.heteroIngest` using an operation-scoped JWT.
3. The server persistence handler writes streamed message/thread/topic state before publishing the corresponding realtime events; the producer receives the ingest response after that handler and fanout complete.
4. After the Agent process exits, the CLI drains its ingest queue and calls `aiAgent.heteroFinish` with a terminal result.
5. The server processes that terminal callback, persists terminal message/operation/thread lifecycle state, and runs `CompletionLifecycle.completeOperation` plus completion hooks.

**This is a strong candidate for operation-bound LobeHub completion evidence. It is not a Wei Agent canonical ACK, and it is not device-attested proof of the real-world actor.** The operation JWT is a server-issued bearer credential scoped to an operation/user/workspace and capabilities. The flow does not carry the Wei task blob SHA or a Wei delivery ID as a native first-class field. The Adapter must bind those values to the LobeHub `operationId` in its own durable ledger.

## 2. Source baseline and reviewed files

The `canary` branch HEAD was read from GitHub during this review and remained `b5ec23e2780302f8fbea311ddfa052ccc29c41bb`. The branch was not modified.

| File | Blob SHA | Evidence |
|---|---|---|
| `apps/desktop/src/main/controllers/gatewayAgentRun.ts` | `b744a5575d0b1e1e17d66e984244f9b9cbcc26b8` | Validates operation JWT is present; forwards request fields to embedded CLI; waits for actual child spawn before returning ACK. |
| `apps/desktop/src/main/controllers/HeterogeneousAgentImpl.ts` | `e78a587e2fc2abff8912460858a717abc1a964a1` | Spawns embedded CLI with `hetero exec --operation-id ... --topic ... --render none`; ACK settles on child spawn and stdin write/end. |
| `apps/cli/src/commands/hetero/index.ts` | `fbe5c29c677344d7aa9c110e8f1ca15cd563b266` | Enables server-ingest mode when topic is present; creates ingester, heartbeat and token renewal; drains events and calls finish after Agent process exit. |
| `apps/cli/src/utils/TrpcIngestSink.ts` | `f8495ce3b66d324e28ce661d2f33e532edec94fd` | Sends event batches to `aiAgent.heteroIngest` and terminal receipt to `aiAgent.heteroFinish`; documents operation-scoped JWT. |
| `apps/server/src/routers/lambda/aiAgent/hetero.ts` | `fe3ff0a275db748e05f98e4ad5a3ecfad50161e0` | Validates input and operation callback capability; routes ingest and finish to server service. |
| `apps/server/src/services/heterogeneousAgent/index.ts` | `6c6584997072f2f5377796fe6e6960f75715d30f` | Ingest persistence/fanout and terminal completion lifecycle. |
| `apps/server/src/services/heterogeneousAgent/HeterogeneousPersistenceHandler/index.ts` | `b3d0323d415c76f4840d0635d5aba7c6cb35eca5` | Event reducer, message/thread/topic writes, per-event idempotency and per-batch content flush. |
| `apps/server/src/services/heterogeneousAgent/operationPrincipal.ts` | `808ec6a2bb645593d85ad0c4d0777bbd78ead0ca` | Validates operation JWT claims against durable operation/user/workspace and current permissions. |

## 3. Desktop dispatch and ACK semantics

The Desktop handler:
- rejects a request without a non-empty operation JWT;
- uses the server-supplied run credential where applicable and rejects invalid credentials rather than silently falling back to another login;
- forwards `operationId`, `topicId`, `workspaceId`, `assistantMessageId`, JWT, prompt, and runtime options to the embedded CLI;
- registers the spawned process for cancellation by `operationId`.

The Desktop controller comment explicitly says the embedded CLI performs `spawn → adapt → BatchIngester → heteroIngest/heteroFinish → server → Gateway → clients`. It waits until the process has spawned (or failed early) before acknowledging the server request.

The lower-level `spawnLhHeteroExec` settles `accepted` after the child emits `spawn`, registers the child, writes the input payload and ends stdin. It does not await the Agent process's completion.

## 4. CLI event-ingest path

When `--topic` is supplied, CLI server-ingest mode requires a server-allocated `--operation-id`. It creates:
- `TrpcIngestSink`;
- `CoalescingBatchIngester` (with secret masking where configured);
- operation heartbeat that emits events through the ingester;
- operation-token renewal for long-running work;
- authenticated image upload helpers where needed.

The sink sends batches through `aiAgent.heteroIngest.mutate()` with `agentType`, `assistantMessageId`, `events`, `operationId`, and `topicId`. It treats an explicit `accepted: false` as refusal; legacy responses without that field remain compatible.

The producer waits for `serverIngester.drain()` before sending the terminal finish callback. Thus a successful finish attempt is sequenced after the CLI has drained its pending event batches.

## 5. Server persistence path

The `heteroIngest` tRPC procedure:
1. checks the operation callback capability;
2. resolves the workspace and share-visitor scope;
3. constructs `HeterogeneousAgentService`;
4. invokes `heteroIngest()`;
5. returns the service outcome to the producer.

The service:
- refreshes the running operation lease;
- redacts secrets from events before persistence;
- invokes `HeterogeneousPersistenceHandler.ingest()`;
- writes message/thread/topic state through database models;
- flushes accumulated main and sub-agent content after every accepted batch;
- only then publishes not-yet-published events to the stream fanout;
- tracks per-event processing/publication keys so retries can skip work already applied.

The persistence handler marks an event processed only after its handler succeeds. If a DB side effect throws, the event remains eligible for retry. This is an event-level idempotency mechanism, not proof that the entire multi-event batch is one database transaction.

**Important source-comment discrepancy:** the router's leading comment still describes an earlier Phase 2a pub/sub-only implementation with no DB persistence. The current service implementation explicitly invokes the persistence handler and flushes database-backed message/thread/topic state before publishing. The implementation path and its tests are the relevant current evidence; the stale comment should not be used to conclude that no DB persistence exists.

The operation trace recorder is a separate evidence stream. Some trace/stream facilities use Redis or external snapshot storage; do not treat their retention as equivalent to durable Message/Thread/operation records.

## 6. Terminal finish and LobeHub completion

After the Agent process exits, the CLI:
1. waits for the Agent process exit result;
2. stops heartbeat;
3. drains the ingest queue;
4. derives success/error/interrupted outcome from process exit, terminal stream errors, ingest failure and cancellation;
5. finalizes the local trace;
6. calls `aiAgent.heteroFinish` with `operationId`, `topicId`, `agentType`, terminal result, optional error, and optional native session ID.

The server `heteroFinish` procedure checks the `hetero:finish` operation capability, resolves workspace scope, and calls `HeterogeneousAgentService.heteroFinish()`.

The service:
- checks for a previously recorded ingest rejection and downgrades a reported success to error when required;
- calls `HeterogeneousPersistenceHandler.finish()` to persist finish-only errors and close pending intervention state;
- settles the topic's running-operation marker when appropriate;
- publishes terminal `agent_runtime_end` evidence;
- loads operation lifecycle metadata;
- invokes `CompletionLifecycle.completeOperation()`, which owns terminal operation persistence and lifecycle hooks;
- updates thread/session metadata where applicable.

The `{ ack: true }` returned by `heteroFinish` means the server endpoint completed its terminal callback path. It is **not** a Wei Agent ACK and does not by itself prove a Wei recipient reviewed or accepted the task.

## 7. Authentication and binding limits

The operation callback guard checks:
- JWT `operation_id` equals the requested operation ID;
- JWT includes the required capability (`hetero:ingest` or `hetero:finish`);
- the OIDC user is still active;
- the durable operation row exists and matches the token subject and workspace;
- model/provider claims match when present;
- workspace membership remains active;
- the user retains the required model-invocation permission.

This is meaningful server-side operation authorization. It is not device hardware attestation or proof of a human/Agent's identity independent of the bearer token.

The LobeHub ingest/finish payloads bind to `operationId`, `topicId`, `assistantMessageId`, and Agent type. They do not natively include the Wei task blob SHA or Wei `delivery_id`. The Wei Adapter must store a durable mapping:

`delivery_id ↔ Wei task_id + task_blob_sha + recipient ↔ LobeHub operationId + userId + agentId + workspaceId + deviceId + topicId + assistantMessageId`

The Adapter must verify the operation's identity and terminal state against its own immutable authorization snapshot before accepting it as completion evidence.

## 8. Updated evidence ladder

| Level | Evidence | Permitted interpretation |
|---|---|---|
| E1 | Server dispatch accepted | Dispatch attempt accepted by server/Gateway. |
| E2 | Device Gateway `agent_run_ack: accepted` | Desktop spawned the embedded CLI and accepted its input. |
| E3 | Authenticated `heteroIngest` response after server persistence handler | A specific event batch was accepted and persisted/published by LobeHub. Not whole-run completion. |
| E4 | Authenticated `heteroFinish` callback plus durable operation/message/thread terminal state | LobeHub recorded a terminal outcome for this operation. |
| E5 | Canonical recipient-authored Wei `ACK`, remotely read back and actor-authenticated | Wei control-plane acknowledgement. |

Do not infer E4 from E2. Do not infer E5 from E4.

## 9. Remaining gaps and blockers

1. **No Wei task-version binding in LobeHub native payload:** Adapter must bind and verify `delivery_id` and task blob SHA in its own durable ledger.
2. **No device attestation:** operation JWT proves possession of a scoped bearer token, not hardware identity or non-repudiation by the physical device.
3. **Terminal callback retry is bounded and in-memory:** `TrpcIngestSink.sendFinish` retries transient errors up to a bounded number of attempts, but its own comment says this receipt is not durable across killing the wrapper. A crash after process exit but before finish delivery can leave ambiguous terminal state; server-side reconciliation/watchdog behavior must be included in the Adapter recovery design.
4. **No canonical Wei ACK automation identity:** control-plane protocol says recipient owns ACK publication. A secure actor-authentication mechanism for automated publication remains to be decided.
5. **License remains open:** LobeHub Community License clarification/legal review is still required before derivative source implementation or distribution.

## 10. Decision and next gate

- Device Gateway + Desktop Agent Runner + CLI ingest/finish is confirmed as the preferred LobeHub transport and lifecycle path at source level.
- LobeHub provides operation-scoped authenticated ingest and terminal lifecycle callbacks with DB-backed persistence.
- `agent_run_ack` remains a spawn ACK only.
- LobeHub `heteroFinish` is a LobeHub operation terminal callback, not a Wei ACK.
- B1 implementation remains **NOT AUTHORIZED** by this review and should remain blocked until the license question, adapter durable mapping/outbox, terminal callback recovery, and canonical Wei ACK actor authentication are resolved.

Recommended next action: perform a narrowly scoped read-only audit of `agentOperations` lifecycle status transitions and watchdog/abandon recovery, then draft the Adapter-to-operation correlation and reconciliation contract. Seek qualified license clarification in parallel.

## 11. Execution boundary

This review used GitHub source reads only. No local checkout, source modification, build, test execution, runtime call, Desktop/Windows Q action, deployment, or Agent wake-up occurred. The `canary` branch remains untouched and reserved for upstream fork synchronization. L5 remains off-duty.
