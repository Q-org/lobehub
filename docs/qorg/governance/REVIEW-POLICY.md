# Q-org Independent Review Policy

- Version: 1.0
- Status: Proposed for review; effective only after approval and merge.
- Date: 2026-12-26

## Three mandatory review dimensions

### 1. System quality and architecture

Review business requirements, architecture, cross-module effects, lifecycle/state transitions, event semantics, reliability, idempotency, failure and recovery behavior, and acceptance completeness.

### 2. Database and data

Review SQL, schema, migrations, constraints, indexes, transaction boundaries, locking, concurrency, integrity, data compatibility, backup, rollback, and recovery. If no database/data effect exists, record N/A and why.

### 3. Engineering and code

Review source correctness, contracts, error handling, security, performance, dependencies, tests, CI, integration, compatibility, and reproducibility.

## Review rules

- Reviews are tied to an exact commit SHA or immutable artifact fingerprint.
- Findings include severity, evidence/location, impact, and required remediation.
- Distinguish PASS, FAIL, BLOCKED, NOT RUN, UNVERIFIED, and NOT APPLICABLE.
- A test plan is not a test result. Static inspection is not runtime validation. Simulated PostgreSQL is not real PostgreSQL.
- The reviewer must independently inspect evidence and disclose unavailable tools or inaccessible source.
- Material findings must be resolved or explicitly risk-accepted by the Director before the next gate.
- The implementation owner responds to findings but cannot change the reviewer’s verdict.
- Re-review is required when the reviewed commit or relevant artifact changes.

## Gate outcomes

- **PASS:** evidence supports the criterion.
- **FAIL:** evidence demonstrates a defect or unmet criterion.
- **BLOCKED:** review cannot proceed because a prerequisite is missing.
- **NOT RUN:** planned verification was not executed.
- **UNVERIFIED:** claim lacks sufficient evidence.
- **N/A:** criterion does not apply, with rationale.

A change is not accepted merely because all reports were submitted. The Director records the gate decision after domain reviews are complete.
