# Q-org Director Decision Log

- Version: 1.0
- Status: Initial governance decisions; proposed for review and approval.
- Date: 2026-12-26

## QORG-DEC-ORG-001 — Adopt role-based organization

**Decision:** Q-org positions are stable roles, not Agent IDs. Current Agent IDs are provisional incumbents and may be replaced.

**Roles:** Director; System Quality & Architecture Auditor; Database & Data Auditor; Engineering & Code Auditor; Production Engineering Lead.

**Review model:** Material changes receive three independent review dimensions: system/architecture, database/data, and engineering/code. N/A requires a reason.

**Implementation model:** Production Engineering Lead implements approved changes but cannot self-approve. Director retains final authorization and acceptance.

**Authority boundary:** This decision does not grant blanket code, merge, deployment, or production database permissions.

## QORG-DEC-ORG-002 — Require explicit appointment and succession

An Agent instance holds a role only by recorded appointment. If no qualified/available instance exists, the role is VACANT. No automatic reassignment by ID.

## QORG-DEC-ORG-003 — Establish shared control-plane records

Governance, role registry, agent registry, task board, project state, and decision log are versioned in the repository. These files are the shared source of truth after approval and merge. They do not by themselves create push notifications or background execution.

## Pending validation

- Confirm all current Agent instances can read the repository and monitor updates.
- Establish heartbeat/polling or webhook automation in a separate approved implementation.
- Confirm the proposed governance branch and PR through independent review before merging.
