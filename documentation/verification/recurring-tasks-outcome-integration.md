# Recurring tasks — Phase 7C.1 outcome integration

December 8, 2026. Branch `codex/recurring-tasks-outcome-integration`, based on main `efb3a50` (Phase 7B.2 merged in PR #128). This report records local source verification; it does not establish hosted schema, grant or runtime state. No migration, database privilege, hosted project, job, Broadcast configuration or deployment was changed.

## Implemented client operations

The [typed outcome contract](../../src/app/features/tasks/recurrence/recurrence-outcome.model.ts) and [RPC adapter](../../src/app/features/tasks/recurrence/recurrence-outcome.queries.ts) map the existing `complete_recurring_occurrence`, `skip_recurring_occurrence`, and `restore_recurring_occurrence` functions and validate their identity, affected-task IDs, revision acknowledgement and `refresh_required` response.

The database receipt contract permits one or two affected task IDs for Complete and Skip: either can advance a completion-based series and return its successor. Restore must return only the initiating task. This matches `recurrence_private.apply_occurrence_outcome` in the existing outcome migration; no SQL changed.

| Operation | Store behavior |
| --- | --- |
| Complete / restore | `toggleDone` uses the current coherent owner snapshot to distinguish one-off tasks from linked occurrences, then routes linked occurrences to Complete or Restore according to persisted outcome. Ordinary tasks retain their existing direct update. |
| Skip | `skipRecurringOccurrence(taskId)` accepts only a persisted occurrence discoverable in the coherent snapshot and calls the Skip RPC. |
| Reconciliation | Recurring actions do not optimistically change outcome or create successors. The store marks all receipt-reported task IDs against stale refreshes, then accepts the authoritative coherent snapshot. Archived Skipped rows disappear from the task list while their materialized slot remains available for deduplication. |
| Retry | `retryRecurringOccurrenceOutcome(taskId)` is the explicit store-level recovery boundary. New Complete/Skip/Restore intentions cannot be substituted for an unresolved request. Explicit retry retains the original operation, request UUID and expected revisions, including when the occurrence body and slot are outside the current working set. Matching task state or the absence of a body/slot key is not treated as proof that this request committed. Uncertain retries replay through the RPC, whose existing receipt lookup precedes revision checks. A validated receipt marks the request acknowledged; only a later published coherent read can retire it. Known transaction SQLSTATE rejections are definitive; timeouts, transport errors, malformed receipts and connection-class failures remain uncertain. |
| Concurrency/session | Existing per-task queues and session generation remain authoritative. A narrow in-flight series guard prevents overlapping outcomes on different rows in the same series. Logout/account switch clears in-memory retry state; late responses cannot reconcile into another account. |

The implementation is in [TasksStore](../../src/app/features/tasks/state/tasks.store.ts#L1466) and uses the coherent read added in Phase 7B.2. New retry identities are registered only after acquiring the per-series guard, so a never-dispatched guard rejection leaves no retry record. `refreshTasks()` reports whether its response actually published; a superseded response is not accepted as preflight or post-mutation reconciliation. A preflight that loses latest-request ownership stops before mutation. After a valid receipt, snapshots started before acknowledgement cannot clear the retry identity; a later accepted snapshot can. Stale Complete/Restore intentions that already match current server state publish the authoritative row without reversing the requested outcome. The recurrence-enabled ordinary-task path also treats the caller's completion intent as desired state and avoids reversing a server completion observed during preflight. The API-only guard prevents recurrence-enabled synchronization from opening raw PostgreSQL Changes. The `TaskSyncConfig` factory permits recurrence only for a non-production build configured explicitly for API-only mode; the default and production stay disabled ([configuration](../../src/app/features/tasks/state/task-sync.config.ts#L15)). With recurrence disabled, a linked task recognizable in current state cannot fall through to ordinary completion, scheduling or deletion writes. Existing content, project and order operations remain available under the current database contract.

No projections, materialization of virtual slots, occurrence rescheduling, conversion, or series lifecycle operations are included. No successor is manufactured client-side, and no unrelated task is marked Missed.

## Verification

Focused outcome adapter and TasksStore verification passed: **141 tests passed** across the two selected files. This includes two-task Skip receipts, Complete/Skip/Restore routing and reconciliation, receipt replay with stable arguments after timeout in both directions, replay when both archived body and slot key are outside the horizon, rejection of a conflicting new intention while an outcome is unresolved, a guard-rejected second occurrence followed by a valid Skip using current revisions, another-device changes, superseded post-mutation refresh, stale-toggle protection for recurring and ordinary tasks, returned completion-based successors from both Complete and Skip, duplicate/per-series concurrency, same-account reauthentication protection, unrelated pending content edits, and one-off task compatibility.

Full Angular verification passed: **587 tests passed, 2 skipped** across 34 files. The two skipped cases are the pre-existing opt-in local synchronization integration tests; they were not enabled because this assignment made no database changes. Formatting passed for all `src/**/*.{ts,html,scss,css}` and the updated verification report. The production build completed. It emitted the existing style budget warnings for AppSidebar (4.31 kB vs. 4 kB warning budget) and TaskRow (7.25 kB vs. 4 kB warning budget); neither budget was changed.

The installed Node 24.22.3 binary was invoked directly because the local `pnpm` shim reported that no Node version was active. Commands executed:

```text
node node_modules/@angular/cli/bin/ng.js test --watch=false --include src/app/features/tasks/recurrence/recurrence-outcome.queries.spec.ts --include src/app/features/tasks/state/tasks.store.spec.ts
node node_modules/@angular/cli/bin/ng.js test --watch=false
node node_modules/prettier/bin/prettier.cjs --check 'src/**/*.{ts,html,scss,css}'
node node_modules/@angular/cli/bin/ng.js build --configuration production
```

The existing [outcome database verification](recurring-tasks-outcomes.md) remains the evidence for SQL atomicity, ownership, idempotency receipts, concurrency and immutable provenance. It was not rerun because this phase changed only client code and tests.

## Activation and follow-up gates

- Keep both the recurrence read flag and outcome invocation unavailable by default and in production. The current environment setting is an internal local exercise boundary, not rollout authorization.
- Existing outcome wrapper EXECUTE grants remain closed to API roles. Any grant change, hosted installation, schema-cache confirmation or activation requires a separately reviewed authorization and deployment plan.
- Reuse the Phase 7B.1/7B.2 prerequisites: verify effective server-side statement timeout and response/resource limits, obtain authenticated performance measurements at representative working-set sizes, and measure management-page transfer/pagination costs in the intended environment.
- Projection enumeration and exact-slot materialization are not integrated; Skip operates on persisted occurrences only. Occurrence rescheduling/conversion and series lifecycle mutations belong to subsequent assignments.
- No hosted Supabase, PostgreSQL, local Supabase, browser, production or staging verification was run for this client-only change.

## Review and document synchronization

The outcome integration and its Phase 7C.1B retry correction merged in PR #129. The [current status](../project-context/Current_status.md), [product roadmap](../project-context/product_roadmap.md), and [implementation plan](../features/recurring-tasks-implementation-plan.md) now record that merge; Phase 7C.2 rescheduling integration is in progress on a separate review branch. The [outcome verification report](recurring-tasks-outcomes.md) remains the database evidence and is not superseded by client integration.
