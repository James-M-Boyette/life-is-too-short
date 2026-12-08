# Recurring-task fixed projection evaluator — Phase 7D.1

December 8, 2026. Implemented on `codex/recurring-tasks-projection-evaluator`, based on `main` at `82e9aec` after Phase 7C.4A merged in PR #136. This slice implements deterministic pure fixed-slot evaluation only. It does not connect projections to TasksStore or Upcoming and does not activate recurrence.

## Evaluator contract

[`evaluateFixedOccurrenceProjections`](../../src/app/features/tasks/recurrence/recurrence-projection.util.ts) takes a validated `RecurrenceAwareWorkingSet` and an explicit RFC3339 reference instant. It uses the server-supplied inclusive horizon, which must be ordered and no longer than both the RPC's advertised bound and 90 days. It refuses unverified snapshots and inconsistent owner, series, rule, task, or materialized-slot relationships.

Only Active fixed series and fixed rule versions are evaluated. Completion-based series, Paused series, and Ended series produce no projections. The evaluator delegates calendar stepping and seeking to the existing [`enumerateFixedOccurrences`](../../src/app/features/tasks/recurrence/recurrence-date.util.ts) engine. It uses the rule's immutable version, frequency, interval, anchor, weekdays, inclusive end date, planned/due field, timezone, and Replace/Keep policy. It intersects the horizon with the rule-local reference date and then applies instant-level generation-window checks: `generation_from` is inclusive, `generation_until` is exclusive, and version-one slots exactly at their generation start follow PostgreSQL's conversion-bootstrap exception.

Version-one index zero represents the task that existed at conversion. Its slot identity must be present in a consistent snapshot whenever the seed is within the evaluated horizon; otherwise evaluation is unavailable. Rescheduled, pending, completed, Missed, and Skipped persisted slots suppress only the same canonical `(series_id, rule_id, index)` identity. Archived Missed/Skipped slot keys are used without requiring their task bodies. Different rule versions remain distinct even when nominal dates match. Replace projections whose frozen nominal expiry is at or before the reference instant are omitted; historical missed obligations are never reconstructed in the client.

The output reuses `ProjectedOccurrence` and `RecurrenceDateSlot`; it has no `Task.id` and cannot be used as a persisted task identity. Results are ordered by nominal date, date field, series ID, rule ID, and index. The evaluator never mutates its input snapshot.

## Timezone and generation-window behavior

Calendar slots remain civil dates in their rule timezone. For instant comparisons, the evaluator resolves local midnight with `Intl.DateTimeFormat` using the explicit IANA zone, never the browser-local zone or UTC midnight. It collects nearby offsets, finds exact local-midnight candidates, selects the later instant for an ambiguous midnight, and uses a forward-shifted same-date candidate for a nonexistent midnight. If the nominal civil date is entirely skipped and cannot round-trip, the whole evaluation is unavailable. Instant comparisons preserve PostgreSQL microseconds with `bigint` rather than truncating rule-window timestamps to JavaScript milliseconds.

This follows the checked-in SQL contract: `resolve_boundary` uses the pre-transition offset for a gap, the post-transition offset for a fold, and rejects an entire skipped date when the local-date round-trip fails. The projection and date specs cover ordinary offsets, New York's DST boundary, São Paulo's midnight gap, Havana's midnight fold, and Apia's skipped 2011-12-30. The disposable PostgreSQL 17.6 golden harness independently passed those date/boundary fixtures and 46 total cases.

**Timezone database limitation:** the browser/runtime ICU timezone database can differ from the PostgreSQL host's tzdata after political rule changes. The code matches the SQL disambiguation policy for the installed runtime, but cannot prove runtime and hosted tzdata are identical. The server remains authoritative for materialization. Before projection activation, either establish and maintain a supported runtime/server timezone-data compatibility matrix with boundary golden checks, or add a narrow owner-authorized read response that returns database-resolved candidate availability/expiry instants for the bounded projection horizon. Do not silently treat a client prediction as permission to persist a slot.

## Resource and failure behavior

The existing 90-day inclusive horizon bounds each date-engine seek. The date engine seeks directly to the requested range and is asked for at most 1,000 slots; at most 90 daily dates can occur in a valid horizon. The reviewable safeguard is 500 unsuppressed output projections per evaluation. If more than 500 would be returned, the evaluator returns `status: 'unavailable'`, `reason: 'projection-limit-exceeded'`, and an empty result. It never returns a truncated list marked complete. This 500 value is a defensive proposal from the architecture review, not a finalized product limit. No arbitrary rule-count limit was added; metadata size remains bounded by the existing coherent-read response contract.

Malformed horizons/rules, inconsistent metadata, unresolved boundaries, invalid reference instants, and unverified snapshots also return an explicit unavailable result with no projections. Empty valid windows return `status: 'complete'` with an empty list.

## Verification

- Targeted projection and calendar suites: **124 passed** (19 projection tests and 105 existing date tests).
- Full Angular suite: **770 passed, 2 skipped** across 39 passing and 2 skipped files. The skipped tests are the existing opt-in local Supabase integration tests.
- Disposable PostgreSQL golden comparison: **46 passed** on PostgreSQL 17.6; zero application migrations applied, zero application tables created, SQL session timezone `Pacific/Auckland`; the actual TypeScript date engine also produced identical results with Node host `TZ` set to UTC, America/New_York, and Asia/Tokyo.
- Formatting: repository-wide pinned Prettier check passed.
- Production build passed. Existing style-budget warnings remain AppSidebar 4.31 kB and TaskRow 7.25 kB against the 4 kB warning budget; no budgets were changed.
- Final documentation link checks and `git diff --check` are recorded after the status-document update.

The existing [date-engine report](recurring-tasks-date-engine.md), [Phase 7A read-contract report](recurring-tasks-read-contracts.md), [coherent-read report](recurring-tasks-coherent-read.md), and [Phase 7C.4A coordination report](tasks-store-recurrence-coordination.md) remain the design and persistence evidence. No hosted Supabase access, SQL changes, client RPC activation, UI changes, exact-slot materialization, job installation, or Broadcast changes were made.

## Recommended next integration slice

Connect this evaluator to a computed TasksStore projection view over the accepted coherent recurrence snapshot, with an explicit clock input and an unavailable state that preserves the last valid projection view. Keep persisted tasks and projections as a discriminated presentation union; do not insert projection IDs into task queues, task mutation state, or drag/drop identity. Add focused store tests for snapshot replacement, account/session clearing, and a changed horizon. Upcoming/UI wiring and exact-slot `ensure_recurring_occurrence` routing should remain separately reviewable, with the server receipt and slot key authoritative when a user materializes a projection.
