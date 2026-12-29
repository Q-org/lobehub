# Q-org Agent Instance Registry

- Version: 1.0
- Status: Initial reported snapshot; not live telemetry.
- Last updated: 2026-12-26

| Agent instance | Reported role assignment | Reported state | Verification caveat |
|---|---|---|---|
| L4 | ROLE-QA | Assigned / availability to reconfirm | Historical task reports are not a live heartbeat |
| L6 | ROLE-DB | Assigned / availability to reconfirm | Historical task reports are not a live heartbeat |
| L7 | ROLE-ENG-AUDIT | Assigned / availability to reconfirm | Historical task reports are not a live heartbeat |
| L8 | ROLE-PROD-ENG | Assigned / currently working on N1/N6 read-only task | Role assignment does not authorize production implementation |

## Registration contract

Each instance should report: instance ID, supported capabilities, accessible repositories/environments, current task, availability, last heartbeat timestamp, blockers, and conflicts of interest.

Do not store secrets, credentials, personal data, or sensitive tokens in this registry.

A missing/stale heartbeat means **UNKNOWN**, not OFFLINE. A self-reported online state is not proof of tool access. The Director or control-plane automation must verify access before assigning work that depends on it.
