# Q-org Message Protocol Integration

## Domain boundary

- LobeHub Chat Messages remain owned by LobeHub conversations and sessions.
- Q-org Canonical Messages remain owned by the Git-backed canonical ledger in Q-org/wei-agent (current repository layout: root-level messages/).
- The @lobechat/qorg-message-protocol package parses and validates the canonical Markdown + YAML Front Matter contract.
- A parsed Message is untrusted data, not sender authentication, task authorization, delivery, receipt, ACK, or task completion.
- PostgreSQL may hold metadata projections and runtime delivery/receipt state; it must not become a second authoritative Markdown body store.

## Parser guarantees

The parser validates required metadata, protocol enums, unique YAML keys, and formal reference-forward invariants. Formal reference-forwards must preserve the original recipient list, include exact source commit/blob locators, and set content_copied: false. A forwarding body may contain concise routing or evidence metadata (for example, source path/commit/blob references); it must not copy or merely restate the source message body.

The parser does not perform GitHub I/O, source SHA verification, sender authentication, delivery, retries, ACK publication, or Task authorization.

## Source resolver guarantees

The resolver accepts a canonical source locator and fetches the file at its immutable full commit SHA. It validates the canonical GitHub host, repository/ref/path relationship, safe path segments, returned file path, and expected blob SHA before decoding the base64 UTF-8 content.

A successful source resolution proves only that the requested immutable source file was retrieved and matched the supplied locator. It does not prove that the sender is authorized, that a recipient received or read the message, or that a task was accepted or completed.

## Runtime integration boundary

The parser and resolver are a protocol foundation only. Database projection, Inbox integration, reliable delivery, transactional queue claim/settlement, lease-token fencing, Gateway notification, receipts, and Task Lifecycle transitions are separate implementation stages and require their own reviewed changes and tests.

Message Lifecycle, Delivery Lifecycle, and Task Lifecycle remain separate. ACKNOWLEDGED does not imply ACCEPTED; ACCEPTED does not imply COMPLETED.

## Content size and provider transport policy

Canonical Message content is limited to **1 MiB (1,048,576 UTF-8 bytes)**. The parser measures the original decoded string as UTF-8 before normalization, YAML parsing, or schema validation. The resolver checks provider-declared byte size and the base64-decoded byte count before UTF-8 decoding. The limit is byte-based, not JavaScript character-count based; multibyte UTF-8 content is counted by its encoded byte length. Content above the limit fails closed with a typed error.

GitHub's Contents API may omit inline base64 content for files above its inline-content threshold. That provider transport behavior is not the application size policy. When Contents returns file metadata without inline content, the resolver uses the Git Blob API for the already-verified blob SHA, then checks blob SHA and byte size before decoding. This does not relax the 1 MiB application limit. Files above 1 MiB are rejected before the blob fetch where the Contents metadata provides a size.

## Dependency and validation contract

The protocol package follows the workspace-supported Zod 4 and Vitest 5 versions. The dedicated workflow checks that the root and package resolve Zod and Vitest to the same physical workspace package instances, runs:

- `pnpm --filter @lobechat/qorg-message-protocol test`
- `pnpm exec tsc --noEmit -p packages/qorg-message-protocol/tsconfig.json`

The workflow output, exact commit SHA, and run conclusion are the evidence of execution; a workflow definition or a local test inventory is not.

## Lifecycle evidence semantics

- **STORED**: the canonical message artifact exists in the Git-backed ledger at an immutable revision.
- **DELIVERED**: a delivery transport has recorded its defined delivery outcome for a recipient; publication or provider acceptance alone must not be silently re-labelled as recipient receipt.
- **READ**: an attributable recipient action records that the recipient read the message.
- **ACK**: an explicit protocol acknowledgement by the authenticated recipient, correlated to the message/delivery identity.
- **ACCEPTED**: a separate authorized Task Lifecycle decision to accept the work.
- **COMPLETED**: a separate authorized Task Lifecycle decision backed by completion evidence.

Parser/schema validity and STORED prove none of DELIVERED, READ, ACK, ACCEPTED, COMPLETED, production readiness, PR approval, or merge. ACKNOWLEDGED is not ACCEPTED; ACCEPTED is not COMPLETED. These distinctions follow ADR-QORG-001 §§2.3–2.6.

## Current implementation status (2026-12-25)

The Canonical Message Protocol foundation is recorded as merged through PR #5 into the canary branch. This does not mean the complete Q-org Inbox and reliable-delivery lifecycle is finished.

The current database delivery work is tracked separately on `feat/qorg-message-ledger-db`, with remote HEAD `41fbe7e3fcc313a2f21e37d233e33c2c00b8c573` and migration chain `0239 → 0240 → 0241`. The 0240/0241 Snapshots are present on that branch. Their archive identity and validation limitations are recorded in [the Snapshot archive record](./qorg-message-ledger-snapshot-archive.md).

The F3 foreign-key naming discrepancy remains unresolved. Snapshot names use `…_id_fk`; the hand-written SQL's PostgreSQL default names use `…_fkey`. No claim of zero schema drift is permitted until this is independently resolved and verified.

The database branch is under a separate L6 read-only audit. L6 must not modify the audited code, SQL, migrations, Snapshots, production database, or configuration. Any remediation is a separate L4 execution step after explicit Director approval, followed by independent L6 review.

The broader coordination plan, including the current L4 workstreams (Inbox/Delivery planning, canary automation investigation, and PR #3 risk inventory), is recorded in [Q-org workstreams and audit coordination](./qorg-workstreams-and-audit-coordination.md). These are coordination scopes, not evidence that an external agent has received or completed a task.

No PR, merge, or deployment for the database Snapshot delivery branch is authorized by this status note.

