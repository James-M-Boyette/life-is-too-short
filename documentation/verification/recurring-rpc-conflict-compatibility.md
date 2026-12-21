# Recurring RPC conflict compatibility

## Scope and finding

The existing recurrence RPCs used SQLSTATE `40001` for expected application stale-revision conflicts. PostgREST 14.5 can interpret an application-raised serialization SQLSTATE as transient and retry the RPC instead of promptly returning the conflict. The Task Priorities Phase 2 fix established `PT409` as the application conflict code.

The additive migration `20261221000000_fix_recurring_rpc_conflict_sqlstates.sql` changes exactly one application-level stale check in each of nine installed function definitions: task conversion, occurrence outcome, occurrence rescheduling, series state, fixed and completion rule revision, fixed and completion Resume, and exact occurrence materialization. It fails if the target signature or expected single raise is missing or ambiguous. It verifies function owner, ACL, security mode, volatility and configuration after replacing the definitions. Previously applied migrations remain untouched. Genuine PostgreSQL serialization failures continue to use `40001`.

The Angular recurrence query adapters now classify `PT409` as a definitive conflict, preserving existing definitive handling for engine `40001`; neither is classified as an uncertain request that should be replayed. The recurrence SQL acceptance fixtures expect `PT409` for deliberate stale revisions while allowing `40001` where concurrent engine serialization remains possible.

## Migration and backup boundary

The exact recurrence manifest is now eight predecessors plus fifteen recurrence migrations (23 files). Broadcast remains excluded. Backup schema modes retain their meaning and preserve earlier boundaries: `pre-recurrence` remains 8 migrations; `recurrence-installed` becomes 23; `priority-installed` becomes 24; and `priority-customized` becomes 25. The new migration changes only function definitions and adds no table or durable data. The auth recovery harness applies it after the applicable recurrence and priority migrations, preserving the older schema-mode coverage.

## PostgREST acceptance

The isolated acceptance harness now checks that all nine current RPC definitions contain the `PT409` application check and no longer contain the application-raised `40001`. It submits a deliberate stale Pause request through PostgREST and requires HTTP 409 with error code `PT409` in under five seconds. The probe is designed to run against a disposable local stack only.

**Isolated local PostgREST acceptance: Passed.** The disposable `recurrence-installed` source/replacement mode applied the 23-file recurrence chain, verified all nine target definitions, and sent a deliberately stale Pause request through PostgREST. It returned HTTP 409 / `PT409` in 0.167 seconds. The same run completed the pinned CLI transactional export/restore checks, and the migration’s owner/ACL/security/volatility/config assertions passed. The migration was applied as the existing `supabase_admin` superuser in the isolated harness because the local `postgres` role cannot replace routines owned by dedicated recurrence roles. The migration explicitly requires a superuser migration identity and fails before replacement otherwise; verify the hosted migration route and principal as an owner-run preflight before any production application. No hosted project was accessed.

## Phase 2 release evidence

The owner reports the successful Phase 2 production release at the preceding 24-migration boundary and validated backups: an application-data export of **152,863 bytes**, and a combined Auth/application export containing **14 tables** and **157,745 bytes**. These are owner-supplied release facts, not independently verified in this assignment. The new migration was not applied by this work.

## Verification

Source changes include recurrence query classification/specs, isolated acceptance migration ordering and stale-request probe, migration hash/allowlist updates, and backup harness mode counts. The focused harness generated sanitized evidence at [recurrence-installed](recurring-rpc-conflict-compatibility-local.json) and [priority-customized](recurring-rpc-conflict-compatibility-priority-customized-local.json). Both transactional restore runs passed; the stale RPC returned HTTP 409/`PT409` in 0.167s and 0.188s respectively. The full Angular suite passed 928 tests with 3 existing local-integration skips. Formatting passed. The production build passed with the existing style-budget warnings in four unrelated components; no budgets were changed. Windows PowerShell backup validation passed all 70 checks. Python syntax checks passed. The migration manifest is 23 recurrence files, with backup mode totals 23/24/25 and Broadcast still excluded.
