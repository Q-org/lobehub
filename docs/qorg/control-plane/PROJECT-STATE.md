# Q-org Project State

- Version: 1.0
- Status: Snapshot based on reports available on 2026-12-26; not live telemetry.
- Authoritative code baseline: `Q-org/lobehub@canary` — `75207344dfb00702f22e88e7c042f829de65ef23`

## Workstreams

### Completion Reliability / P1-2

- N1/N6 design v1.1 delivered as a local, non-canonical artifact.
- Latest Director decisions: same-batch duplicate hook IDs reject; same-store cross-batch duplicates reject; same-operation cross-store duplicates reject; no silent overwrite, auto-renaming, or generated IDs.
- N1/N6 v2 payload assembly audit is read-only and in progress.
- L4 independent review follows v2 delivery.
- P1-2 R3 implementation remains NOT AUTHORIZED.
- Consumer-side duplicate delivery (CB-01) remains separate from provider publish deduplication.

### 0242 FK constraint names / PR #17

- PR #17 is reported Open and Draft, with latest reported head `ebaa592bbb379151655cc8972f16d00c4a4c0310`.
- Independent post-fix audit is assigned.
- Reported PGlite 46 PASS / 0 FAIL is awaiting independent verification against the exact head.
- Reported whole-repository type-check failures require baseline comparison.
- Real PostgreSQL upgrade, rollback, and lock-contention validation remain unverified.
- Formal migration and production database have not been changed according to the latest supplied reports.

## State semantics

Use PASS, FAIL, BLOCKED, NOT RUN, UNVERIFIED, and NOT APPLICABLE precisely. A report or design document is not proof of implementation. Refresh this snapshot when verified evidence changes the state.
