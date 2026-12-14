# Q-org Message Protocol Integration

## Domain boundary

- LobeHub Chat Messages remain owned by LobeHub conversations and sessions.
- Q-org Canonical Messages remain owned by the Git-backed canonical ledger in Q-org/wei-agent (current repository layout: root-level messages/).
- The @lobechat/qorg-message-protocol package parses and validates the canonical Markdown + YAML Front Matter contract.
- A parsed Message is untrusted data, not sender authentication, task authorization, delivery, receipt, ACK, or task completion.
- PostgreSQL may hold metadata projections and runtime delivery/receipt state; it must not become a second authoritative Markdown body store.

## Parser guarantees

The parser validates required metadata, protocol enums, unique YAML keys, and formal reference-forward invariants. Formal reference-forwards must preserve the original recipient list, include exact source commit/blob locators, set content_copied: false, and have an empty Markdown body.

The parser does not perform GitHub I/O, source SHA verification, sender authentication, delivery, retries, ACK publication, or Task authorization.

## Source resolver guarantees

The resolver accepts a canonical source locator and fetches the file at its immutable full commit SHA. It validates the canonical GitHub host, repository/ref/path relationship, safe path segments, returned file path, and expected blob SHA before decoding the base64 UTF-8 content.

A successful source resolution proves only that the requested immutable source file was retrieved and matched the supplied locator. It does not prove that the sender is authorized, that a recipient received or read the message, or that a task was accepted or completed.

## Runtime integration boundary

The parser and resolver are a protocol foundation only. Database projection, Inbox integration, reliable delivery, transactional queue claim/settlement, lease-token fencing, Gateway notification, receipts, and Task Lifecycle transitions are separate implementation stages and require their own reviewed changes and tests.

Message Lifecycle, Delivery Lifecycle, and Task Lifecycle remain separate. ACKNOWLEDGED does not imply ACCEPTED; ACCEPTED does not imply COMPLETED.
