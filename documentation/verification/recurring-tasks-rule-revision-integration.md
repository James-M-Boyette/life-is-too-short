# Recurring task rule revision integration — Phase 7C.3C

December 8, 2026. Branch `codex/recurring-tasks-rule-revision-integration`, based on merged main `741fc1e` (PR #132, Phase 7C.3B.1). This client integration adds no migration, grant, hosted access, UI, job, projection or materialization behavior.

## Typed contracts and RPC adapters

The new [request and receipt models](../../src/app/features/tasks/recurrence/recurrence-rule-revision.model.ts) define discriminated fixed and completion-based requests. Both carry an owner-scoped series ID, stable request UUID, expected generation revision and canonical immutable rule. Fixed requests additionally require `firstOccurrenceDate`; completion requests cannot carry one and require their prospective anchor in the canonical rule. [The adapter](../../src/app/features/tasks/recurrence/recurrence-rule-revision.queries.ts) calls `revise_recurring_rule` or `revise_completion_recurring_rule` with their distinct SQL argument shapes.

Canonicalization reuses the conversion rule validator. It copies and freezes weekday arrays and the canonical rule object so caller edits cannot mutate a retry. It validates mode-specific fields, interval, dates, timezone and weekly weekday semantics. It does not duplicate PostgreSQL's authoritative slot eligibility, fixed activation/cutover comparison, timezone boundary resolution, or completion-anchor compatibility.

Receipts require operation `revise`, matching series identity, an applied rule UUID and version number of at least two, a valid cutover timestamp, `applied_revision = expected_series_revision + 1`, current revision at least that applied revision, a valid current state and `refresh_required = true`. Fixed receipts must return the requested valid first date. Completion receipts must omit that field. The applied immutable rule/version and current rule/state are validated separately: a replay accepts later rule edits or Pause/End/Resume as current metadata without requiring the original rule to appear in the bounded read.

Known SQL errors remain definitive and preserve the server message, including stale revision, invalid definition/slot, blocked boundary, catch-up and advancing-head errors. Malformed receipts and transport failures remain uncertain and preserve the request for explicit receipt-first retry.

## TasksStore coordination and safety

`reviseFixedRecurringRule`, `reviseCompletionRecurringRule`, and `retryRecurringSeriesRuleRevision` are internal store entry points for later UI integration. New operations obtain the authoritative coherent owner-scoped snapshot, find the series in the working-set or existing management page, require Active state and the original mode, then register a request only after acquiring the shared per-series guard. Completion edits additionally require a visible pending, unadvanced head that still matches `advancing_task_id` and has no visible successor. PostgreSQL remains authoritative for races, exact head eligibility and prospective-anchor compatibility; the client neither selects a replacement head nor repairs catch-up/quarantine state.

Pause/End and the two rule revisions now share one series-operation executor for request ownership, the guard, request registration, receipt acknowledgement, definitive-error cleanup, coherent refresh/recovery and mutation-indicator release. Outcomes, rescheduling and conversion continue to coordinate through the same series guard and request registry. An unresolved request rejects a different intention; the explicit retry uses the original UUID, expected revision, canonical rule and fixed first date even if the series later changed state or rule.

Neither revision changes mode. No optimistic rule/task mutation occurs: existing occurrence IDs, originating rules, nominal/current dates, frozen expiry, calendar anchors, advancement lineage, order and outcomes remain server-owned and are published only through the coherent read. The applied rule may be absent from a later bounded snapshot after another edit; the receipt remains authoritative and no lifetime metadata read was added. The existing bounded management page still cannot locate arbitrary series beyond its page.

## Verification

Focused acceptance passed: **203 TasksStore tests and 19 adapter tests (222 total)**. Coverage includes retained earlier fixed anchors and future first dates; completion revision with its unchanged pending head; inactive/mode mismatch and absent/consumed heads; management-page lookup; immutable retry parameters after caller mutation; replay after End/later rule with the applied historical rule omitted; duplicate requests and occurrence/series coordination; failed and superseded coherent reads; logout, account switch and same-account reauthentication; default-off/API-only behavior; receipt shape/revision validation; and preservation of task/provenance metadata.

The full Angular suite passed: **710 passed, 2 skipped** across 38 files. The skipped tests are the existing opt-in local synchronization tests. The pinned Prettier check passed for all source files and the four changed documents. The production build passed with existing AppSidebar (4.31 kB) and TaskRow (7.25 kB) stylesheet warnings against the unchanged 4 kB warning budget. `git diff --check` and changed-document link checks passed. Node 24.22.3 was invoked directly because the local NVM shim has no active Node selection.

Existing rule-revision PostgreSQL and native local Supabase evidence is reused from the [fixed revision report](recurring-tasks-fixed-rule-editing.md) and [completion revision report](recurring-tasks-completion-rule-editing.md); this client-only phase did not rerun migrations or database suites. No hosted database or client RPC grants were inspected or changed.

## Source size and remaining gates

TasksStore is **2,998 lines** in this branch, compared with **2,797 lines** at base `741fc1e`, an increase of **201 lines**. Counts were measured from the current file and `git show 741fc1e:src/app/features/tasks/state/tasks.store.ts`.

Both rule RPCs remain ungranted to API roles; recurrence remains disabled by default and production activation is not authorized. Remaining gates include hosted schema/grant verification, authenticated performance and effective timeout/resource checks already documented for the coherent read, management-page transfer/targeted lookup design, editor/UI and browser acceptance, and independent database/security review. No automatic catch-up, boundary repair, Resume action, projection, materialization, worker or Broadcast path was added.
