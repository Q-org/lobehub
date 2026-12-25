# Q-org Workstreams and Audit Coordination

> Status snapshot: 2026-12-25. This document records the Director's current coordination decisions. It is not evidence that work has been dispatched to an external agent or completed.

## Baseline and scope

- Repository: `Q-org/lobehub`
- Coordination branch base: `canary` at `75207344dfb00702f22e88e7c042f829de65ef23`.
- Canonical Message Protocol foundation: PR #5 is recorded as merged into canary.
- Database Snapshot delivery branch: `feat/qorg-message-ledger-db`, audited at HEAD `41fbe7e3fcc313a2f21e37d233e33c2c00b8c573`.
- The database delivery branch is a separate workstream; this document does not authorize changes to it.

## Role separation

### L6 — independent read-only auditor

L6 reviews evidence and reports findings. L6 must not modify the audited source, SQL, migrations, snapshots, production database, or configuration; must not commit, push, merge, or deploy. Read-only inspection and non-mutating checks are allowed. Any isolated verification must remain isolated from the audited repository and production systems.

Required report structure:

1. Evidence and exact commit/ref reviewed.
2. Finding, severity, impact, and reproducible conditions.
3. What was verified versus inferred or not verified.
4. Minimal remediation recommendation.
5. Explicit unresolved questions and evidence still required.

L6 must not repair findings and then audit its own repair. Remediation is a separate execution step followed by independent review.

### L4 — implementation and delivery executor

L4 may perform separately authorized implementation work. The current non-database workstream is limited to investigation, planning, and independently safe protocol/application work. Changes to database schema, SQL, migration history, or snapshots require a separate explicit Director approval after the L6 evidence review.

## Current workstreams

### L6-A — database migration and Snapshot audit

Audit baseline: `feat/qorg-message-ledger-db` at `41fbe7e3fcc313a2f21e37d233e33c2c00b8c573`.

Required checks:

- Verify migration/Journal/Snapshot continuity for 0239 → 0240 → 0241.
- Re-check the exact predecessor schema and migration assumptions.
- Review Ledger, Outbox, and Lease concurrency, idempotency, fencing, expiry recovery, and failure semantics.
- Review long-running Agent operations, retry/resume behavior, and terminal-state consistency.
- Review tenant isolation and authorization boundaries.
- Review test harness coverage and the smallest meaningful regression set.
- Assess performance, observability, backup, and disaster-recovery risks without changing production state.

Known qualifications to preserve:

- 0240 and 0241 Snapshots are present on the remote delivery branch.
- F3 foreign-key naming remains an open discrepancy: Snapshot names use the `…_id_fk` form while the hand-written SQL's PostgreSQL default naming is `…_fkey`. Do not report schema drift as cleared.
- The two final Snapshot commits were made with `--no-verify`; file identity does not prove that commit-time hooks ran. Prettier and Drizzle generation checks still require execution in an environment with dependencies installed.
- A `No schema changes, nothing to migrate` result against these Snapshots establishes only source-schema/migration-metadata consistency for that baseline. It does not verify a live database, runtime behavior, or production.
- The L6 report must distinguish source inspection, test-source inspection, tests actually executed, isolated database verification, and production verification.

### L4-B — Q-org P0 Inbox and Delivery planning

Continue from the Canonical Message Protocol foundation without treating the generic LobeHub Agent Inbox as a completed Q-org Inbox.

Deliverables:

- Map canonical Message → recipient identity → delivery record → recipient-attributed receipt.
- Define the evidence and authorization requirements for RECEIVED, READ, and ACKNOWLEDGED.
- Preserve the distinction between ACKNOWLEDGED, ACCEPTED, and COMPLETED.
- Specify idempotency, retry, lease/fencing, and failure behavior.
- Produce an implementation breakdown and regression-test plan.
- Keep database schema/migration/Snapshot work out of scope until separately approved after L6 review.

### L4-C — canary automation failure investigation

Investigate, but do not infer, the root causes of the previously observed workflow failures:

- Upstream Sync run `51679639908`, job `Sync latest commits from upstream repo`, failed step `Sync upstream changes`.
- Daily i18n Update run `51718724959`, job `update-i18n`, failed step `Run actions/create-github-app-token@v2`.

Required output: exact failing log evidence, root-cause classification (permissions/credentials, upstream conflict, configuration, or code only when supported), and a minimal remediation proposal. Do not change secrets, re-run workflows, or trigger workflows without separate approval.

### L4-D — PR #3 integration risk inventory

Review the canary → wei-lobehub integration proposal for base/head drift, conflicts, CI evidence, and security findings. Previously observed CodeQL comments included regex complexity, URL sanitization, shell command construction, and stack-trace information exposure. Re-check whether each finding still applies to the current PR head before treating it as open. This workstream does not authorize merging PR #3.

## Change-control gates

The following actions require explicit, separate Director authorization:

- Editing database schema, SQL, migration history, or Snapshots.
- Rebuilding or regenerating Snapshots.
- Creating or updating a PR for the database delivery branch.
- Pushing changes to that branch, merging, deploying, changing production data/configuration, or re-running CI workflows.

A task assignment or a push does not imply authorization for any subsequent gate. L6 findings are advisory evidence until the Director approves a remediation scope.

## Status discipline

Use only these distinctions in progress reports:

- **Planned** — scoped but not yet started.
- **In progress** — execution evidence exists.
- **Implemented** — change exists at a named commit.
- **Verified** — the named check was actually executed and its result is recorded.
- **Blocked / unresolved** — required evidence or a decision is missing.

Do not describe a task as dispatched to L4/L6 unless an actual handoff channel confirms delivery. This document records coordination instructions, not proof of agent receipt or execution.
