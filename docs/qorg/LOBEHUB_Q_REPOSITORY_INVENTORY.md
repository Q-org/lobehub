# LobeHub Q — Repository Reuse Inventory

> Audit scope: source tree and selected source files on `feat/qorg-message-ledger-db`, based on repository HEAD `ec81df42201821e2f865a8bf32a0ca9337538d30` plus the LobeHub Q blueprint commit.  
> This is a source-level inventory, not a claim that every feature is production-ready or that runtime integration has been verified.

## 1. Executive finding

The repository already contains substantial Agent, multi-Agent group, task, memory, inbox, delivery, permission, and UI foundations. LobeHub Q should integrate and extend these foundations rather than create parallel subsystems.

The highest-priority architectural task is to map lifecycle and ownership boundaries between existing LobeHub records and Q-org canonical messages, deliveries, receipts, and tasks.

## 2. Verified existing foundations

| Capability | Verified implementation | Reuse conclusion |
|---|---|---|
| Agent identity/configuration | `packages/database/src/schemas/agent.ts` | Reuse the existing `agents` model as the starting point. It already contains owner/workspace scope, visibility, profile, capabilities/configuration fields, and lifecycle-related fields. Do not create a duplicate Agent identity table without a demonstrated gap. |
| Agent groups / multi-Agent chat | `packages/database/src/schemas/chatGroup.ts`; `packages/database/src/repositories/agentGroup/` | Reuse existing group and membership model. Inspect its supervisor, roster, ownership, transfer, and deletion semantics before extending. |
| Group orchestration | `packages/builtin-agents/src/agents/group-supervisor/`; `packages/builtin-agents/src/agents/group-agent-builder/` | Existing supervisor and group builder are direct foundations for multi-Agent collaboration. Extend their responsibilities only after reviewing current tool/runtime behavior. |
| Agent Inbox | `packages/database/src/schemas/agentInboxMessage.ts`; `packages/builtin-agents/src/agents/inbox/` | Reuse Inbox as an attention/work intake surface. Its schema explicitly separates inbox items from conversation messages and keeps content in the source record. Do not conflate inbox receipt with message delivery or task acceptance. |
| Agent delivery/track record | `packages/database/src/schemas/agentDelivery.ts` | Existing `agent_deliveries` captures work-delivery outcomes and requester verdict context. Compare semantics carefully with Q-org transport Delivery before adding another concept or reusing the table. |
| Tasks | `packages/database/src/schemas/task.ts`; `apps/cli/src/commands/task/`; task repositories | Reuse the existing Task entity and lifecycle where possible. It already models user/Agent creators and assignees, parent tasks, status, and task-related data. |
| Memory | `packages/database/src/repositories/userMemory/`; `apps/cli/src/commands/memory.ts`; built-in memory tools/skills | Reuse the existing memory domain and category model. Determine whether Agent/project/org scoped memory is already represented before adding tables. |
| Permissions | `packages/database/src/schemas/rbac.ts`; `packages/database/src/schemas/resourcePermission.ts` | Reuse existing RBAC/resource-permission infrastructure. Agent-specific scopes should extend the existing authorization model, not bypass it. |
| Conversation messages | `packages/database/src/schemas/message.ts`; session/topic schemas | Keep LobeHub conversation messages distinct from Q-org canonical protocol messages. Use explicit references/bridges where required. |
| Q-org protocol parser | `packages/qorg-message-protocol/src/index.ts` | Reuse the existing Zod/YAML protocol package. Do not reimplement its validation rules in database repositories or UI code. |
| Q-org source resolver | `packages/qorg-message-protocol/src/source-resolver.ts` | Reuse immutable Git source resolution and SHA verification. The resolver is not authentication, delivery, receipt, or task authorization. |
| Q-org integration boundary | `docs/development/qorg-message-protocol-integration.md` | Treat this as a key architecture contract. It distinguishes Git-backed canonical messages from PostgreSQL metadata/runtime projections and separates Message, Delivery, and Task lifecycles. |
| Q-org metadata projection | `packages/database/src/schemas/qorgMessage.ts`; `packages/database/src/repositories/qorgMessage/` | Current feature branch adds PostgreSQL metadata locator, recipient delivery, and receipt records. Keep canonical Markdown bodies in the Git-backed source; PostgreSQL is a projection/runtime state store, not a second authoritative body store. |
| UI/design system | `AGENTS.md`; `DESIGN.md`; `DESIGN.dark.md` | The repo explicitly specifies `@lobehub/ui` / `lobe-ui`, semantic theme tokens, and shared light/dark design rules. LobeHub Native UI First is the correct default. No MUI migration is warranted. |

## 3. Important domain boundaries already documented

The existing document `docs/development/qorg-message-protocol-integration.md` establishes these boundaries:

1. LobeHub Chat Messages belong to LobeHub conversations and sessions.
2. Q-org Canonical Messages belong to the Git-backed canonical ledger in `Q-org/wei-agent` (root-level `messages/` in the documented layout).
3. `@lobechat/qorg-message-protocol` parses and validates the canonical Markdown + YAML Front Matter contract.
4. PostgreSQL may store metadata projections and runtime delivery/receipt state; it must not become a second authoritative Markdown body store.
5. Parser validity or source resolution does not prove sender authorization, delivery, receipt, ACK, task acceptance, or task completion.
6. Message Lifecycle, Delivery Lifecycle, and Task Lifecycle remain separate. ACKNOWLEDGED does not imply ACCEPTED; ACCEPTED does not imply COMPLETED.

These rules should be preserved in future API, repository, runtime, and UI work.

## 4. UI foundation: confirmed, not hypothetical

The repository's `AGENTS.md` states that UI implementation uses `@lobehub/ui`, including components and `createStaticStyles` / `cssVar` for styles.

`DESIGN.md` describes the LobeHub design system as built on `lobe-ui` (`@lobehub/ui`) and specifies semantic theme tokens, runtime theming, typography, spacing, radius, and shared light/dark behavior. `DESIGN.dark.md` defines dark-theme token values.

Therefore:

- Continue using the current LobeHub UI components and semantic tokens.
- Reuse current navigation, layout, forms, tables, drawers, modals, and responsive patterns where present.
- New Q-org screens should look and behave as native LobeHub features.
- Do not introduce MUI as a default foundation or migrate the app to Material UI.
- Any new UI dependency requires a concrete gap analysis and explicit approval.

## 5. What should not be built again without a gap analysis

Do not independently create a second:

- Agent identity registry.
- Multi-Agent group/team model.
- Conversation/message store.
- Task and subtask system.
- User memory subsystem.
- RBAC or resource-permission framework.
- Agent inbox or generic work-delivery history.
- UI component library or theme system.
- Q-org protocol parser or Git source resolver.

A new Q-org concept may still be necessary where semantics differ. In particular, a transport-level per-recipient message delivery is not automatically the same thing as an Agent work-delivery outcome in `agent_deliveries`, and an Inbox item is not automatically a protocol receipt. These distinctions must be resolved explicitly in an ADR before merging concepts or tables.

## 6. Recommended integration map

| Q-org target capability | Start from existing foundation | Remaining work to investigate |
|---|---|---|
| Agent Identity | `agents`, workspace/user ownership, visibility | Stable external Agent identity, lifecycle, capability registration, credentials, cross-workspace policy |
| Agent Teams | `chat_groups`, `chat_groups_agents`, Group Supervisor and Group Agent Builder | Membership/role semantics, durable delegation, independent task ownership, cross-group routing |
| Reliable Message Transport | Q-org protocol package, `qorg_messages`, `qorg_message_deliveries`, `qorg_message_receipts` | Authentication, authorization, queue claim/settlement, lease fencing, retry worker, receipt publication, runtime integration |
| Agent Inbox | `agent_inbox_messages` and Inbox built-in Agent | Canonical-message source adapter, unread/read semantics, wake behavior, trust boundary |
| Tasks | `tasks`, task repositories, CLI/task tools | Link protocol `task_id` safely to canonical LobeHub task IDs; distinguish ACK from accept/complete |
| Memory | User memory repositories, memory tools and skills | Scope model (user/Agent/project/workspace/org), provenance, retention, conflict resolution |
| Governance | RBAC and resource permissions | Fine-grained Agent/tool/resource/action grants, approval workflow, revocation semantics |
| UI | Existing LobeHub routes/features and `@lobehub/ui` | Add views only after mapping current navigation and existing feature screens |

## 7. Phase 0 gaps still requiring deeper audit

This source-level pass does not yet prove the following:

- Full runtime call graph for group orchestration, Agent Inbox wake-up, and task execution.
- Exact API/TRPC routers and authorization checks used by each UI action.
- Whether current Agent IDs are suitable as protocol principals across external systems.
- Whether Q-org transport delivery needs a durable queue/worker and how it should reuse existing queue/claim infrastructure.
- Existing UI routes/pages for all relevant Agent, group, task, inbox, and memory workflows.
- Existing test coverage and CI evidence for each subsystem.
- Migration compatibility and snapshot generation for the current Q-org database branch.

These should be investigated before adding new domain tables or navigation.

## 8. Immediate next actions

1. Finish validation of `feat/qorg-message-ledger-db`: generate the real Drizzle snapshot with root `drizzle.config.ts`, run focused and database tests, type-check, and review the diff.
2. Trace the existing Agent Group → Supervisor → Group Management tool → task/message runtime path.
3. Trace Agent Inbox source → inbox record → wake/run behavior.
4. Trace Task assignment/lifecycle and determine the correct linkage to Q-org `task_id`.
5. Inspect existing UI routes/features and document exact reusable screens/components.
6. Produce an ADR for Q-org canonical Message vs LobeHub Chat Message vs Agent Inbox item vs transport Delivery vs Agent work Delivery vs Task.
7. Only then schedule additional schema, service, API, and UI changes.

## 9. Audit evidence and limits

The following source files were read on the target branch for this inventory:

- `AGENTS.md`
- `DESIGN.md`
- `DESIGN.dark.md`
- `drizzle.config.ts`
- `packages/database/src/schemas/agent.ts`
- `packages/database/src/schemas/chatGroup.ts`
- `packages/database/src/schemas/session.ts`
- `packages/database/src/schemas/agentInboxMessage.ts`
- `packages/database/src/schemas/agentDelivery.ts`
- `packages/database/src/schemas/task.ts`
- `packages/database/src/schemas/rbac.ts`
- `packages/database/src/schemas/message.ts`
- `packages/database/src/schemas/qorgMessage.ts`
- `packages/database/src/repositories/agentGroup/index.ts`
- `packages/database/src/repositories/userMemory/index.ts`
- `packages/database/src/repositories/taskRunClaim/index.ts`
- `packages/builtin-agents/src/agents/group-supervisor/index.ts`
- `packages/builtin-agents/src/agents/group-agent-builder/index.ts`
- `packages/qorg-message-protocol/src/index.ts`
- `packages/qorg-message-protocol/src/source-resolver.ts`
- `docs/development/qorg-message-protocol-integration.md`
- `apps/cli/src/commands/task/index.ts`
- `apps/cli/src/commands/memory.ts`

No local build, test, type-check, migration generation, or runtime acceptance test was executed as part of this source inventory.
