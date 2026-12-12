# Wei Agent × LobeHub Automatic Message Delivery Architecture

**Document ID:** WEI-LOBEHUB-AUTOMATIC-MESSAGE-DELIVERY-ARCHITECTURE-v1.0  
**Status:** Phase A design baseline — proposed, not implemented  
**Date:** 2026-12-12  
**Target:** `Q-org/lobehub`  
**Baseline:** `canary` @ `b5ec23e2780302f8fbea311ddfa052ccc29c41bb`

## 1. Decision

Adopt **LobeHub First, Wei Agent Integration Second**. Reuse LobeHub's existing Agent, Workspace, Topic, Message, Task, Agent Operation, notification, Gateway, and streaming capabilities. Add a narrow Wei-LobeHub Adapter at the boundary; do not create a parallel agent runtime, message store, or task authority.

Authority remains split:
- **Wei Agent / GitHub control plane:** canonical task, assignment, RELEASED authorization, immutable task version, canonical message and ACK.
- **LobeHub:** Agent/Workspace/Topic context, durable Message and Agent Operation records, Gateway/realtime transport, Agent Session experience.
- **Adapter:** validate, map, route, deduplicate, collect receipt, reconcile. It cannot grant task authority.

This document authorizes architecture planning only. It does not authorize code changes, schema changes, builds, tests, runtime activation, deployment, agent wake-up, or production delivery.

## 2. Scope and exclusions

In scope: baseline reuse assessment, identity/data mapping, Adapter contract, delivery state machine, evidence semantics, security, failure recovery, Phase B work breakdown.

Out of scope: implementation; Windows Q transport changes; scheduler changes; source merges; production operation; any assumption that Gateway HTTP success proves Session receipt or execution.

## 3. Baseline evidence and constraints

The read-only assessment used:
- Repository: `Q-org/lobehub`
- Base: `canary` @ `b5ec23e2780302f8fbea311ddfa052ccc29c41bb`
- Compared fork branch: `wei-lobehub` @ `e894bcd2acfa97d72fc55b538883070bfd17247c`
- Assessment: `Q-org/wei-agent`, branch `chatgpt/lobehub-review-20261209`, report `.agent/reports/CHATGPT-TASK-20261209-LOBEHUB-002.md`, commit `7712133ea2486a46576c6a96a2b9367c79a306a1`.

Assessment findings:
1. LobeHub already contains Agent, Topic, Message, Workspace, Task, Agent Operation, notification, Redis streaming, Gateway and session UI concepts.
2. Redis Stream TTL was observed as two hours. Treat Redis as transient stream/replay support, not permanent audit evidence. Durable PostgreSQL Message/Agent Operation records and canonical Wei Agent records must support recovery.
3. Gateway HTTP push acceptance does not prove browser WebSocket receipt or Agent Session wake-up.
4. Notification inbox/realtime may be reused. The reviewed PushChannel uses Expo/APNs; this is not evidence of Web Push support.
5. Preserve workspace-aware resource guards. Do not bypass application authorization with direct DB writes.
6. Reviewed PWA Workbox API caching used NetworkFirst, five-minute max age, and 50 entries. Account/workspace cache isolation must be tested; no vulnerability is asserted here.
7. Community License file and MIT package metadata were both observed. Resolve applicable licensing terms before derivative distribution or production release.
8. The fork and canary histories diverged heavily: assessment recorded 5,597 commits ahead and one behind in the compared direction; merge base `7d49ea99329784b9449e4f5c545eff3ca26fcb09`. Do not blind-merge; review fork-specific changes individually.

Assessment was remote/read-only. No local checkout, build, test, production environment, Gateway runtime, push, or Session wake-up was performed. Runtime behavior remains unverified.

## 4. Target architecture

```text
Wei Agent GitHub Control Plane
  canonical task + blob SHA + assignment + RELEASED
                  |
                  v
       Discovery / Reconciliation
                  |
                  v
        Validation / Authorization
                  |
                  v
           Wei-LobeHub Adapter
      identity | envelope | idempotency
        delivery | receipt | ACK check
                  |
                  v
               LobeHub
  Workspace / Agent / Topic / Message / Operation
             Gateway / Agent Session
                  |
                  v
      Durable receipt + canonical Wei ACK
                  |
                  v
          Controller reconciliation
```

The Adapter is a translation and delivery boundary, not a second authority service.

## 5. Authority and entity mapping

| Wei Agent | LobeHub | Rule |
|---|---|---|
| `agent_id` | `agents.id` | Explicit allowlisted mapping; never display-name matching |
| `workspace_id` | `workspaces.id` | Must match authorized tenant/workspace |
| `topic_id` | `topics.id` | Must belong to resolved workspace/context |
| `message_id` | `messages.id` | Preserve source ID as correlation metadata |
| `task_id` | `tasks.id` or external ref | LobeHub task state never grants Wei authority |
| `operation_id` | `agent_operations.id` | Correlate runtime operation |
| `delivery_id` | Adapter-owned | Stable idempotency/reconciliation key |
| `ack_message_id` | Canonical Wei ACK ID | LobeHub ACK is not a substitute |

Use stable IDs and explicit mappings. Names, titles, and mutable labels are not security identities.

## 6. Adapter contract

Logical operations (exact API routes/signatures are a Phase B decision):
- `discoverTasks(cursor)`: discover candidates from configured Wei repository/branch/path.
- `validateTask(taskRef)`: validate repository, branch, path, task ID, blob SHA, recipient, assignment, status and required fields.
- `resolveAgent(recipient)`: resolve allowlisted Wei recipient to LobeHub Agent/Workspace/Topic.
- `prepareDelivery(validatedTask, target)`: create stable ID and immutable envelope.
- `deliverMessage(envelope)`: persist/submit through supported LobeHub application services and Gateway.
- `recordReceipt(deliveryId, receipt)`: record authenticated receiving-session evidence.
- `verifyAck(deliveryId, canonicalAckRef)`: verify canonical Wei ACK against recipient and exact task version.
- `reconcileDelivery(deliveryId)`: compare durable records and safely resolve uncertain outcomes.

Proposed envelope:

```json
{
  "schema_version": "1",
  "delivery_id": "<stable-id>",
  "source": {
    "repository": "Q-org/wei-agent",
    "branch": "<authorized-branch>",
    "task_id": "<task-id>",
    "task_path": "<canonical-path>",
    "task_blob_sha": "<immutable-blob-sha>"
  },
  "recipient": {
    "wei_agent_id": "<wei-agent-id>",
    "lobehub_agent_id": "<agent-id>",
    "workspace_id": "<workspace-id>",
    "topic_id": "<topic-id>"
  },
  "message": {
    "wei_message_id": "<canonical-message-id>",
    "message_type": "<typed-kind>",
    "content_ref": "<canonical-reference>"
  },
  "authorization": {
    "source_of_truth": "wei-agent-github",
    "status": "RELEASED",
    "validated": true,
    "validated_task_blob_sha": "<same-blob-sha>"
  }
}
```

The envelope is transport data, not an authorization token. The receiver must authenticate the Adapter and trust the validated control-plane context, not a client-supplied boolean.

Idempotency key (canonical, unambiguous encoding required):
```text
delivery_id = SHA256(task_id || task_blob_sha || recipient_id)
```
Same task version + recipient yields same key on retry. Changed blob SHA requires revalidation and a new delivery identity.

## 7. Authorization rules

Delivery is permitted only if all checks pass:
1. Repository is exactly the configured Wei Agent repository.
2. Branch and canonical task path are explicitly allowlisted.
3. Task ID/content parse and agree; required fields are present.
4. `assigned_to` contains the exact recipient token using the documented delimiter and case-insensitive matching.
5. `status` equals `RELEASED` case-insensitively.
6. `agent_name` is descriptive only and cannot override `assigned_to`.
7. Task blob SHA is captured and rechecked immediately before delivery.
8. Recipient resolves to one active allowlisted LobeHub Agent and authorized Workspace/Topic.
9. No field is missing, malformed, ambiguous, or stale.

Fail closed: quarantine/reject unknown recipients, mismatched workspace/topic, stale versions, ambiguous assignments, malformed records, and non-RELEASED tasks. LobeHub Task state, notification state, Gateway response, or Agent Operation state never independently grants authorization.

## 8. State machine and evidence

```text
DISCOVERED -> VALIDATED -> DELIVERY_PENDING -> DELIVERY_ATTEMPTED
                                              |          |
                                              |          +-> DELIVERY_UNKNOWN
                                              |                 |
                                              v                 v
                                      SESSION_RECEIVED <- RECONCILING
                                              |
                                         ACK_PENDING
                                          /       \\
                                  ACK_REJECTED   ACK_VERIFIED
                                                    |
                                                COMPLETED

Transient safe retry: RETRY_PENDING -> DELIVERY_PENDING
Invalid/ambiguous state: QUARANTINED
```

Evidence meanings:
- HTTP 2xx/Gateway accepted: request accepted only; not persistence or Session receipt.
- LobeHub Message persisted: durable message exists; not proof a Session received it.
- Agent Operation: runtime operation record exists; not canonical Wei ACK.
- Explicit authenticated Session Receipt: receiving Session acknowledged this delivery ID and task version; not proof of task completion.
- Verified canonical Wei ACK: expected Wei recipient acknowledged the exact task version.
- `COMPLETED`: all protocol evidence required by the agreed ACK contract exists.

Do not claim exactly-once delivery. Design for at-least-once attempts, stable idempotency, duplicate-safe receiving, and reconciliation.

## 9. Failure recovery

- Submit timeout: enter `DELIVERY_UNKNOWN`; query durable LobeHub/Adapter records before retry. Never blindly create another message.
- Duplicate event: deduplicate by `delivery_id`.
- Unknown Agent/workspace mismatch: quarantine; no name-based fallback.
- Task changed after validation: compare blob SHA and restart validation.
- Gateway accepted but no Session Receipt: remain unconfirmed; reconcile before retry.
- Missing/invalid ACK: remain `ACK_PENDING` or `ACK_REJECTED`, never complete.
- Redis expiry/outage: recover from durable PostgreSQL and Wei records.
- LobeHub outage: retain pending work durably in Adapter/control plane; bounded backoff.
- Partial records: resume only from verifiable evidence; never invent or silently promote state.

## 10. Security and tenancy

1. Least-privilege Adapter service identity and separate read/write scopes.
2. Messages are data, not shell commands; arbitrary command execution is out of scope.
3. Use supported workspace-aware LobeHub services/guards; no direct DB authorization bypass.
4. Validate service-token/JWT/JWKS and Gateway/WebSocket boundaries independently.
5. Replay protection via immutable source version, stable delivery ID, dedupe, bounded replay policy.
6. Store credentials only in approved secret storage; never in messages, task files, logs, or client bundles.
7. Durable audit includes source repo/branch/task/blob SHA, recipient mapping, delivery/attempt IDs, Message/Operation IDs, receipt, ACK, timestamps and failure reason.
8. Test PWA cache isolation across account/workspace switches.
9. Fail closed on malformed, stale, unauthorized, or ambiguous records.
10. Minimize carried data; prefer canonical references where possible.

## 11. Observability

Every delivery must be traceable by `delivery_id` and record source task/repository/branch/path/blob SHA; recipient Wei/LobeHub IDs; validation result/rule version; attempts and timestamps; Gateway correlation ID; Message and Operation IDs; Session Receipt provenance; canonical ACK ID and verification; final/quarantine state and reason. Avoid secrets and unnecessary message-body duplication.

Metrics must distinguish discovery, validation rejection, Gateway acceptance, durable persistence, Session Receipt, ACK verification, retry, and quarantine.

## 12. Phase B work packages — not yet authorized

| Package | Scope | Deliverable |
|---|---|---|
| B0 | Confirm source baseline, fork delta, applicable license | Approved source/license gate |
| B1 | Agent/Workspace/Topic mapping and guards | Tested identity resolver |
| B2 | GitHub discovery, canonical parsing, assignment/status/version checks | Fail-closed validator |
| B3 | Durable message creation and Gateway integration | Idempotent delivery path |
| B4 | Session Receipt and canonical ACK verification | Evidence-backed completion |
| B5 | Verify Windows Q transport, routing and wake semantics | Transport decision + controlled test |
| B6 | Retry, reconciliation, duplicate, stale-version, tenancy/cache/credential tests | Test and security report |
| B7 | Narrow non-production allowlisted pilot | Pilot evidence and go/no-go |

Each package needs separate explicit authorization and acceptance scope. No Agent is assigned by this plan.

## 13. Hard acceptance criteria

A future implementation must demonstrate:
- Non-RELEASED tasks are never delivered for execution.
- Assignment derives from `assigned_to`; `agent_name` cannot override.
- Wrong repository/branch/recipient/workspace/topic or stale version is rejected.
- Retries and duplicates do not create duplicate logical deliveries or executions.
- Gateway acceptance is never reported as Session Receipt.
- Durable message persistence is independently observable.
- Without a correctly correlated canonical Wei ACK, state is not `COMPLETED`.
- Redis expiry does not destroy durable audit or prevent reconciliation.
- Every state transition has durable evidence.
- PWA/account/workspace isolation and service credential boundaries pass tests.
- License and source-branch constraints are resolved before distribution/production.

## 14. Open decisions before Phase B

1. Confirm supported LobeHub application entry points for message creation, Agent Operation, and Gateway on the selected commit.
2. Confirm whether Agent Session can emit an authenticated durable receipt and how it is correlated.
3. Verify Windows Q's actual supported session transport/wake semantics; do not assume API or IPC exists.
4. Decide Adapter runtime location and durable outbox/idempotency store.
5. Confirm canonical Wei Agent branch/path configuration and ACK schema.
6. Resolve Community License vs package metadata discrepancy with qualified review.
7. Review fork-specific changes against canary individually; no wholesale merge.

## 15. Governance gate

This is a Phase A design baseline only. It changes no source code, schema, runtime configuration, deployment, or production behavior. Phase B requires explicit scope-specific authorization covering repositories, branches, work packages, test environment, and acceptance criteria. Wei Agent remains the sole authority for release authorization and canonical ACK evidence. No agent wake-up or task assignment is implied.

**Next gate:** review this design and explicitly authorize or decline individual Phase B packages.
