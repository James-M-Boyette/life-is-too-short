# Recurring series Pause and End — Phase 7C.3B

December 8, 2026. Branch `codex/recurring-tasks-series-state-integration`, based on updated main `c0e3278` after Phase 7C.3A/7C.3A.1 merged in PR #131. This phase integrates existing database RPCs only. It adds no migration, RPC grant, hosted configuration, UI control, worker, Broadcast behavior, Resume or rule-editing path.

## RPC contract

The typed adapter in [recurrence-series-state.model.ts](../../src/app/features/tasks/recurrence/recurrence-series-state.model.ts) and [recurrence-series-state.queries.ts](../../src/app/features/tasks/recurrence/recurrence-series-state.queries.ts) routes `pause` and `end` to the existing `pause_recurring_series` and `end_recurring_series` functions. It sends the series UUID, stable request UUID, and expected generation revision. It sends no owner ID; PostgreSQL derives ownership from the authenticated database identity.

The response validator requires the requested operation and series ID, a current rule UUID, applied/current series revisions, one valid current state (`active`, `paused`, or `ended`), and `refresh_required: true`. `applied_revision` may equal the expected revision for a revision-checked no-op or be one revision ahead for a state transition; `current_series_revision` must be at least the applied revision. On receipt replay, current state, current rule and current revision may have advanced since the original application, so the validator checks their shapes and revision ordering without requiring them to equal the original target or rule.

Known SQL rejections remain definitive; transport failures and malformed receipts remain uncertain. A timeout is not treated as proof of rollback.

## TasksStore integration and coordination

`TasksStore.pauseRecurringSeries(seriesId)`, `endRecurringSeries(seriesId)`, and the explicit `retryRecurringSeriesState(seriesId)` boundary use the existing recurrence request registry, acknowledgement/recovery helper and coherent snapshot reconciliation. Series request keys have a `series` namespace distinct from task request keys. The operation acquires the existing owner/session-scoped per-series guard before reading/registering and holds it through reconciliation. Guard rejection and series lookup failure occur before request registration, leaving no abandoned retry identity. A conflicting new Pause/End intention cannot replace an unresolved operation; explicit retry preserves its operation, request UUID and expected revision.

The store reads the authoritative owner-scoped coherent snapshot and finds the series in either the working-set series array or the paginated management metadata. It supports headless and paused series without requiring an eligible task. If a series is not in either bounded collection, the store reports that it is outside the current read and sends no mutation RPC; omission is not interpreted as proof that the account does not own it. The current read returns only its management page, so a future management UI needs a targeted owner-authorized series read or a bounded page lookup before acting on arbitrary series IDs. This phase deliberately does not fetch unlimited history.

Pause and End do not alter task state optimistically, manufacture task IDs, rewrite rules locally, or remove task/history rows. A validated receipt is reconciled through the existing coherent read, even if later bounded metadata omits that series or rule. The shared series guard also coordinates these requests with occurrence Complete, Skip, Restore, rescheduling and conversion. The global `mutating` indicator includes a series-level operation while its guard is held.

The database remains authoritative for transitions: Active can become Paused or Ended; Paused can become Ended; Ended is terminal. A request for the current target still reaches PostgreSQL for a revision-checked no-op receipt. Existing eligible occurrences remain actionable while a series is inactive. These operations stop future generation only; they do not cancel obligations, alter frozen Replace expiries or Keep overrides, clear advancement lineage, resolve history, or delete persisted tasks.

## Changed files and size

- [TasksStore](../../src/app/features/tasks/state/tasks.store.ts) and [TasksStore tests](../../src/app/features/tasks/state/tasks.store.spec.ts)
- New [series-state models](../../src/app/features/tasks/recurrence/recurrence-series-state.model.ts), [RPC adapter](../../src/app/features/tasks/recurrence/recurrence-series-state.queries.ts), and [adapter tests](../../src/app/features/tasks/recurrence/recurrence-series-state.queries.spec.ts)
- [Current status](../project-context/Current_status.md), [product roadmap](../project-context/product_roadmap.md), and [implementation plan](../features/recurring-tasks-implementation-plan.md)

TasksStore is **2,797 lines** after Phase 7C.3B.1, compared with **2,566 lines** in the `c0e3278` base. The increase is **231 lines**. Counts were rechecked from the current file and `git show c0e3278:src/app/features/tasks/state/tasks.store.ts`; the earlier figures in this report were incorrect. No second store, generic command framework, or broad store rewrite was added.

## Verification

The focused store and adapter suites passed: **199 tests** (187 TasksStore tests and 12 series-state adapter tests). Coverage includes Active→Paused, Active/Paused→Ended, no-op receipts, Ended→Pause rejection and later End no-op, current state/rule changes on receipt replay, a headless management-page series, bounded metadata omission, page omission without assuming nonexistence, stable retry identity, conflicting intentions, duplicate suppression, cross-operation series guarding, a later valid occurrence action after a guard rejection, task/history preservation, superseded refresh with failed recovery, session changes during RPC and reconciliation, and default-off/API-only requirements.

Full Angular verification passed: **675 passed, 2 skipped** across 37 files. The two skipped cases are the existing opt-in local synchronization tests. The pinned Prettier check passed for all source files and the four changed documents. The production build passed with existing AppSidebar (4.31 kB) and TaskRow (7.25 kB) stylesheet warnings against the unchanged 4 kB warning budget. Documentation links and `git diff --check` passed. No budget was changed.

Commands (Node 24.22.3 invoked directly because the local NVM shim has no active Node selection):

```powershell
$node = 'C:/Users/james/AppData/Local/Author Software/nvm/installs/v24.22.3/node.exe'
& $node node_modules/@angular/cli/bin/ng.js test --watch=false --include src/app/features/tasks/state/tasks.store.spec.ts --include src/app/features/tasks/recurrence/recurrence-series-state.queries.spec.ts
& $node node_modules/@angular/cli/bin/ng.js test --watch=false
& $node node_modules/prettier/bin/prettier.cjs --check 'src/**/*.{ts,html,scss,css}' documentation/features/recurring-tasks-implementation-plan.md documentation/project-context/Current_status.md documentation/project-context/product_roadmap.md documentation/verification/recurring-tasks-series-state-integration.md
& $node node_modules/@angular/cli/bin/ng.js build --configuration production
git diff --check
```

The existing Pause/End database evidence is reused from the [series-state verification report](recurring-tasks-series-state.md); no historical migration matrix was rerun.

## Remaining gates and limitations

- The existing migration keeps client EXECUTE privileges on both RPCs revoked. Recurrence remains disabled by default and production activation is not authorized.
- The coherent read exposes the first management page and has no targeted series lookup. The later management UI must resolve an arbitrary selected series through an owner-scoped bounded read/page contract before calling these operations.
- No UI controls, user confirmation flow, Resume, rule revision, projection, exact-slot materialization, hosted access, worker installation or Broadcast activation is included.
- Existing server timeout effectiveness, response/resource budgets, authenticated performance measurements, management transfer costs, hosted compatibility, and independent database/security review remain release gates.
- No hosted, staging, browser, or production acceptance was performed.

## Phase 7C.3B.1 mutation-state correction

The mutation indicator is recalculated through one generation-guarded helper from the active per-task queues and recurring-series guards. Queue and guard acquisition and release all use the helper. This lets outcome, rescheduling, conversion, Pause, and End release their contribution after their outer series guard settles, while preserving `mutating=true` for unrelated active work. Cleanup from a prior session generation cannot update the current session's indicator. Guard ownership remains with the operation that acquired it.

Added regression coverage for successful outcomes, retries and conversion/rescheduling cleanup; uncertain outcome retries with preserved request identity; overlapping ordinary-task and series operations; rejected cross-operation guards; and a late prior-session operation settling while a same-account reauthentication session has a new series operation in flight. The focused TasksStore suite passes **189 tests**.

Verification for this correction passed: focused TasksStore suite **189/189**; full Angular suite **677 passed, 2 skipped** across 37 files (the skipped tests remain the opt-in local synchronization tests); pinned Prettier check for all source files and the four changed documents; and production build. The build retains the existing AppSidebar (4.31 kB) and TaskRow (7.25 kB) stylesheet warnings against the unchanged 4 kB warning budget. `git diff --check` also passed. Node 24.22.3 was invoked directly because the local NVM shim has no active Node selection.
