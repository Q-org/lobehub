# ADR: LobeHub Q Message, Inbox, Delivery, Receipt, and Task Boundaries

- Status: Proposed
- Date: 2026-12-24
- Scope: `Q-org/lobehub` on `feat/qorg-message-ledger-db`
- Decision owners: LobeHub Q maintainers

## Context

The repository already has several similarly named but semantically different records and lifecycles:

- LobeHub conversation messages in `messages` and session/topic structures.
- Git-backed Q-org canonical messages, parsed by `@lobechat/qorg-message-protocol`.
- LobeHub Agent Inbox items and hosted External Agent inbox runs.
- Existing `agent_deliveries` work-delivery outcomes.
- New Q-org transport delivery and receipt projections in `qorg_messages`, `qorg_message_deliveries`, and `qorg_message_receipts`.
- LobeHub Tasks and TaskTopic/operation execution records.

Treating these as interchangeable would produce false delivery/completion claims, duplicate content stores, and unsafe identity mappings.

## Decision (proposed)

### 1. Canonical message vs conversation message

- A LobeHub conversation message remains a chat/session record.
- A Q-org Canonical Message remains an immutable Git-backed Markdown + YAML source.
- PostgreSQL `qorg_messages` is a locator/metadata projection. It MUST NOT become a second authoritative canonical body store.
- Any UI rendering a canonical message should resolve and verify its source through the protocol package; it must not silently substitute an unrelated chat message.

### 2. Inbox item vs transport receipt

- An Agent Inbox item represents work or external attention that an Agent should inspect. Its content remains owned by its source record.
- An Inbox read/unread state, wake claim, or hosted-agent `pending/taken` state is not proof that a Q-org message was received, read, or acknowledged.
- Q-org receipt events are explicit protocol evidence attached to a particular transport delivery.
- A future canonical-message-to-inbox adapter may create/link an inbox item, but it must preserve source identity and must not synthesize receipt events from inbox state.

### 3. Work delivery vs transport delivery

- Existing `agent_deliveries` remains the existing Agent work-delivery outcome/requester-verdict domain unless a later audit proves otherwise.
- `qorg_message_deliveries` represents per-recipient transport state for a canonical message.
- Do not merge these tables or infer one lifecycle from the other.
- A future bridge may correlate them with explicit IDs and provenance, but must preserve both state machines.

### 4. Lifecycle semantics

Keep the state machines independent:

- Message lifecycle: canonical source validity and message-level status.
- Delivery lifecycle: per-recipient queue, send, receive, read, acknowledgement, retry, or failure.
- Task lifecycle: accepted work execution, progress, and terminal outcome.

In particular:
- `ACKNOWLEDGED` is evidence that a recipient acknowledged a delivery; it is not task acceptance.
- Task acceptance must be an explicit task-domain event/state transition.
- `COMPLETED` requires task execution/verification evidence; it must not be inferred from delivery acknowledgement or a successful message post.
- Delivery receipt evidence should be append-only/idempotent and attributable to an authenticated actor.

### 5. Task ID mapping

- The protocol `task_id` currently appears as a text field on `qorg_messages`; it is not a foreign key to LobeHub `tasks.id`.
- Do not assume the protocol identifier, LobeHub task primary key (`task_...`), or workspace-facing task identifier (for example `T-1`) are interchangeable.
- Until a dedicated mapping contract exists, preserve the protocol value as an external identifier and resolve it only within an explicit owner/workspace scope.
- A future mapping should be unique within a declared namespace/scope, record the source system and external identifier, and reject ambiguous or cross-tenant matches. Never resolve a task by a bare human-readable identifier across workspaces.

## Existing implementation evidence

- `packages/database/src/schemas/message.ts` and session/topic schemas: LobeHub conversation domain.
- `packages/qorg-message-protocol/src/index.ts` and `source-resolver.ts`: canonical protocol parsing and source resolution.
- `packages/database/src/schemas/qorgMessage.ts`: canonical message locator, recipient delivery, and receipt projections.
- `packages/database/src/schemas/agentInboxMessage.ts`: inbox item points to a source record and explicitly stays separate from conversation messages.
- `apps/server/src/services/agentInbox/index.ts`: hosted External Agent inbox reads operation-backed runs, marks pending runs taken, refreshes operation activity on typing, and settles replies through the run-scoped `agent:notify` identity.
- `packages/database/src/schemas/agentDelivery.ts`: existing work-delivery domain.
- `packages/database/src/schemas/task.ts`: LobeHub task identity, owner/assignee, workspace, status, and lifecycle.
- `apps/server/src/services/taskRunner/index.ts`: Task run orchestration; manual/scheduled/heartbeat paths converge on TaskRunner.
- `apps/server/src/services/task/statusTransitions.ts`: task lifecycle transitions, operation-aware deferred completion/cancellation, and dependent-task effects.

## Consequences

- Q-org transport state stays independently auditable.
- Inbox and chat UI can be reused without corrupting protocol semantics.
- Task links remain unresolved until a safe mapping is explicitly designed.
- UI must label transport acknowledgement, task acceptance, and task completion distinctly.
- APIs and workers must authenticate the actor and authorize the specific recipient/task scope before mutating state.

## Required follow-up before implementation

1. Specify the canonical protocol's exact `task_id` namespace and issuer.
2. Decide whether task mapping is a dedicated mapping table or a scoped external-reference column on tasks; document uniqueness and lifecycle behavior.
3. Define authenticated sender/recipient principal mapping to existing Agent/user/workspace identities.
4. Define receipt event authorization, idempotency, and evidence requirements.
5. Define the adapter contract between canonical messages and Agent Inbox sources.
6. Add integration tests proving ACK does not accept/complete a task and inbox reads do not create transport receipts.

This ADR is proposed, not yet an approved implementation contract.
