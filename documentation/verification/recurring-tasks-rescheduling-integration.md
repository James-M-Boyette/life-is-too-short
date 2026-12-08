# Recurring tasks — Phase 7C.2 occurrence rescheduling integration

December 8, 2026. Branch `codex/recurring-tasks-rescheduling-integration`, based on updated main `a5a187e` after Phase 7C.1B merged in PR #129. This is local client-source verification. No migration, grant, hosted project, job, Broadcast configuration, or deployment was changed.

## Implemented contract

The typed adapter in [recurrence-reschedule.model.ts](../../src/app/features/tasks/recurrence/recurrence-reschedule.model.ts) and [recurrence-reschedule.queries.ts](../../src/app/features/tasks/recurrence/recurrence-reschedule.queries.ts) matches the existing `reschedule_recurring_occurrence` RPC. It sends task/request IDs, expected task and series revisions, `planned_date` or `due_date`, nullable calendar date, and explicit `p_keep_outstanding`. The response must identify the task, series, originating rule and exactly one affected task. The task revision must advance, and `applied_revision` must equal the expected series revision because rescheduling does not increment it. `current_series_revision` must be at least the applied revision; receipt replay may observe a higher current revision after a later series operation.

The [TasksStore](../../src/app/features/tasks/state/tasks.store.ts) routes `updatePlannedDate` and `updateDueDate` through a fresh coherent owner snapshot when recurrence is explicitly enabled. It determines occurrence membership and expected revisions from that snapshot. Ordinary tasks retain their task-table date/position update and optimistic rollback behavior. Recurring date changes call the RPC without optimistic date mutation and publish only the resulting coherent snapshot. Planned and Due remain independent.

Occurrence identity and history stay database-owned: the client never writes the original slot date, frozen expiry, calendar anchor, rule, or advancement lineage. The client does not duplicate timezone or expiry policy. Clearing and Keep applicability are validated by PostgreSQL.

## Shared retry, acknowledgement and concurrency

Rescheduling shares the existing owner/task pending-request registry, in-flight operation map, per-task mutation queues, session checks, per-series guard, stale-task protection, and coherent receipt reconciliation with Complete/Skip/Restore. A new request is registered only after acquiring the series guard. A validated receipt marks it acknowledged; a later accepted coherent snapshot retires it. Uncertain outcomes retain their original field, date, Keep flag, request UUID and expected revisions for `retryRecurringOccurrenceReschedule(taskId)`. A different lifecycle intention is rejected while that request is unresolved.

`RECURRENCE_KEEP_CONFIRMATION_REQUIRED` is exposed as `RecurringRescheduleKeepConfirmationRequiredError`, with the requested field and date. It is definitive, so it does not remain an unresolved retry. A later explicit `confirmRecurringOccurrenceKeep(taskId, field, date)` call creates a new request ID and submits `p_keep_outstanding: true`; Angular never changes Keep automatically.

## Placement boundary

The rescheduling RPC changes only the selected date and retains the existing `planned_position`; it cannot atomically honor a requested insertion position. A recurring cross-column drag/drop request that includes placement is therefore rejected with an explicit error before any write. Same-date reordering stays an order-only operation; it is not routed as a reschedule. One-off date changes continue to persist their requested date and insertion position together through the existing task update. Recurring drag placement across dates remains deferred until a reviewed database operation can preserve both intents atomically.

## Verification

Focused adapter and TasksStore tests passed: **160 tests** across the selected files. They cover request/receipt shape, unchanged series revision and replay after a later series revision, originating-rule identity, planned/due replacement and clearing, immutable provenance preservation, explicit Keep confirmation with a new ID, stable retry after a transport uncertainty, conflicting intentions, shared occurrence and series guards, ordinary scheduling compatibility including cross-column insertion, delayed and superseded snapshot publication, account switching, unsupported placement, and default-off/API-only configuration.

Full Angular verification passed: **612 tests passed, 2 skipped** across 35 files. The two skipped cases are the existing opt-in local synchronization integration tests. Prettier formatting passed for all `src/**/*.{ts,html,scss,css}` and the changed documentation. `pnpm format:check` itself could not start because the local NVM shim has no active Node selection; the pinned local Prettier package was run directly with the installed Node 24.22.3 executable. The production build passed and emitted the existing AppSidebar (4.31 kB vs. 4 kB warning budget) and TaskRow (7.25 kB vs. 4 kB warning budget) style warnings; budgets were unchanged. `git diff --check` passed. Database security and atomicity rely on the existing [rescheduling verification](recurring-tasks-rescheduling.md); the migration stack was not rerun because this change does not alter database behavior.

Commands (Node 24.22.3 invoked directly; the `pnpm` shim had no active Node selection):

```powershell
$node = 'C:/Users/james/AppData/Local/Author Software/nvm/installs/v24.22.3/node.exe'
& $node node_modules/@angular/cli/bin/ng.js test --watch=false --include src/app/features/tasks/recurrence/recurrence-reschedule.queries.spec.ts --include src/app/features/tasks/state/tasks.store.spec.ts
& $node node_modules/@angular/cli/bin/ng.js test --watch=false
& $node node_modules/prettier/bin/prettier.cjs --check 'src/**/*.{ts,html,scss,css}' documentation/verification/recurring-tasks-rescheduling-integration.md documentation/project-context/Current_status.md documentation/project-context/product_roadmap.md documentation/features/recurring-tasks-implementation-plan.md documentation/verification/recurring-tasks-outcome-integration.md
& $node node_modules/@angular/cli/bin/ng.js build --configuration production
```

## Remaining gates and scope

- Keep recurrence disabled by default and in production. Existing wrapper EXECUTE grants remain closed to API roles; any activation requires separate authorization, schema/grant review, and hosted verification.
- No UI confirmation control or feedback was implemented. Future UI should catch the typed confirmation-required error and call the explicit confirmation operation only after user approval.
- Recurring cross-column drag placement remains unsupported as described above. Projection enumeration, exact-slot materialization, conversion, series lifecycle actions, worker installation, and Broadcast changes are not included.
- Effective hosted timeout/resource checks, authenticated performance measurements, and management-page transfer-cost review remain the existing activation gates.
- No hosted Supabase, local database, browser, production, or staging check was run for this client-only assignment.

The [current status](../project-context/Current_status.md), [product roadmap](../project-context/product_roadmap.md), [implementation plan](../features/recurring-tasks-implementation-plan.md), and [Phase 7C.1 outcome report](recurring-tasks-outcome-integration.md) were synchronized to the merged PR #129 baseline and this in-progress review branch.
