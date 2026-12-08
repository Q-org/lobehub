# Q-org Message Protocol Integration

## First integration boundary

LobeHub Chat Messages and Q-org canonical Messages are separate domain records.

- LobeHub Chat Messages remain owned by LobeHub conversations and sessions.
- Q-org canonical Messages remain owned by the Git-backed `.agent/messages/` ledger.
- The `@lobechat/qorg-message-protocol` package parses and validates the Q-org Markdown + YAML Front Matter contract.
- A parsed Message is data, not authorization. Task state and permissions must be checked separately by the control plane.
- A GitHub commit or successful parse does not mean an Agent Session received, read, or ACKed the Message.

## Parser guarantees

The parser validates required metadata, the existing message type/status enums, unique YAML keys, and formal reference-forward requirements. Formal reference-forwards must preserve the original recipient list, include exact source commit/blob locators, set `content_copied: false`, and have an empty Markdown body.

The parser does not perform GitHub I/O, source SHA verification, sender authentication, delivery, retries, ACK publication, or Task authorization.

## GitHub source resolver

`resolveQOrgSource` reads a file using the immutable `commit_sha`, not the moving branch ref. Before making a request it checks that the canonical GitHub URL agrees with the repository, ref, and path in the locator. It then verifies the returned file path and blob SHA before decoding UTF-8 content.

The resolver accepts an injected fetch implementation so the caller can supply GitHub authentication without storing credentials in this package. It does not authenticate the message author, decide whether the source sender is trusted, publish notifications, or grant Task authority. GitHub Contents API responses that do not include base64 file content (including oversized-file responses) fail closed.

## PostgreSQL projection and delivery queue

The database schema adds three Q-org-specific tables without reusing LobeHub's chat, inbox, notification, or task tables:

- `qorg_messages`: one metadata/locator projection per canonical Message. It stores repository/path/ref/commit/blob identity and protocol metadata, **not Markdown body content**.
- `qorg_message_deliveries`: one idempotent delivery row per Message and Q-org recipient. It carries queue timing, attempts, lease fields, delivery state, and independent receipt timestamps.
- `qorg_message_receipts`: append-only RECEIVED, READ, and ACKNOWLEDGED evidence, with an idempotency key.

The recipient is a Q-org protocol identity (for example `L4-Executor`), not necessarily a LobeHub `agents.id`. A delivery row or SENT state is not proof of receipt. Only recipient-attributed receipt evidence advances RECEIVED/READ/ACKNOWLEDGED. A Task ID is a reference only; this schema does not authorize execution.

The schema is not a deployed database migration. Generate and review the Drizzle migration against the target database before any staging deployment. Queue claim/settlement repository methods must use transactional row locking/lease-token fencing before workers are enabled.

## Planned integration sequence

1. Protocol parser and fixture tests.
2. GitHub source resolver with immutable commit lookup and blob verification.
3. PostgreSQL metadata projection, per-recipient durable outbox, and append-only receipts.
4. Transactional queue claim/settlement repository with lease-token fencing.
5. Agent Gateway notification adapter carrying only Message identity and pinned source locator.
6. Agent-side fetch, parse, source verification, and attributable ACK publication.
7. Task authorization check before any execution action.

Do not merge these concerns into LobeHub's chat-message schema or stream-event model.
