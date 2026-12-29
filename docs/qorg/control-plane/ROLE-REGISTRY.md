# Q-org Role Registry

- Version: 1.0
- Status: Initial mapping; proposed for review.
- Last updated: 2026-12-26

This registry records **roles first**. Agent identifiers are replaceable incumbents, not the role itself. Assignment status reflects the latest project reports available when this file was prepared; it is not a live heartbeat or capability attestation.

| Role ID | Stable role | Current reported incumbent | Assignment status | Notes |
|---|---|---|---|---|
| ROLE-DIR | Director | Director function | ACTIVE | Final decision and authorization authority |
| ROLE-QA | System Quality & Architecture Auditor | L4 | PROVISIONAL | Current reported assignment; confirm capability and availability |
| ROLE-DB | Database & Data Auditor | L6 | PROVISIONAL | Current reported assignment; confirm capability and availability |
| ROLE-ENG-AUDIT | Engineering & Code Auditor | L7 | PROVISIONAL | Current reported assignment; confirm capability and availability |
| ROLE-PROD-ENG | Production Engineering Lead | L8 | PROVISIONAL | Current reported assignment; current N1/N6 work remains read-only; no blanket implementation authority |

## Registry rules

- Use stable ROLE-ID in tasks, reports, approvals, and decision records.
- Record Agent instance separately in AGENT-REGISTRY.
- Before assigning a task, verify current availability, repository access, capability, conflicts, and authorization.
- If no qualified instance is available, set the role to VACANT; do not silently substitute.
- Update this file only through reviewed control-plane changes.
