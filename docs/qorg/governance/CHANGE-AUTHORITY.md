# Q-org Change Authority and Safety Boundaries

- Version: 1.0
- Status: Proposed for review; effective only after approval and merge.
- Date: 2026-12-26

## Authorization levels

### Level 0 — Read-only

Inspect code, configuration, logs, schemas, reports, and repository history. No modifications or external side effects.

### Level 1 — Design and test planning

Prepare designs, SQL drafts, migration plans, test plans, risk registers, and review reports. No production code changes, test execution against shared systems, database writes, deployment, or merge.

### Level 2 — Scoped implementation

Modify only the named files/modules on the named branch, with an explicit task ID and acceptance criteria. Run only the authorized tests. Submit a PR; do not merge unless separately authorized.

### Level 3 — Controlled operational action

Database migration execution, production data writes, deployment, destructive operations, credential/permission changes, and release actions require a separate explicit Director authorization naming target environment, exact operation, backup/rollback, verification, and stop conditions.

## Non-inherited permissions

- A role appointment is not a blanket permission.
- Approval for one task does not authorize adjacent work.
- A prior task's permission does not carry into a new task.
- A reviewer may not implement a finding unless separately assigned and conflict controls are recorded.
- A PR being open or CI passing does not authorize merge.

## Minimum authorization record

Every Level 2 or Level 3 task must identify: task ID, role owner, assigned Agent instance (if known), repository/branch/commit, scope, exclusions, permitted commands/actions, tests, evidence required, rollback/stop conditions, and expiry or completion condition.

## Database safety

Before any production DB execution, verify the exact instance and environment, schema/table/path assumptions, backup or recoverability, lock/impact plan, transaction behavior, rollback, monitoring, and explicit execution authorization. If any prerequisite is unknown, do not execute.
