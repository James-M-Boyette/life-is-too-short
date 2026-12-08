# Recurring tasks — Phase 7A read contracts

December 7, 2026. Source implementation on `codex/recurring-tasks-read-contracts`, based on updated `main` after PR #125. This adds recurrence read models and opt-in query primitives only. It does not change the production task refresh path, activate RPCs, or assume the hosted database has the recurrence schema.

## Implemented contracts

- `recurrence-read.model.ts` defines persisted occurrence metadata and `RecurringTask`, series, immutable rule-version records, outcome/state types, canonical materialized slot identity, a virtual `ProjectedOccurrence` distinct from `Task`, bounded archive pages, and an explicit recurrence-aware working-set result. Existing `Task` and date evaluator contracts remain the source for legacy task fields and planned/due semantics.
- `recurrence-read.queries.ts` provides owner-filtered, ID-keyset-paginated reads for a complete ordinary task set, owned series and rules, and lightweight materialized slot keys. Ordinary task bodies exclude Missed/Skipped; slot-key reads deliberately include them and rescheduled occurrences. Archive history has its own bounded page API with a cursor and `hasMore` signal.
- The complete-set reader rejects malformed pages, invalid owners, bad ordering, and invalid recurrence metadata. It reports missing current rules, mode mismatches, duplicate/missing slot references, and always marks multi-request snapshot consistency as unverified.
- `TasksStore.refreshSnapshot` and all application loading callers remain unchanged. These primitives are not called until the later integration phase.

## Snapshot and revision assessment

`generation_revision` is useful for serialized series lifecycle changes, and `recurrence_revision` protects a materialized occurrence row. Neither alone versions all working-set changes: task creation/materialization and archive outcome changes can occur without a revision sequence spanning the independently queried task, series, and rule tables. Equal values observed in multiple REST reads therefore do not establish one coherent PostgreSQL snapshot.

Phase 7B needs a reviewed owner-authorized database read capability that returns the task pages, relevant series/rules, and materialized slot keys from one database snapshot, or an equivalent server-side snapshot token protocol with complete change coverage. The current role grants are table SELECT for owned series/rules and RLS-protected task reads; no new public read RPC, migration, grant, or privileged client path is introduced here. Until that capability is approved and verified, the current query result is suitable as a typed contract/prototype but must not be published as a coherent live recurrence snapshot.

The ordinary task read can remain backward compatible because the live store does not call these recurrence-schema queries. If the recurrence schema is absent, these new opt-in reads return the Supabase schema error without changing the existing production loading behavior.

## Verification

- Focused query specs: 6 passed. They cover keyset pagination, owner filters, legacy one-off tasks, archive eligibility and bounds, stable slot keys including rescheduling, malformed responses, and missing recurrence metadata.
- Full Angular suite: 545 passed; 2 existing opt-in local Supabase integration specs skipped.
- `ng build --configuration production`: passed. Existing style budget warnings remain for `app-sidebar.component.scss` (4.31 kB vs 4 kB warning budget) and `task-row.component.scss` (7.25 kB vs 4 kB); this change does not modify either style.
- Prettier check over `src/**/*.{ts,html,scss,css}` and `git diff --check`: passed.

No database behavior was changed, so no disposable SQL test was required. Hosted schema compatibility was not tested; the new reads remain opt-in and the current production task-loading lifecycle is unchanged.
