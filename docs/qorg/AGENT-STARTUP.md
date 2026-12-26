# Q-org Agent Startup and Synchronization Contract

- Version: 1.0
- Status: Proposed operating contract; effective after approval and merge.
- Date: 2026-12-26

## At every task start

1. Read `docs/qorg/governance/ORGANIZATION-CHARTER.md`.
2. Read `ROLE-DEFINITIONS.md`, `ROLE-PERMISSIONS.md`, `REVIEW-POLICY.md`, and `CHANGE-AUTHORITY.md`.
3. Read `docs/qorg/control-plane/ROLE-REGISTRY.md`, `AGENT-REGISTRY.md`, `TASK-BOARD.md`, `DECISION-LOG.md`, and `PROJECT-STATE.md`.
4. Confirm the latest commit SHA and report the version read.
5. Confirm the assigned stable Role ID, task ID, authorization level, scope, exclusions, and acceptance criteria.
6. If a conflict, missing permission, stale instruction, or unavailable dependency exists, stop and report BLOCKED. Do not infer permission.

## During work

- Re-check the control-plane files before starting a new task and before any material action.
- For long-running work, poll the repository at a configured interval only if a scheduler or local automation has been explicitly installed. No polling interval is assumed by this document.
- Treat a newer Director decision as authoritative only when it is present in the approved decision log or in an explicit task authorization.
- Never execute production DB writes, deployment, merge, destructive action, or scope expansion based only on a role assignment.

## Completion report

Return:
- `ROLE_ID`
- `AGENT_INSTANCE`
- `TASK_ID`
- `STATUS` (PASS/FAIL/BLOCKED/NOT RUN/UNVERIFIED)
- `BASE_SHA` and `HEAD_SHA` (when applicable)
- `EVIDENCE` (paths, hashes, test/CI run IDs)
- `FINDINGS`
- `BLOCKERS`
- `NEXT_TASK_PROPOSAL`
- `AUTHORIZATION_REQUIRED`

## Notification limitation

Repository files provide shared, versioned instructions. They do not guarantee push notification, automatic task dispatch, or background execution. Those capabilities require separately deployed and tested polling, webhook, or scheduler infrastructure.
