# Recurring task Resume integration — Phase 7C.3D

December 8, 2026. Branch `codex/recurring-tasks-resume-integration`, based on updated main `042eae9` (PR #133, Phase 7C.3C.1). This client integration uses the existing fixed and completion-based Resume RPCs. It adds no migration, grant, hosted access, UI, job, projection or materialization behavior.

## Fixed Resume

`resumeFixedRecurringSeries(seriesId, firstOccurrenceDate, rule)` accepts only a fixed rule, canonicalizes it through the shared structural validator, and requires an authoritative Paused fixed series before registering a new request. The rule's calendar anchor is preserved exactly; it may be earlier than and weekday-distinct from the explicit first occurrence. The store does not duplicate fixed-slot, future-activation, historical-window, quarantine, catch-up or timezone policy. Those checks remain with `resume_recurring_series`.

The [fixed adapter](../../src/app/features/tasks/recurrence/recurrence-series-resume.queries.ts#L216) sends the series/request UUIDs, expected generation revision, first date and canonical rule. It validates the `resume` receipt's series, generated rule identity/version, cutover, matching first date, applied revision, current rule/revision/state and refresh requirement. Current metadata may reflect a later rule or state; it is not required to match the rule created by the original request. This operation creates no task and contributes no affected task IDs to reconciliation. The existing database contract and local evidence remain in the [fixed Resume migration](../../supabase/migrations/20261203080000_add_fixed_recurring_series_resume.sql) and [verification report](recurring-tasks-fixed-resume.md).

## Completion-based Resume intentions

The public store contract is a discriminated [retain-head or restart-headless intent](../../src/app/features/tasks/recurrence/recurrence-series-resume.model.ts#L20). Both require a completion rule and Paused completion-mode series.

- **Retain:** carries the expected head UUID and no restart date. Fresh preflight requires that exact head to still be the series advancing head and to be visible, pending, unadvanced and successor-free. A generated task with a predecessor is valid. The RPC preserves the existing task and its dates, rule provenance, lineage and revision.
- **Restart:** carries an explicit date and null expected head. Fresh preflight rejects if a head now exists. The client does not infer a date, create a replacement head or reconstruct the private witness/history certificate. The database requires a legitimate handled-history witness and creates one root task atomically.

The completion Resume migration remains authoritative for the approved provisional date rule (restart date today or later in the new rule timezone, immediate activation), clock sampling, anchor compatibility, cursor/witness integrity and quarantine. The client does not apply the fixed Resume future-activation rule. An uncertain retry reuses the original expected head or explicit restart date, request UUID, revision and frozen canonical rule even if the current head, state, rule or date eligibility changed. It replays through the same database receipt-first semantics.

The [completion adapter](../../src/app/features/tasks/recurrence/recurrence-series-resume.queries.ts#L122) validates the operation/mode, applied rule/version, activation, applied revision/head, retain flag, created task, affected-task IDs, current rule/head/revision/state and refresh requirement. Retained receipts must name the requested head and contain no created/affected tasks. Restart receipts must name the same UUID as applied head and created root, with that single UUID as the only affected task. Applied and current rule/head identities are validated independently, so later lifecycle changes and bounded omission of old rules/tasks do not invalidate a valid receipt. The server-side durable origin and witness protections remain in the [final migration](../../supabase/migrations/20261207000000_add_completion_recurring_series_resume.sql) and [Phase 6B4B.1 verification](recurring-tasks-completion-resume.md).

## TasksStore execution and reconciliation

The new operations and `retryRecurringSeriesResume` use the existing namespaced series request registry and [shared series executor](../../src/app/features/tasks/state/tasks.store.ts#L2002). Requests are registered after acquiring the same per-series guard used by outcomes, rescheduling, conversion, Pause/End and rule revision. Duplicate identical intentions coalesce; conflicting operations are rejected. No task, series or rule identity is optimistically created.

The executor now accepts an optional affected-task selector from the validated receipt. Completion headless restart passes its one created root to the existing stale-response protection before coherent refresh; fixed Resume and retained-head Resume pass an empty set. The server-created root becomes visible only through the authoritative snapshot. Failed or superseded publication preserves the acknowledged retry identity until a coherent read publishes. Existing generation/session checks, mutation-indicator cleanup and API-only/default-off configuration are reused.

## Verification

Focused Resume acceptance passed: **219 TasksStore tests and 16 Resume adapter tests (235 total)**. The added regressions cover fixed anchor/weekday separation, generated retained heads, exactly one server-published restart root, bounded omission of prior task/rule metadata, stale retained/headless intentions, Active/Ended rejection in both modes, stable retry after uncertain dispatch and after an acknowledged refresh failure, later head/rule/state changes, duplicate and conflicting operations, Pause coordination, session changes, mutation cleanup and default-off/API-only behavior. Adapter cases cover both distinct receipts, applied/current identity separation, malformed receipts, exact affected-task conditions and definitive versus uncertain errors.

The full Angular suite passed: **743 passed, 2 skipped** across 39 files. The skipped tests are the existing opt-in local synchronization tests. Prettier check passed for all source files and the four changed documents. The production build passed with existing AppSidebar (4.31 kB) and TaskRow (7.25 kB) stylesheet warnings against the unchanged 4 kB warning budget. No budget or tests were changed to obtain a passing result. Node 24.22.3 was invoked directly because the local NVM shim has no active Node selection.

Commands:

```powershell
$node = 'C:/Users/james/AppData/Local/Author Software/nvm/installs/v24.22.3/node.exe'
& $node node_modules/@angular/cli/bin/ng.js test --watch=false --include=src/app/features/tasks/recurrence/recurrence-series-resume.queries.spec.ts --include=src/app/features/tasks/state/tasks.store.spec.ts
& $node node_modules/@angular/cli/bin/ng.js test --watch=false
& $node node_modules/prettier/bin/prettier.cjs --check 'src/**/*.{ts,html,scss,css}' documentation/verification/recurring-tasks-resume-integration.md documentation/project-context/Current_status.md documentation/project-context/product_roadmap.md documentation/features/recurring-tasks-implementation-plan.md
& $node node_modules/@angular/cli/bin/ng.js build --configuration production
```

No PostgreSQL or native Supabase matrix was rerun: this assignment changes only client request/receipt handling, and reuses the verified database evidence above. No hosted database or RPC grant was accessed.

## Changed files, size and remaining gates

Changed files are the new Resume model/adapter/tests, TasksStore and its tests, this report, and the project status, roadmap and implementation plan. TasksStore is **3,201 lines** versus **2,998 lines** at updated-main base `042eae9`, a net increase of **203 lines**.

Resume RPC EXECUTE grants remain closed; recurrence remains disabled by default and production activation is not authorized. No user-facing controls were added. Remaining release gates include the existing hosted schema/grant compatibility review, effective server timeout and response/resource budgets, authenticated performance measurements, management-page transfer/lookup costs, UI/editor and browser acceptance, and independent database/security review. Resume continues to rely on PostgreSQL for authoritative eligibility and completion-history certification.
