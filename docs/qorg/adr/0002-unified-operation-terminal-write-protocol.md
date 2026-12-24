# ADR 0002: Unified Agent Operation Terminal Write Protocol

- Status: Accepted for implementation
- Date: 2026-12-24
- Scope: Agent runtime state persistence, operation completion, and terminal stream publication

## Context

The runtime currently has two partially independent completion paths:

1. `AgentOperationModel.recordCompletion()` serializes competing durable completion writes with a database row lock and refuses a conflicting terminal status.
2. Redis and InMemory state managers accept unconditional state/step writes. `AgentRuntimeCoordinator` publishes `agent_runtime_end` immediately after those writes.

Consequently, a late step can overwrite the runtime snapshot after another path has durably settled the operation. A terminal event can also be published before the durable operation row has selected its winning outcome. A Redis-only sentinel check is insufficient: checking a sentinel and then writing the snapshot is itself a check/write race, and Redis cannot atomically commit with PostgreSQL.

## Decision

Adopt a single terminal-write protocol with PostgreSQL as the durable authority and a per-operation serialization boundary for runtime projection.

### 1. Classify transitions

- **Progress writes** (`idle/running` checkpoints and step results) are accepted only while the operation remains eligible to run and no terminal fence has been installed.
- **Parked writes** (`waiting_for_human`, `waiting_for_async_tool`, and `waiting_for_client`) are resumable lifecycle transitions, not irreversible terminal outcomes. They must retain the existing resume semantics and must not install the irreversible terminal fence.
- **Irreversible terminal outcomes** (`done`, `error`, `interrupted`, and the watchdog's `abandoned`) must pass through the durable terminal-claim path.

### 2. Select one durable winner

The operation row is the source of truth. The terminal claim must be a compare-and-set over the currently in-flight status set, returning the winning status and transition metadata from the write itself. A conflicting callback must read and adopt the already-persisted winner; it must not rewrite it or run outcome-specific side effects as though it won.

The existing `recordCompletion()` row lock/CAS is the starting point. The implementation must consolidate all terminal entry points, including stop, timeout, normal finish, error, and abandonment, around the same winner contract rather than introducing a second competing terminal authority.

### 3. Serialize runtime projection against step writes

A per-operation write gate must serialize:
- every runtime snapshot / metadata / step-history write;
- installation of the terminal fence and projection of the winning terminal snapshot.

The gate must be atomic in Redis (Lua) and equivalent in InMemory. It must not be implemented as a separate `isTerminal()` read followed by an unconditional write.

The terminal claimant holds this gate while it establishes the durable winner and installs the corresponding runtime fence. A progress writer that enters after the fence is installed is rejected without changing the state blob, metadata, or step history. A writer already inside the gate completes before the terminal claimant can install the fence.

Because PostgreSQL and Redis do not share a transaction, the implementation must explicitly handle a process crash between durable claim and Redis projection. The durable row remains authoritative; retries/recovery must be able to re-project the winner idempotently. No caller may infer that Redis is authoritative merely because a write was attempted.

### 4. Publish only after persistence is accepted

`AgentRuntimeCoordinator` must not publish `agent_runtime_end` merely because a local state-manager write succeeded.

Terminal publication happens only after:
1. the durable winner is known;
2. the winning runtime snapshot and metadata have been projected (or the durable winner is used to repair them);
3. the coordinator has the winner's state and status.

A losing callback emits no terminal event. Duplicate delivery of the same winner is idempotent and must not produce conflicting terminal payloads. `visible_output_end` must follow the same ordering rule when it is part of terminal reconciliation.

### 5. One adapter contract

Redis and InMemory implementations must expose the same result semantics for state writes, at minimum distinguishing:
- accepted progress write;
- rejected because a terminal fence already exists;
- durable terminal winner projected (including idempotent replay).

The coordinator must branch on this result and never treat a rejected write as success. Exceptions remain reserved for actual persistence failures.

### 6. Stop and timeout behavior

An interrupt request is not itself proof that interruption won. It must participate in the same durable winner selection. If a normal completion already won, the stop path acknowledges the existing outcome without overwriting it. If interruption wins, late step results are rejected by the gate. Timeout handlers must bridge the durable/runtime winner, not a stale pre-interrupt snapshot.

## Required invariants

1. At most one irreversible terminal status wins for an operation.
2. No progress write can overwrite the winning terminal runtime snapshot after the terminal fence is installed.
3. Redis and InMemory have equivalent observable write semantics.
4. No losing terminal callback publishes `agent_runtime_end` or outcome-specific hooks.
5. A crash after durable claim but before runtime projection is recoverable by idempotently projecting the durable winner.
6. Parked operations remain resumable and are not accidentally fenced as irreversible terminals.
7. Message delivery, stream publication, and task completion remain distinct concepts.

## Implementation sequence

1. Add a typed terminal-claim result to `AgentOperationModel` and unify existing completion/stop/timeout/abandonment CAS entry points.
2. Add the per-operation write gate and terminal fence to Redis and InMemory state managers; make state-write methods return explicit outcomes.
3. Reorder completion lifecycle and coordinator integration so durable claim precedes terminal projection and terminal publication.
4. Reconcile runtime state from the durable winner on conflicting callbacks and on recovery after a crash window.
5. Add race tests for done-vs-interrupted, error-vs-timeout, late step-vs-terminal fence, crash/retry projection, and Redis/InMemory parity.

## Non-goals

- Do not replace LobeHub's runtime, stream, or message architecture.
- Do not conflate message ACK, operation acceptance, and task completion.
- Do not treat a Redis sentinel by itself as a durable terminal claim.
- Do not change the meaning of parked statuses.
