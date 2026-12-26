# Q-org Organization Charter

- Version: 1.0
- Status: Proposed for review; effective only after approval and merge.
- Date: 2026-12-26
- Authority: Q-org Director

## 1. Purpose

Q-org uses a role-based organization. Roles are stable responsibilities; Agent IDs, names, machines, sessions, and providers are replaceable runtime instances. No role is permanently tied to an Agent ID.

## 2. Organization

1. **Director** — strategy, architecture decisions, prioritization, task assignment, authorization, risk acceptance, and final release decision.
2. **System Quality & Architecture Auditor** — business correctness, architecture, cross-module behavior, lifecycle/state machines, reliability, and acceptance completeness.
3. **Database & Data Auditor** — SQL, PostgreSQL, schema, migrations, transactions, concurrency, integrity, backup, recovery, and data-change safety.
4. **Engineering & Code Auditor** — source-code correctness, implementation quality, security, performance, tests, CI, integration, and delivery evidence.
5. **Production Engineering Lead** — implementation of approved production-code changes, integration, defect remediation, and engineering delivery.

The three auditor roles are independent control functions. The Production Engineering Lead implements; it does not self-approve its work.

## 3. Role/instance separation

- A role may be vacant.
- An Agent instance may hold one or more roles only after explicit Director appointment and conflict review.
- Agent IDs are identifiers, not qualifications or authority.
- Replacement of an Agent does not change the role definition, approval gates, or historical decisions.
- A registry entry is a current assignment record, not proof that an Agent is online or technically capable at this moment.

## 4. Separation of duties

For material changes, the implementation owner must not be the sole reviewer or approver. The relevant auditor roles review independently. The Director decides whether evidence is sufficient and whether to authorize merge, release, or production action.

## 5. Scope and limits

This charter does not grant repository, host, credential, database, deployment, or production access. Tool availability and explicit task authorization remain required. Production database writes, deployments, merges, destructive operations, and security-sensitive changes require separate explicit authorization.

## 6. Operating principle

Evidence over status; independent verification over self-attestation; explicit authorization over implied permission; role continuity over Agent-ID continuity.
