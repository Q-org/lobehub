# Q-org Message Protocol Integration

## First integration boundary

LobeHub Chat Messages and Q-org canonical Messages are separate domain records.

- LobeHub Chat Messages remain owned by LobeHub conversations and sessions.
- Q-org canonical Messages remain owned by the Git-backed `.agent/messages/` ledger.
- The `@lobechat/qorg-message-protocol` package parses and validates the Q-org Markdown + YAML Front Matter contract.
- A parsed Message is data, not authorization. Task state and permissions must be checked separately by the control plane.
- A GitHub commit or successful parse does not mean an Agent Session received, read, or ACKed the Message.

## Initial parser guarantees

The adapter validates required metadata, the existing message type/status enums, unique YAML keys, and formal reference-forward requirements. Formal reference-forwards must preserve the original recipient list, include exact source commit/blob locators, set `content_copied: false`, and have an empty Markdown body.

The parser does not perform GitHub I/O, source SHA verification, sender authentication, delivery, retries, ACK publication, or Task authorization. Those responsibilities belong to separately reviewed services.

## Planned integration sequence

1. Protocol parser and fixture tests.
2. GitHub source resolver that reads a pinned commit/path and verifies the returned blob SHA.
3. Durable delivery/outbox records in PostgreSQL, separate from LobeHub chat messages.
4. Agent Gateway notification adapter carrying only Message identity and pinned source locator.
5. Agent-side fetch, parse, source verification, and attributable ACK publication.
6. Task authorization check before any execution action.

Do not merge these concerns into LobeHub's chat-message schema or stream-event model.
