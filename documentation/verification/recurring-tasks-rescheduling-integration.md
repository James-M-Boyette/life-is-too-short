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

## Phase 7C.2A — rescheduling edge cases

The recurring no-op path now reconciles the requested occurrence from the just-published coherent snapshot when the requested date is already authoritative. It avoids a redundant RPC and only replaces that occurrence, leaving unrelated pending task edits protected. Explicit Keep confirmation is a no-op only when both the date and persisted `keep_outstanding_override` already match. If the override is absent, the request still reaches the database so its expiry and applicability rules remain authoritative. Keep confirmation on an ordinary task is rejected before any task-table write.

Recurrence-enabled ordinary scheduling now uses the coherent task row as its date and position baseline. If that row already satisfies a date-only intention, the visible task is reconciled without a write. If a write is needed, existing optimistic scheduling and rollback behavior remains in place. The ordinary path remains available when recurrence is disabled.

Reschedule request coalescing now compares operation, field, date, Keep confirmation, and the full previous/next placement identity. Identical requests share the in-flight operation; a date-only request cannot absorb a concurrent placement request. The existing explicit retry identity and per-task/per-series coordination remain unchanged.

Before adding conversion and series lifecycle operations, the narrow shared execution behavior worth consolidating is: owner/session and task-queue preflight, series-guarded request registration, receipt acknowledgement, and post-receipt coherent publication/recovery. Keep operation-specific canonical request parameters, RPC error classification, receipt validation, and reconciliation separate. Defer this extraction until another concrete operation needs it; no broad orchestration refactor was made here.

Recurring cross-date drag placement is a **pre-release UI integration item**. It remains unsupported until a reviewed server operation can atomically apply both the requested date and ordering placement, including neighbor and position validation. The UI must preserve both intentions atomically and must not split them into a reschedule followed by a position write.

## Verification

Focused adapter and TasksStore tests passed: **165 tests** across the selected files; the TasksStore spec passed **157 tests**. In addition to the existing request/receipt, retry, concurrency and session coverage, new regressions verify authoritative no-op reconciliation for recurring and ordinary tasks, retention of an unrelated pending edit, placement-aware duplicate suppression, Keep confirmation when the date already matches but the override does not, and rejection of Keep confirmation for ordinary tasks.

Full Angular verification passed: **617 tests passed, 2 skipped** across 35 files. The two skipped cases are the existing opt-in local synchronization integration tests. Prettier formatting passed for all `src/**/*.{ts,html,scss,css}` and the updated report. `pnpm format:check` could not start because the local NVM shim has no active Node selection; the pinned local Prettier package was run directly with the installed Node 24.22.3 executable. The production build passed and emitted the existing AppSidebar (4.31 kB vs. 4 kB warning budget) and TaskRow (7.25 kB vs. 4 kB warning budget) style warnings; budgets were unchanged. `git diff --check` passed. Database security and atomicity rely on the existing [rescheduling verification](recurring-tasks-rescheduling.md); the migration stack was not rerun because this change does not alter database behavior.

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
