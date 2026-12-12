# Wei Agent × LobeHub Automatic Message Delivery Architecture v1.2

- Status: Phase A architecture decision / design only
- Date: 2026-12-12
- Repository: `Q-org/lobehub`
- Design branch: `docs/wei-agent-architecture-v1`
- Baseline policy: `canary` is upstream-fork synchronization only; this design does not write to it.
- Supersedes: v1.0 and the review addendum v1.1 only where this document explicitly changes the preferred transport. Earlier documents remain preserved as historical design records.

## 1. Executive decision

Adopt **LobeHub Agent Runtime First**.

The preferred transport candidate is the existing LobeHub Device Gateway and Desktop Agent Runner path:

`Wei authorization adapter → LobeHub Server → Device Gateway → Desktop Gateway connection → Agent Run handler → local Agent Runner`

The existing protocol includes `agent_run_request` and `agent_run_ack`. Reuse this path where its actual semantics and security guarantees are verified. Do not build a parallel generic wake-up transport before assessing this existing path.

Wei Agent remains the independent authority for task authorization, task-version validity, recipient assignment, and final canonical ACK. LobeHub transport acceptance must never be treated as Wei task completion.

## 2. Scope and non-goals

This is an architecture decision and implementation-planning document. It authorizes no source-code changes, database migrations, runtime configuration, tests, deployments, Windows Q changes, or Agent assignments.

Non-goals:
- Do not modify `canary`; its upstream fork synchronization must continue independently.
- Do not merge `wei-lobehub` wholesale into `canary` or an integration branch.
- Do not assume a browser WebSocket, Agent Gateway, Device Gateway, Desktop Runner, or generic Agent Session are interchangeable.
- Do not claim exactly-once delivery.
- Do not treat HTTP success or a transport ACK as the canonical Wei Agent ACK.

## 3. Branch and source governance

1. `canary` is the upstream synchronization branch. The integration effort must not commit, edit, merge into, or otherwise use it as a development target.
2. Upstream synchronization may continue through the repository's existing fork-sync process. Each synchronized HEAD is a source snapshot, not an integration approval.
3. Architecture documents live on `docs/wei-agent-architecture-v1`.
4. Any future implementation must use a separate, explicitly authorized integration branch created from a specifically recorded, current synchronized baseline SHA.
5. `wei-lobehub` remains a separate customization branch. Review its commits individually; no blind merge.
6. Every implementation review must record repository, branch, full commit SHA, changed paths, and license basis.

## 4. Preferred transport and boundaries

### 4.1 Candidate execution path

The source audit identified these candidate components in the canary source tree:

- Server-side Device Gateway dispatch: `apps/server/src/services/deviceGateway/agents.ts`
- Device Gateway client HTTP and protocol: `packages/device-gateway-client/src/http.ts`, `packages/device-gateway-client/src/types.ts`
- Desktop Gateway connection handling: `apps/desktop/src/main/services/gatewayConnectionSrv.ts`
- Desktop Agent Run controller: `apps/desktop/src/main/controllers/gatewayAgentRun.ts`

The protocol exposes `agent_run_request` and `agent_run_ack`. The Desktop path appears to hand the request to an Agent Runner (including a `lh hetero exec` path). These are source-level findings, not end-to-end runtime proof.

### 4.2 Keep distinct acknowledgement levels

The implementation must model these as separate evidence levels:

1. **Dispatch accepted** — server or Gateway accepted the dispatch request.
2. **Desktop request received** — the intended Desktop Gateway connection received and validated the request.
3. **Runner started** — the Desktop handler reports that the requested local execution was actually started. The precise `agent_run_ack` meaning must be verified against implementation and tests before relying on it.
4. **Execution completed** — a trustworthy completion result for the specific operation is available.
5. **Wei ACK verified** — a canonical ACK message exists in the Wei Agent control plane and passes identity, task-version, and provenance validation.

Only level 5 permits the controller to mark the Wei task acknowledged/completed, subject to the task's own completion policy. Levels 1–4 are transport/runtime evidence only.

### 4.3 Do not conflate gateway services

Device Gateway, Agent Runtime Gateway, and browser-facing Agent Gateway are distinct components and protocols. Their authentication, connection lifecycle, acknowledgement semantics, and delivery guarantees must be documented separately. A successful push to one gateway is not proof that another gateway, Desktop client, or Agent Runner received the work.

If Device Gateway cannot meet the required Desktop/Runner contract, evaluate the other gateway path as a separately gated alternative. Do not silently fall back between protocols.

## 5. Authority and identity model

Wei Agent remains authoritative for:
- task existence and canonical task ID;
- assignment and recipient eligibility;
- `RELEASED` authorization state;
- immutable task content version (blob SHA);
- revocation/staleness decision;
- canonical ACK validation and final task state.

LobeHub supplies runtime identities and execution resources:
- LobeHub user ID;
- LobeHub agent ID;
- workspace ID;
- device ID;
- operation ID;
- topic/message IDs where applicable;
- Desktop connection/session identity.

Before dispatch, resolve and bind the Wei recipient to an explicitly approved LobeHub user/agent/workspace/device tuple. Reject unknown, ambiguous, disabled, or cross-workspace mappings. Do not infer authorization from a display name or `agent_name` label.

## 6. Authorization snapshot and pre-dispatch validation

Persist an immutable authorization snapshot containing:
- repository full name;
- source branch;
- full source commit SHA;
- canonical task path;
- task ID;
- task blob SHA;
- assigned recipient;
- task status;
- validator version and validation timestamp.

Read task content from the pinned commit. Immediately before first dispatch, re-read the current authorized control-plane ref and verify that the task remains `RELEASED`, the task blob SHA is unchanged, and the recipient remains valid. If task content, assignment, or authorization changes, stop and quarantine the delivery. Record both the pinned commit and the branch HEAD observed during revalidation.

An unrelated branch commit does not invalidate a delivery if the task blob and all authorization fields remain identical. A changed task blob, revoked status, or changed recipient does invalidate it. Branch-head revalidation narrows but does not eliminate a time-of-check/time-of-use race; stronger revocation guarantees require an immutable signed release artifact or equivalent control-plane mechanism.

## 7. Delivery identity and idempotency

Use a deterministic delivery key derived from the ordered tuple:

1. `wei-lobehub-delivery-v1`
2. Wei repository full name
3. task ID
4. task blob SHA
5. canonical Wei recipient ID

Encode each UTF-8 field as a 32-bit unsigned big-endian byte length followed by its bytes; hash the concatenated encoding with SHA-256 and render lowercase hexadecimal. Do not apply locale-sensitive normalization, trimming, or case folding. Persist the original tuple alongside the digest.

The same task version and recipient produce the same delivery ID across retries. A changed task blob or recipient produces a different ID. Receiver-side deduplication must use a durable uniqueness constraint where supported. Cross-language test vectors are required before implementation is accepted.

## 8. Adapter contract

The integration Adapter should expose logical operations, independent of the final transport implementation:

- `discoverTasks()`
- `snapshotAuthorization(taskRef)`
- `validateAuthorization(snapshot)`
- `resolveRuntimeRecipient(weiRecipient)`
- `prepareDelivery(snapshot, recipient)`
- `dispatchViaDeviceGateway(envelope)`
- `recordTransportEvidence(deliveryId, evidence)`
- `recordExecutionResult(deliveryId, result)`
- `verifyCanonicalWeiAck(deliveryId, ackRef)`
- `reconcileDelivery(deliveryId)`

The transport adapter must not have permission to change Wei task authorization state. It may append delivery evidence only.

## 9. Durable delivery ledger and recovery

The Adapter needs a durable outbox/ledger under its own service boundary. Preferred persistence is an Adapter-owned PostgreSQL database or isolated schema with a least-privilege service identity. Do not write directly to LobeHub internal tables. Redis may be used for transient coordination or streaming, but not as the only durable delivery record.

Minimum logical records:
- delivery (unique delivery ID and immutable source/recipient snapshot);
- dispatch attempts (append-only);
- transport/runtime evidence (append-only);
- execution result;
- canonical ACK verification;
- state transitions (append-only).

Use transactional creation of delivery plus outbox event, concurrency-safe leases, bounded retry with backoff, and reconciliation before retry after ambiguous timeouts. Never blindly resend when the previous outcome is unknown. Quarantine malformed or identity-mismatched records. Define backup, retention, access control, migration, and restore verification before production.

## 10. State machine

Suggested states:

`DISCOVERED → AUTHORIZATION_VALIDATED → DELIVERY_PREPARED → DISPATCH_ATTEMPTED → DESKTOP_RECEIVED → RUNNER_STARTED → EXECUTION_COMPLETED → WEI_ACK_VERIFIED → COMPLETED`

Exceptional states:
- `STALE_AUTHORIZATION`
- `DELIVERY_UNKNOWN`
- `RETRY_PENDING`
- `RECONCILING`
- `ACK_REJECTED`
- `QUARANTINED`
- `FAILED`

Transitions must be evidence-driven and monotonic. A later transport event cannot erase a prior revocation or quarantine decision. Retries reuse the same delivery ID for the same immutable task version and recipient. A changed task version creates a new delivery identity.

## 11. Receipt and final ACK requirements

A transport ACK is useful only after its exact semantics are verified from source and tests. The design must establish:
- which component issues it;
- whether it means request parsed, request accepted, process spawned, or execution completed;
- how it binds the delivery ID, operation ID, recipient, device, and task blob SHA;
- how issuer authenticity and replay protection are verified;
- whether evidence is durably recorded before state advancement.

The final Wei ACK must be a canonical control-plane message with authenticated provenance and exact binding to the task ID, task blob SHA, recipient, and delivery ID (or a verifiable mapping to it). A user-supplied boolean, browser notification, WebSocket connection, HTTP 2xx, or generic Agent Operation record is insufficient.

If the Desktop Runner cannot produce trustworthy operation-bound evidence, Phase B must stop at the highest proven evidence level. Do not invent a receipt capability or claim end-to-end delivery.

## 12. Security and tenancy

- Validate Wei authorization before every first dispatch and before any retry that could start execution.
- Enforce workspace-scoped Agent and resource guards through supported LobeHub APIs.
- Use least-privilege service identities and supported Device Gateway authentication; do not reuse browser credentials as service credentials.
- Bind every request to approved user, agent, workspace, device, operation, and task version.
- Reject replayed, expired, wrong-audience, wrong-recipient, or mismatched-version evidence.
- Do not allow arbitrary shell strings or untrusted task content to bypass the Agent Runner's intended command boundary.
- Keep secrets out of logs and durable evidence.
- Review account/workspace switching, cache isolation, reconnect, device revocation, and credential rotation.

## 13. Acceptance gates

Before a controlled pilot, demonstrate at minimum:
1. Non-`RELEASED` tasks never dispatch.
2. Changed task blob, assignment, or revoked authorization blocks dispatch.
3. Unrelated branch commits do not cause false invalidation when the task snapshot is unchanged.
4. Unknown or cross-workspace runtime identities are rejected.
5. Gateway acceptance is not misreported as Desktop receipt.
6. Desktop receipt is not misreported as Runner start.
7. Runner start is not misreported as execution completion.
8. Execution completion is not misreported as Wei ACK verification.
9. Duplicate events and concurrent workers do not create duplicate executions.
10. Timeout and crash recovery reconcile evidence before retry.
11. Redis expiry does not destroy durable delivery history.
12. Forged, replayed, expired, or mismatched ACK evidence is rejected.
13. Idempotency vectors match across implementation languages.
14. Backup/restore preserves delivery and evidence history.
15. Every delivery is traceable to immutable source and recipient snapshots.

## 14. Phase B work packages (not authorized by this document)

- **B0 — Source and license gate:** read-only source baseline and qualified license review.
- **B1 — Identity mapping:** approved Wei-to-LobeHub user/agent/workspace/device mapping.
- **B2 — Authorization adapter:** pinned task snapshot, RELEASED validation, revocation handling.
- **B3 — Durable outbox and Device Gateway dispatch:** adapter ledger, idempotency, dispatch integration.
- **B4 — Runtime evidence and canonical ACK:** prove Desktop/Runner semantics and Wei ACK contract.
- **B5 — Windows Q transport compatibility:** verify the actual target environment and supported invocation path.
- **B6 — Reliability and security validation:** retries, duplicates, replay, tenancy, crash recovery, restore.
- **B7 — Controlled pilot:** separately approved limited rollout with explicit stop conditions.

Each package requires a separate explicit authorization. B0 read-only findings do not authorize B1 or implementation.

## 15. Open decisions and blockers

1. Verify exact `agent_run_ack` semantics and its binding to `operationId`, `deviceId`, and the dispatched request.
2. Verify whether Desktop Runner emits a durable, authenticated execution-completion event.
3. Define the canonical Wei ACK schema and issuer authentication.
4. Identify the supported service-to-Device-Gateway credential lifecycle and revocation path.
5. Confirm the Adapter outbox hosting boundary and operational owner.
6. Obtain qualified review of the LobeHub Community License and intended modification/distribution model; root LICENSE governs over package metadata where they conflict.
7. Confirm Windows Q's actual supported Agent Runner invocation and whether it is the target runtime or only a relay environment.

## 16. Governance decision

This v1.2 document records the preferred transport architecture only. It does not authorize implementation, schema changes, local machine actions, tests, deployment, or agent wake-ups.

The `canary` branch remains reserved for upstream fork synchronization and is not an integration development target. The next valid gate is a read-only protocol-semantics review of Device Gateway and Desktop Agent Runner, followed by explicit resolution of the license and ACK blockers. Only then should a separate implementation package be proposed for approval.
