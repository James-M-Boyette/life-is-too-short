# Recurring tasks — Phase 7A read contracts

December 7, 2026. Source implementation on `codex/recurring-tasks-read-contracts`, based on updated `main` after PR #125. This adds recurrence read models and opt-in query primitives only. It does not change the production task refresh path, activate RPCs, or assume the hosted database has the recurrence schema.

## Implemented contracts

- `recurrence-read.model.ts` defines persisted occurrence metadata and `RecurringTask`, series, immutable rule-version records, outcome/state types, canonical materialized slot identity, a virtual `ProjectedOccurrence` distinct from `Task`, bounded archive pages, and an explicit recurrence-aware working-set result. Existing `Task` and date evaluator contracts remain the source for legacy task fields and planned/due semantics.
- `recurrence-read.queries.ts` provides owner-filtered, ID-keyset-paginated reads for a complete ordinary task set. Complete reads continue until an empty page, including when the API response cap returns fewer rows than requested. Ordinary task bodies exclude Missed/Skipped.
- Projection metadata has explicit relevance boundaries. The caller supplies an inclusive date horizon; no unapproved 90-day product limit is hard-coded. The read includes each working-set task's series and rule, each relevant series' current rule, and fixed-rule versions whose generation windows overlap the horizon. It obtains Missed/Skipped slot keys only for original scheduled dates inside that horizon. Working-set tasks supply all other slot keys, including completed and rescheduled occurrences. No lifetime archive-key scan runs when the caller omits a projection horizon.
- Archive bodies are retrieved separately by keyset page. A nonempty response reports `hasMore: true` and a cursor at its last ID even when it is shorter than the requested page; only an empty follow-up page establishes `hasMore: false`.
- Models include `recurrence_advanced_at`, which preserves whether a completion-based occurrence had already advanced before restoration. Runtime checks cover owner/page order, partial recurrence metadata, task-to-series/rule links, current-rule and mode matching, advancing-head consistency, slot links, and duplicate slot keys. They mark inconsistent snapshots instead of silently dropping missing references.
- Read calls accept an `AbortSignal` for every REST request. The eventual TasksStore caller must retain its existing 30-second snapshot deadline around the complete multi-request operation; no separate timeout or mutation cancellation is introduced here.
- `TasksStore.refreshSnapshot` and all application loading callers remain unchanged. These primitives are not called until the later integration phase.

## Snapshot and revision assessment

`generation_revision` is useful for serialized series lifecycle changes, and `recurrence_revision` protects a materialized occurrence row. Neither alone versions all working-set changes: task creation/materialization and archive outcome changes can occur without a revision sequence spanning the independently queried task, series, and rule tables. Equal values observed in multiple REST reads therefore do not establish one coherent PostgreSQL snapshot.

### Phase 7B read-capability options

| Option | Benefits | Costs |
| --- | --- | --- |
| One owner-authorized read operation under one PostgreSQL snapshot | One authorization boundary and one coherent task/series/rule/slot cut; horizon metadata stays bounded and no new client pagination protocol is needed. | The complete working task set can still be large. A single response needs size/statement budgets and must fail visibly instead of truncating. |
| Versioned paginated reads with a snapshot token | Keeps each response small and fits the current task keyset model. | Requires complete transactional change coverage for every relevant task, archive, materialization, series, and rule mutation, plus token retention/expiry, retry rules, deletion handling, and a larger migration surface. |

**Recommendation:** start with one owner-authorized read-only database operation returning the complete eligible task set plus relevant recurrence metadata and horizon-bounded archived slot keys from one statement snapshot. It is the smallest protocol that meets the current complete-set contract. Measure the response against representative large accounts and preserve the 30-second abortable refresh deadline. If full task response size or execution time cannot be kept within accepted limits, return for review before implementing a complete versioned pagination protocol; do not add a client-side cap or silently omit tasks. The current role grants are owner-scoped SELECT on series/rules and RLS-protected task reads; this recommendation does not itself grant or implement a new RPC.

Until that capability is approved and verified, the REST query result is a typed prototype and must not be published as a coherent live recurrence snapshot. Revision equality alone remains insufficient because not every relevant task/materialization change is represented by one shared revision.

The ordinary task read can remain backward compatible because the live store does not call these recurrence-schema queries. If the recurrence schema is absent, these new opt-in reads return the Supabase schema error without changing the existing production loading behavior.

## Verification

- Focused query specs: 10 passed, including short server-capped pages, empty-page termination, horizon-bounded archive slots, generation-window relevance, AbortSignal propagation, malformed/incomplete rows, relationship mismatches, and restored completion-based advancement metadata.
- Full Angular suite: 549 passed; 2 existing opt-in local Supabase integration specs skipped.
- `ng build --configuration production`: passed. Existing style budget warnings remain for `app-sidebar.component.scss` (4.31 kB vs 4 kB warning budget) and `task-row.component.scss` (7.25 kB vs 4 kB); this change does not modify either style.
- Prettier check over `src/**/*.{ts,html,scss,css}` and `git diff --check`: passed.

No database behavior was changed, so no disposable SQL test was required. Hosted schema compatibility was not tested; the new reads remain opt-in and the current production task-loading lifecycle is unchanged.

## Phase 7B.1 follow-up

The unmerged [coherent working-set read](recurring-tasks-coherent-read.md) now supplies the previously outstanding single-snapshot database capability. This report's independent REST query orchestration cannot establish that property and becomes redundant only after Phase 7B.2 integrates the RPC. Preserve the Phase 7A models and reusable validation/transformations where compatible; defer deleting the orchestration until replacement integration and tests pass. No live TasksStore path has changed.
