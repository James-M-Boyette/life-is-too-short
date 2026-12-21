# Task Priorities — Phase 2 customization verification

**Status:** Implementation is ready for independent review on `codex/task-priority-customization`. The additive migration has not been applied to hosted Supabase.

**Review correction:** Future-user catalog provisioning now avoids `ON CONFLICT` against the deferrable catalog constraint, and the customization RPC schema-qualifies its deferred constraints. `read_task_priority_settings` publishes the catalog, preference and revision from one database snapshot. The editor submits the revision it captured when opened; stale drafts receive reload guidance and cannot silently use a newer revision. Failed automatic-assignment saves restore the last confirmed checkbox state. The synthetic database harness now checks future-account provisioning, successful name/order swaps, one-call coherent reads, and stale-revision rejection. Concurrent saves send exactly the seven editable fields and assert one success, one SQLSTATE `40001` conflict, a single revision increment, and a persisted catalog matching the winner. Database execution remains blocked by Docker access.

HTTP transport diagnostics from `http()` are limited to process exit code (or `unavailable` if the wrapper timed out), elapsed seconds, an HTTP status when curl emitted one, and a `timeout` / `transport_error` classification. They omit arguments, credentials, headers, request bodies, and raw response or stderr contents. During the priority-settings concurrency test, a separate local PostgreSQL connection samples only PostgREST backend states, wait-event names, blocking PIDs and transaction ages. After both curl processes terminate, the harness waits briefly for backend transactions to settle and reads only the synthetic catalog/revision state for in-memory comparison. If a write times out before an HTTP response, two harmless GET requests use the same Docker/curl route to help distinguish transport trouble from an RPC/database stall. No state-changing request is retried. The `--cli-schema-mode priority-customized` option runs only the pinned-CLI priority-customized export/restore mode; the no-option full recovery command remains required before deployment.

## Scope and implementation

Phase 2 adds an owner-scoped Settings page for the existing priority definitions, with name/color/icon customization, live preview, AA contrast validation, default selection, drag and button-based reordering, and a durable automatic-assignment preference. Catalog IDs remain stable. The `save_task_priority_settings` RPC updates the complete active catalog and preference atomically under an owner preference-row lock and optimistic revision check. Direct catalog writes remain unavailable to API clients. Ordinary task creation omits `priority_id` from the client payload; the database applies its current default only while the owner preference is enabled. Recurring inserts continue to take their template priority, including NULL. Existing task assignments, templates, and overrides are not rewritten by settings changes.

Persisted task priority badges now open a contextual ordered picker. Saving still uses the existing task priority mutation path, so a materialized occurrence remains occurrence-local. Projected occurrences and series-level priority editing remain unsupported.

The isolated preview uses the actual Settings and task-list components with a synthetic TasksStore override. It exposes no Supabase persistence and uses a loopback-only placeholder environment. Start it with `pnpm start:ui-preview`, then open [http://127.0.0.1:4201/__ui-preview/task-priorities](http://127.0.0.1:4201/__ui-preview/task-priorities). The preview has Settings and Task card views; edits are held in page-local synthetic signals.

## Verification matrix

| Check | Status | Evidence |
| --- | --- | --- |
| Focused Settings, priority query, and TasksStore tests | **Passed** | 258 tests across 3 suites, including coherent snapshot parsing, stale editor revision rejection, conflict/reload feedback, and checkbox rollback. |
| Full Angular unit suite | **Passed** | 917 passed; 3 existing opt-in local integration tests skipped. |
| Formatting | **Passed** | `pnpm format:check`. |
| Production build | **Passed** | `ng build --configuration production`; existing component-style budget warnings remain below the error threshold and budgets were not changed. |
| Synthetic UI preview build | **Passed** | `ng build --configuration ui-preview`. |
| Local recurrence build | **Blocked** | `ng build --configuration local-recurrence` requires the intentionally generated, ignored `src/environments/environment.local-acceptance.generated.ts`; that file is absent in this checkout. No personal or hosted configuration was created. |
| Production-mode regression checks | **Passed** | 5 deployment-mode checks. |
| Windows backup validation/orchestration | **Passed** | `scripts/test-backup-validation.ps1`: 70 checks, including priority-customized coverage and operational preference-data exclusion behavior. |
| Auth/DB recovery harness syntax | **Passed** | Python AST parse of `scripts/test-auth-recovery.py`; harness now exercises future-user seed provisioning and a successful name/order swap when run against its disposable database. |
| Isolated PostgreSQL/Auth acceptance of the new migration | **Blocked** | Docker client 29.8.2 is present, but `docker version` cannot connect: permission denied at `npipe:////./pipe/dockerDesktopLinuxEngine`. No container or database was touched. |
| Hosted database, migration, or deployment actions | **Not run** | Explicitly outside assignment scope. |
| Manual desktop/mobile visual acceptance | **Not run** | Owner can inspect the isolated preview URL above. No existing browser profile was opened. |

The Windows backup suite also reports successful checks for the current synthetic migration inventory: 25 local migrations, 8 installed predecessor migrations, 14 pending recurrence migrations, 2 pending priority migrations, and the deferred Broadcast migration. This is synthetic parser/orchestration evidence, not a claim about hosted migration history.

## Database acceptance still needed

The repository now has harness coverage for both priority-installed and priority-customized modes, including preference provisioning, owner denial, forbidden direct writes, stable IDs, validation failures, concurrency revision conflicts, database-controlled assignment, recurrence inheritance, and exact backup/restore coverage. Those assertions were not executed against PostgreSQL in this turn because the local Docker engine denied access. Before the migration is applied to any database, run the existing synthetic acceptance harness from an authorized Windows development shell:

```powershell
py -3 -B scripts/test-auth-recovery.py --report documentation/verification/task-priorities-phase-2-local.json
```

To diagnose only the priority-customized pinned-CLI round trip, without repeating the earlier recovery modes:

```powershell
py -3 -B scripts/test-auth-recovery.py --cli-schema-mode priority-customized --report documentation/verification/task-priorities-priority-customized-local.json
```

The harness uses uniquely owned disposable resources and synthetic users. A passing generated JSON report should be reviewed and committed as evidence only after the owner runs it successfully. Do not overwrite the earlier Phase 1 evidence.

## Manual preview checks

1. Start the preview with `pnpm start:ui-preview` and open the loopback URL above.
2. In Settings, inspect order/default labels, drag a row, use the up/down buttons, edit a name and colors, choose an icon, and toggle automatic assignment. Confirm the local preview notice remains visible and changes are not presented as database-persisted.
3. Switch to Task card, open the assigned priority badge, choose a different priority, and clear it with No priority. Confirm the card updates while the rest of the task remains unchanged.
4. Repeat at a narrow viewport; check dialog reachability, readable labels, touch targets, keyboard traversal, Escape, and focus restoration.

## Files and release boundary

The new migration is `supabase/migrations/20261220000000_customize_task_priorities.sql`. It is added to the separate priority-customization migration manifest and backup mode. Historical migrations are unchanged. The recurrence-installed and Phase 1 priority-installed modes remain distinct from `priority-customized`.

The implementation has not been deployed or enabled in hosted Supabase. The local migration acceptance gap is the only verification blocker for database behavior; review and CI remain necessary. No hosted access was used.
