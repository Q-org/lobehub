# Q-org Role Permission Matrix

- Version: 1.0
- Status: Proposed for review; effective only after approval and merge.
- Date: 2026-12-26

Legend: **Own** = accountable for the work; **Review** = independent review; **Approve** = decision authority; **Execute** = may perform only with scoped authorization; **N/A** = document why not applicable.

| Activity | Director | System Quality & Architecture Auditor | Database & Data Auditor | Engineering & Code Auditor | Production Engineering Lead |
|---|---|---|---|---|---|
| Product/architecture direction | Approve | Review | Review DB impact | Review engineering impact | Consult/implement |
| Requirements and acceptance criteria | Approve | Own/review | Review data criteria | Review testability | Propose |
| SQL and migration design | Authorize | Review system impact | Own/review | Review code integration | Implement code-side integration |
| Source-code changes | Authorize | Review | Review DB effects | Review | Own/execute |
| Test strategy | Approve gates | Review system coverage | Own DB validation strategy | Own engineering test review | Write/run scoped tests |
| CI and code quality | Decide gate | Review system implications | Review migration implications | Own/review | Produce evidence/fix |
| Backup/restore and DB recovery | Authorize | Review service behavior | Own/review | Review automation | Implement approved code support |
| Production DB execution | Explicitly authorize | Review impact | Validate prerequisites/observe | Review tooling/evidence | No implied permission |
| Merge/release | Approve | Recommend | Recommend | Recommend | Prepare only |
| Final acceptance | Own | Sign off domain | Sign off domain | Sign off domain | Submit evidence |

## Mandatory constraints

1. The implementer cannot be the sole reviewer or final approver of its own material change.
2. All three audit dimensions are considered for material code changes. A reviewer may mark a dimension N/A only with a reason and evidence.
3. Database-affecting changes require Database & Data Auditor review. SQL execution additionally requires explicit Director authorization and verified target, backup, and rollback plan.
4. Director approval is not a substitute for missing test evidence or independent review.
5. No role has permissions merely because an Agent ID appears in a historical report.
