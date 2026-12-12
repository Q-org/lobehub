# Wei Agent × LobeHub Device Gateway Protocol Semantics Review v1.3

- Status: Phase A read-only source review
- Date: 2026-12-12
- Repository reviewed: `Q-org/lobehub`
- Source ref: `canary`
- Source baseline: `b5ec23e2780302f8fbea311ddfa052ccc29c41bb`
- Design branch: `docs/wei-agent-architecture-v1`
- Related design: `.agent/design/WEI-LOBEHUB-AUTOMATIC-MESSAGE-DELIVERY-ARCHITECTURE-v1.2.md`
- Control-plane protocol reviewed: `Q-org/wei-agent@main`

## 1. Executive result

The source review confirms that Device Gateway's `agent_run_ack: accepted` is a **process-spawn acknowledgement**, not an execution-completion acknowledgement.

The Desktop implementation starts the embedded `lh hetero exec` child process, writes the input payload to stdin, and then resolves the ACK as `accepted`. The ACK therefore proves that the Desktop handler reached the child-process spawn path and accepted the input write; it does not prove that the external Agent completed, that the final output was persisted, or that a canonical Wei Agent ACK was published.

The source also contains a richer completion/recovery path for heterogeneous Agent sessions. However, that path has multiple events and persistence boundaries; it must not be collapsed into one generic "completed" signal.

**Decision:** keep Device Gateway as the preferred transport candidate, but keep the B4 receipt/completion integration gate BLOCKED until the operation-bound completion evidence and its durable server-side binding are verified end-to-end. No source code or runtime validation was performed in this review.

## 2. Source evidence

Reviewed files and observed blob SHAs:

| File | Blob SHA | Relevant observation |
|---|---|---|
| `packages/device-gateway-client/src/types.ts` | `e72f22ac60cbc4d7acfa6fe70572aecf17432810` | Defines `agent_run_request`; request carries operation, topic, workspace, JWT, and execution context. |
| `apps/server/src/services/deviceGateway/agents.ts` | `b91124161f8214e357dde29f7e78118f209a5b61` | Server dispatches a run through the Device Gateway client and returns dispatch result/error. |
| `apps/desktop/src/main/services/gatewayConnectionSrv.ts` | `1bcbdcbf51f717cd5b089283b7247293113cb7c2` | Desktop receives `agent_run_request`, invokes the handler, and sends `agent_run_ack` with the returned status. |
| `apps/desktop/src/main/controllers/gatewayAgentRun.ts` | `b744a5575d0b1e1e17d66e984244f9b9cbcc26b8` | Documents ACK as spawn outcome and returns the spawn handler's accepted/rejected result. |
| `apps/desktop/src/main/controllers/HeterogeneousAgentImpl.ts` | `e78a587e2fc2abff8912460858a717abc1a964a1` | Spawns the embedded CLI; accepted is settled after child `spawn`, process registration, and stdin write/end. |
| `apps/server/src/routers/lambda/aiAgent/operationStatus.ts` | `04a9c59cbe278f87a6809be78bde9df00f20bb07` | Exposes operation status/history; documents retained stream journal and uses persistent Thread status with Redis as optional realtime supplement for SubAgent task status. |
| `apps/server/src/modules/AgentRuntime/GatewayStreamNotifier.ts` | `2ac4b1bd9bb98d1ce9c85fefb3d703fcc132c70a` | Stores stream events through the inner event manager before best-effort Gateway push; Gateway is an additional push channel, not the durable source. |

## 3. Exact meaning of the Device Gateway ACK

Observed Desktop flow:

1. `gatewayConnectionSrv.ts` receives `agent_run_request`.
2. It calls the configured Agent Run handler.
3. `gatewayAgentRun.ts` validates required runtime inputs/credentials and calls `spawnLhHeteroExec`.
4. `HeterogeneousAgentImpl.spawnLhHeteroExec` spawns the embedded CLI process.
5. On the child's `spawn` event, it registers the child for cancellation, writes the stdin payload, ends stdin, and resolves `{ status: 'accepted' }`.
6. The Gateway connection sends `agent_run_ack` with the operation ID and accepted/rejected status.

Therefore:

- `accepted` = Desktop-side process spawn path accepted the run input.
- `rejected` = preflight, credential, spawn, or input-write failure was reported.
- Neither value is a final task result.
- Child process exit is separately observed; exit alone is not proof that final output was durably persisted or acknowledged by the control plane.

## 4. Completion and persistence evidence

The source contains several distinct completion-related signals:

- The Desktop heterogeneous Agent implementation observes process exit and drains/flushes output processing before emitting its session-complete broadcast in its normal local session lifecycle.
- Its comments explicitly distinguish CLI process exit from renderer-side persistence: the process-exit ledger can remain until the executor's terminal handling and persistence settle.
- The server's SubAgent task status path maps persistent PostgreSQL Thread statuses such as `Completed` and `Failed`; Redis operation state is an optional realtime supplement and may have expired.
- The operation stream history endpoint reads the retained event journal. The router comments say the CLI treats this journal as authoritative and Gateway WebSocket as a wake-up.
- GatewayStreamNotifier stores events in its inner stream event manager before attempting the additional Gateway push. Some push paths are best-effort.

These findings are promising for a completion-evidence design, but they do **not yet establish** a single, authenticated, durable receipt contract for a Wei delivery. In particular, this review did not prove that every Device Gateway-dispatched operation can be joined unambiguously to a persistent Thread/message record using the same operation ID and exact task version, nor that the completion evidence is exposed through a supported API with the required authorization and retention guarantees.

Required follow-up:
1. Trace the full Desktop `heteroFinish`/ingest path and its server persistence transaction.
2. Identify the authoritative persisted row(s) and supported read API for a Device Gateway operation.
3. Prove the join keys: `delivery_id`, `operationId`, `assistantMessageId`, `topicId`, `workspaceId`, user/agent/device identity.
4. Prove success/failure/cancel semantics and how incomplete or interrupted runs are represented.
5. Confirm retention and recovery behavior when Redis state expires or Desktop disconnects.
6. Confirm the result is bound to the exact immutable Wei task blob SHA, not merely to an LobeHub operation.

Until then, label execution completion as **NOT YET PROVEN FOR THE WEI DELIVERY CONTRACT**.

## 5. Canonical Wei ACK contract

The current normative protocol is `Q-org/wei-agent@main:.agent/messages/README.md` (blob `d71f2ec0ae0d457be9d619e8ea072752d916f122`) and `.agent/messages/MESSAGE-TEMPLATE.md` (blob `c277a679c28bfa1344251d5b7c75067f6d5d43cd`).

Confirmed rules:

- Canonical Messages are append-only Markdown records under `.agent/messages/<SENDER>/outbox/`.
- Required front-matter includes `message_id`, `authored_at_utc`, `from`, `to`, `conversation_id`, `task_id`, `protocol_version`, `message_type`, and `message_status`.
- `ACK` is an allowed `message_type`.
- ACKs are separate canonical Messages in the acknowledging sender's own outbox.
- Recipient owns its receipt/read/ACK confirmations. Do not create a receipt, read confirmation, or ACK on behalf of another actor without explicit attributable evidence.
- A commit or message publication does not prove notification, receipt, reading, ACK, review, acceptance, or task completion.
- A canonical Message is `STORED` only after remote publication and exact read-back verification of path, commit SHA, blob SHA, and content.
- An ACK or forward never grants task permission; the authoritative Task remains the permission source.

Consequently, LobeHub must not manufacture a Wei ACK as though it were authored by the recipient. The integration may prepare a proposed ACK payload or link to evidence, but only the actual recipient identity or a separately authorized controller identity may publish the canonical ACK according to the control-plane protocol.

The protocol does not define a machine-verifiable cryptographic identity envelope for ACK authorship. Before automation relies on ACK authenticity, the project must decide how GitHub author identity, token/App identity, signing, and repository permissions prove the actual recipient. Git commit author text alone is not sufficient proof of authenticated actor identity.

## 6. License gate

The `canary` root `LICENSE` blob `96025078db1637a3b5c34c8297e11fdfdd6834e4` is the LobeHub Community License. It says commercial use without source modification is permitted, while developing and distributing a derivative work requires a commercial license. The root `package.json` metadata saying MIT does not override the root LICENSE.

This is a source observation, not legal advice. The exact planned deployment, modification, internal use, and distribution model must be reviewed by qualified counsel and/or clarified in writing with LobeHub before derivative implementation or distribution. Contact information in the license: `hello@lobehub.com`.

## 7. Updated evidence ladder

| Level | Evidence | What it proves | What it does not prove |
|---|---|---|---|
| E1 | Server dispatch accepted | Server/Gateway accepted dispatch attempt | Desktop receipt |
| E2 | `agent_run_ack: accepted` | Desktop spawned CLI and accepted stdin payload | Agent completion or durable result |
| E3 | Authenticated operation-bound terminal event | Candidate execution terminal result | Durable result unless persistence is verified |
| E4 | Persisted LobeHub message/thread/operation record | Durable LobeHub result, if exact join and status semantics are verified | Wei ACK |
| E5 | Canonical recipient-authored Wei `ACK` Message, remotely read back and actor-authenticated | Wei control-plane acknowledgement | Any additional task acceptance/review beyond its content |

No state may skip an evidence level. E5 must be authored by the recipient or an explicitly authorized controller identity and must cite the exact task version and relevant LobeHub operation evidence.

## 8. Gate status and recommended next action

- Device Gateway as preferred transport candidate: **CONFIRMED AT SOURCE-STRUCTURE LEVEL**.
- `agent_run_ack accepted` means process spawn/input accepted: **CONFIRMED**.
- Authenticated durable completion receipt for the Wei delivery contract: **NOT YET PROVEN**.
- Canonical Wei ACK record format and recipient ownership: **CONFIRMED FROM CONTROL-PLANE PROTOCOL**.
- Cryptographic/permission proof of ACK actor identity: **OPEN**.
- LobeHub derivative-work license clearance: **OPEN / BLOCKER FOR MODIFICATION AND DISTRIBUTION**.

Recommended next action is another read-only source trace of the Desktop `lh hetero exec` ingest/finish pipeline and server persistence path, followed by a written license clarification. No implementation package should be opened until these gates are resolved.

## 9. Execution boundary

This review performed GitHub source reads only. No local checkout, source modification, build, test, runtime invocation, Desktop/Windows Q action, deployment, or Agent wake-up occurred. The `canary` branch was not modified; it remains reserved for upstream fork synchronization. L5 remains off-duty.
