# Wei Agent × LobeHub Architecture Review v1.1

**Document ID:** WEI-LOBEHUB-AUTOMATIC-MESSAGE-DELIVERY-ARCHITECTURE-REVIEW-v1.1  
**Status:** Phase A review proposal — design only, not implemented  
**Date:** 2026-12-12  
**Parent:** `.agent/design/WEI-LOBEHUB-AUTOMATIC-MESSAGE-DELIVERY-ARCHITECTURE-v1.0.md`  
**Baseline:** `Q-org/lobehub` branch `docs/wei-agent-architecture-v1`  
**Scope authorization:** Architecture review and documentation only. No source code, schema, runtime, tests, deployment, agent assignment, or wake-up is authorized.

## 1. Purpose and decision

This review closes four design gaps identified in v1.0:

1. Pin the exact GitHub authorization snapshot and define revocation/staleness behavior.
2. Specify an authenticated Agent Session receipt contract without assuming LobeHub already implements it.
3. Define an unambiguous deterministic idempotency key.
4. Select a durable Adapter outbox pattern that does not bypass LobeHub application services.

These are proposed protocol decisions for Phase B planning. They are **not claims about existing LobeHub runtime capabilities**. Any capability that cannot be confirmed from source and a controlled runtime test remains an explicit gate.

## 2. P0 — immutable authorization snapshot

### 2.1 Required authorization snapshot

Every discovered task must be represented by an immutable snapshot containing:

- `repository_full_name` (exactly `Q-org/wei-agent`, unless formally reconfigured);
- `branch_ref` (explicit allowlisted branch);
- `commit_sha` (full Git commit SHA from which the task was read);
- `task_path` (canonical allowlisted path);
- `task_blob_sha` (Git blob SHA of the exact task file);
- `task_id`;
- `assigned_to` parsed recipient set;
- `status` parsed as `RELEASED`;
- `validator_version` and `validated_at`.

The task content must be fetched by the pinned commit SHA, not by a floating branch name after discovery. The commit SHA and blob SHA are separate evidence: the former identifies the repository snapshot; the latter identifies the exact task file bytes.

### 2.2 Pre-delivery revalidation

Immediately before the first delivery attempt:

1. Re-read the configured branch head.
2. Fetch the task at that current head and recalculate its blob SHA.
3. Require the current task blob SHA to equal the validated `task_blob_sha`.
4. Re-parse and re-check `task_id`, `assigned_to`, `status=RELEASED`, canonical path, and recipient.
5. Record the current branch head SHA and the validated commit SHA in the delivery audit.

If the task blob changed, disappeared, moved, became malformed, or is no longer RELEASED/assigned to the recipient, do not deliver. Mark the candidate `STALE_AUTHORIZATION` or `QUARANTINED`; require fresh discovery and full validation. Do not silently substitute the new task version into an existing delivery.

Unrelated commits on the branch do not by themselves invalidate a delivery if the task blob remains byte-identical and all configured repository/path/branch rules still pass. The current branch head SHA must nevertheless be recorded.

### 2.3 Revocation race

A mutable branch cannot provide atomic authorization with a later external delivery. v1.1 therefore requires a final revalidation immediately before enqueue/submit and records the exact snapshot used. It does not claim to eliminate the tiny race between revalidation and remote acceptance.

If stronger revocation guarantees are required, Phase B must introduce an explicit immutable release record or signed authorization artifact with a defined expiry/revocation mechanism. That is an open security decision and must not be improvised inside the Adapter.

## 3. P0 — authenticated Agent Session Receipt contract

### 3.1 Evidence boundary

The following events are distinct and must never be conflated:

1. Gateway accepted an HTTP request.
2. LobeHub durably persisted a Message.
3. A specific Agent Session consumed/received the delivery.
4. The Wei Agent recipient emitted a canonical ACK.
5. The task work was completed and independently verified.

Only item 3 is a Session Receipt. It is not proof of task completion. Item 4 is the protocol acknowledgement; any completion claim beyond acknowledgement requires the task's own acceptance evidence.

### 3.2 Proposed receipt payload

The receiving Session (or a trusted LobeHub server component acting on a Session-authenticated event) must produce a receipt with at least:

- `receipt_schema_version`;
- `receipt_id` (unique);
- `delivery_id`;
- `source_repository`, `source_commit_sha`, `task_id`, `task_blob_sha`;
- `wei_agent_id`, `lobehub_agent_id`, `workspace_id`, `topic_id`;
- `lobehub_message_id`;
- `session_instance_id` (stable for the lifetime of the receiving session, not a display name);
- `received_at` (server timestamp);
- `issuer`, `audience`, `key_id`;
- `proof` (signature or authenticated server-side provenance reference).

The receipt must bind to the exact delivery and task version. A receipt for another delivery, task blob, recipient, workspace, topic, or message is rejected.

### 3.3 Trust and persistence requirements

- The Adapter must authenticate the receipt issuer using a supported service-to-service trust mechanism (for example, verified signed assertion/JWT with issuer, audience, expiry, key ID and rotation policy, or an equivalently strong server-authenticated channel).
- A client-supplied JSON field such as `received=true`, a browser notification, WebSocket connection, Gateway 2xx, or a generic Agent Operation row is not sufficient proof.
- Receipt creation must occur only after the receiving Session has actually consumed the message at the defined application boundary.
- The receipt must be durably stored before the Adapter advances to `SESSION_RECEIVED`.
- Duplicate receipts are idempotent by `receipt_id` and `delivery_id`; conflicting receipts are quarantined and investigated.
- The receipt issuer's identity, key lifecycle, session-to-agent binding, and durable storage behavior must be verified against the selected LobeHub commit.

### 3.4 Capability gate

The Phase B source review must identify the exact supported LobeHub application service/event that can establish Session consumption and issue this receipt. A controlled non-production test must prove the full correlation chain. If no such supported mechanism exists, B4 is blocked; do not relabel Gateway acceptance or Message persistence as a receipt.

## 4. P1 — canonical idempotency key

The v1.0 concatenation expression is underspecified. Replace it with canonical, length-prefixed UTF-8 encoding.

Define the ordered tuple:

1. protocol namespace: `wei-lobehub-delivery-v1`;
2. exact repository full name;
3. task ID;
4. task blob SHA;
5. canonical Wei recipient ID.

For each UTF-8 field, encode a 32-bit unsigned big-endian byte length followed by its bytes. Concatenate the encoded fields in the exact order above. Then compute:

```text
delivery_id = lowercase_hex(SHA-256(canonical_tuple_bytes))
```

Requirements:

- No locale-dependent normalization, case folding, trimming, or implicit separators are allowed during key construction.
- Values must already have passed canonical parsing/validation before encoding.
- The canonical recipient is the immutable Wei Agent ID, not a display name or LobeHub display label.
- Same repository + task ID + task blob SHA + recipient produces the same delivery ID on every retry.
- A changed task blob SHA or recipient produces a different delivery ID.
- Persist the original tuple beside the hash; the hash is an index/idempotency key, not a substitute for audit fields.
- Receiver-side deduplication must enforce a unique constraint on `delivery_id` for logical delivery acceptance. Multiple transport attempts may be recorded under the same delivery.

A cross-language test-vector set (including empty/Unicode/long values and boundary lengths) must be added before implementation is accepted.

## 5. P1 — Adapter durable outbox

### 5.1 Decision

Use an **Adapter-owned durable PostgreSQL outbox** as the authoritative delivery ledger. It may run in a separate database or isolated schema under a separately managed Adapter service identity. It must not write directly to LobeHub's internal tables or bypass LobeHub application authorization/services.

LobeHub's own Message and Agent Operation persistence remains authoritative for LobeHub-side records; Wei Agent GitHub records remain authoritative for task authorization and canonical ACK. The Adapter outbox is authoritative only for Adapter workflow state and delivery attempts.

### 5.2 Minimum logical records

- `delivery`: unique `delivery_id`, canonical source tuple, recipient mapping, validated snapshot, current state, timestamps, state version.
- `delivery_attempt`: attempt ID, delivery ID, request correlation ID, start/end timestamps, outcome, error class; append-only.
- `receipt`: receipt ID, delivery ID, authenticated issuer/provenance, payload digest, received timestamp; append-only.
- `ack_check`: canonical ACK reference, exact task/delivery correlation, verification result and timestamp; append-only.
- `state_transition`: prior state, next state, reason, actor/component, evidence references, timestamp; append-only.

Secrets and full credentials must never be stored in these records. Message bodies should be minimized; retain canonical references/digests where possible.

### 5.3 Transaction and recovery rules

- Create the delivery row and initial outbox event in one database transaction.
- Claim work using a concurrency-safe lease/locking pattern; lease expiry returns abandoned work to reconciliation, not blind resubmission.
- Before any retry after an uncertain outcome, query Adapter, LobeHub durable Message/Operation records and any receipt evidence using the same `delivery_id`.
- Record every network attempt; do not overwrite prior attempt outcomes.
- Use bounded retries with backoff and a quarantine/dead-letter state for permanent or ambiguous failures.
- Enforce unique constraints for `delivery_id`, `receipt_id`, and the appropriate per-delivery canonical ACK identity.
- Backups, retention, access control, migration, and restore tests are required before production use.

If PostgreSQL is not operationally available to the Adapter, an alternative durable store requires a separate architecture decision and equivalent transaction, uniqueness, recovery, audit, and restore guarantees. Redis alone is not an acceptable outbox.

## 6. Revised state/evidence rules

The following states are recommended additions/refinements to v1.0:

- `DISCOVERED`: candidate located; no authorization implied.
- `VALIDATED`: exact immutable snapshot passed validation.
- `STALE_AUTHORIZATION`: pre-delivery revalidation failed; no delivery permitted.
- `DELIVERY_PENDING`: durable outbox entry exists.
- `DELIVERY_ATTEMPTED`: a transport attempt was recorded.
- `DELIVERY_UNKNOWN`: remote outcome is uncertain; reconcile before retry.
- `MESSAGE_PERSISTED`: durable LobeHub Message evidence exists.
- `SESSION_RECEIVED`: authenticated, durable Session Receipt verified.
- `ACK_PENDING`: waiting for canonical Wei ACK.
- `ACK_VERIFIED`: canonical ACK verified against exact delivery/task version/recipient.
- `COMPLETED`: protocol acceptance conditions are satisfied; task execution success is not implied unless task-specific evidence also passes.
- `RETRY_PENDING`, `ACK_REJECTED`, `QUARANTINED`: retryable, rejected, or fail-closed paths.

State transitions must be monotonic in evidence strength. A later weaker signal cannot downgrade or overwrite stronger evidence. Corrections are appended as new events with provenance.

## 7. Required acceptance tests before Phase B exit

1. Task changes from RELEASED to non-RELEASED between discovery and delivery: zero delivery attempts.
2. Task blob changes while branch receives unrelated commits: unchanged blob may proceed after revalidation; changed blob must stop and rediscover.
3. Wrong repository, branch, path, recipient, workspace, topic, or stale blob: fail closed.
4. Gateway returns 2xx but no Session consumes the message: no Session Receipt and no `SESSION_RECEIVED`.
5. Message persists but Session never consumes it: `MESSAGE_PERSISTED` only.
6. Forged, expired, wrong-audience, wrong-key, wrong-session, wrong-recipient, or mismatched-blob receipt: reject/quarantine.
7. Duplicate transport submissions with the same delivery ID: one logical delivery and no duplicate execution.
8. Concurrent workers attempt the same delivery: unique constraint/lease prevents duplicate logical acceptance.
9. Process crashes after outbox commit, after remote submit, and after receipt persistence: restart reconciles without blind duplicate submission.
10. Redis expires or is unavailable: durable outbox and PostgreSQL evidence permit recovery.
11. Cross-language idempotency vectors produce identical delivery IDs.
12. Outbox backup/restore preserves delivery history and uniqueness constraints.

## 8. Phase B gates and work-package changes

- **B0 — source/license gate:** confirm exact canary commit, review fork delta, resolve license discrepancy. No code change.
- **B1 — identity gate:** identify supported application services and prove Agent/Workspace/Topic guards. No direct DB bypass.
- **B2 — authorization gate:** implement pinned snapshot parsing and pre-delivery revalidation only after separate authorization.
- **B3 — delivery/outbox gate:** implement Adapter-owned durable outbox and supported LobeHub message submission only after B0/B1 approval.
- **B4 — receipt/ACK gate:** blocked until authenticated Session Receipt capability is identified and proven.
- **B5 — Windows Q transport gate:** separately verify actual supported transport/wake semantics; no assumptions.
- **B6 — reliability/security gate:** execute the tests in Section 7 in a non-production environment.
- **B7 — pilot gate:** separate explicit authorization, narrow allowlist, rollback plan, and evidence review.

No package is authorized by this review document. Each package still requires explicit scope-specific approval.

## 9. Remaining open decisions

1. Which LobeHub server-side event/service can prove that the intended Agent Session consumed a Message?
2. Can that event be authenticated and durably persisted with the required delivery/task correlation?
3. Where will the Adapter-owned PostgreSQL outbox be hosted and operated?
4. What is the canonical Wei ACK schema and how is ACK authenticity established?
5. Does the project require stronger-than-pre-delivery revocation semantics, such as signed immutable release records?
6. Who is qualified to resolve the Community License/package metadata discrepancy?

## 10. Governance

This v1.1 review is a design refinement only. It does not modify LobeHub application source, database schema, runtime configuration, Windows Q, Wei Agent control-plane policy, or production behavior. It does not start Phase B, create implementation tasks, assign agents, wake agents, or authorize tests/deployment.

**Recommended next gate:** review and approve the protocol decisions in Sections 2–5, then authorize B0 as a separate read-only source/license verification package.