# Q-org Task Board

- Version: 1.0
- Status: Initial snapshot; reconcile against live Agent reports before dispatch.
- Last updated: 2026-12-26

| Task | Role owner | Current reported instance | Status | Next gate / constraint |
|---|---|---|---|---|
| L8-N1N6-HOOKID-UNIQUENESS-002 | ROLE-PROD-ENG (read-only assignment for this task) | L8 | IN PROGRESS / READ-ONLY | Complete payload assembly audit and N1/N6 design v2; no code edits, tests, DB, commit, or push |
| QORG-L7-0242-R1.1-POSTFIX-INDEPENDENT-AUDIT-001 | ROLE-ENG-AUDIT | L7 | IN PROGRESS / READ-ONLY | Verify PR #17 head, patch, PGlite evidence, type-check baseline, and CI; keep PR Draft |
| N1/N6 independent acceptance preparation | ROLE-QA | L4 | PREPARATION | Independently review three registration paths and 24-case matrix after v2 delivery |
| 0242 PostgreSQL/Migration risk audit | ROLE-DB | L6 | PREPARATION / READ-ONLY | Review migration/PG risks and prepare real-PG verification plan; no DB execution |

## Dispatch rules

- Tasks are assigned to a stable Role ID first, then to a currently qualified Agent instance.
- The task record must state exact scope, exclusions, evidence, and authorization level.
- On completion, the owner submits evidence, blockers, and a next-task proposal.
- The board is a snapshot, not an automatic dispatch system. Agent polling, notifications, and heartbeat require separate automation.
- Do not infer completion from elapsed time or an Agent's availability.
