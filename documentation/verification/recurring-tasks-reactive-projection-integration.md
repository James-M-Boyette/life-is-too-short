# Recurring tasks — reactive projection integration, Phase 7D.2

December 8, 2026. Continued on `codex/recurring-tasks-projection-evaluator` from `0900f5f`, retaining Phase 7D.1. The original recurrence checkout was used; its working tree was clean before this assignment. Claude's `codex/task-priorities` branch remained in its separate `life-is-too-short-priorities` worktree and was not modified.

## Canonical slot identity and generation windows

`mapRpcSlot()` now creates materialized slot keys through the shared `getRecurrenceSlotKey(seriesId, ruleVersionId, slotIndex)` helper. The RPC adapter, fixed date engine, and projection evaluator all use the same JSON-serialized identity tuple. A regression passes a working set returned by the actual adapter into the evaluator and verifies that both a completed task slot and archived skipped slot suppress duplicate projections.

The evaluator skips an empty generation window before date enumeration. It converts `generation_from` and `generation_until` to their local civil dates without resolving a candidate boundary, then excludes nominal candidates strictly outside those dates. Same-date candidates still use the exact microsecond boundary comparison, including the version-one bootstrap exception. This follows `first_required_index()` and `rule_next_work()` in `20261203060000_add_fixed_recurring_rule_revision.sql`: a date beyond the closed local-date window is excluded before `reconciliation_boundary()`, while same-date eligibility is decided by the resolved instant. A skipped Apia civil date before the generation window no longer makes otherwise eligible projections unavailable; an unresolved date that remains inside the window still returns unavailable.

## TasksStore projection ownership

TasksStore exposes `fixedOccurrenceProjections` as a read-only computed signal derived from the last accepted coherent server snapshot and a private explicit reference-instant signal. It does not derive recurrence metadata from the optimistic `tasks()` collection, and it never inserts projections into that collection. Projection values retain their discriminant and natural slot identity without a task UUID, so they cannot be mistaken for persisted mutation targets.

Each recurrence refresh captures one `Date`; its ISO instant is passed to the evaluator and its local civil date anchors the same RPC horizon. The reference instant is published only after the complete RPC response passes existing validation and the latest-request/session ownership checks. Existing manual refresh and API synchronization wake-ups (visibility/pageshow/online, invalidation, and safety refresh) remain responsible for updating the horizon and reference. No new timer or polling loop was added.

The view returns `null` while recurrence is disabled, synchronization is not API-only, no current accepted recurrence snapshot/reference is available, or the snapshot owner differs from the current session. It retains the evaluator's `complete` versus `unavailable` result once a read is accepted. At the start of a recurrence refresh, it clears the reference; failed and superseded reads therefore remove the current actionable projection view while leaving the last valid server snapshot and task state under existing error handling. It does not preserve a stale projection cache. Account changes, logout, and same-account reauthentication clear recurrence snapshot and reference through the existing session effect.

Recurrence remains disabled by default and production remains task-only. No RPC grants, hosted access, SQL, materialization, worker, Broadcast, priority, or UI implementation changes were made.

## Provisional UI direction

The recurrence specification now records the owner's provisional approval: leave Add Task unchanged; configure repetition after creation from the existing three-dot More Actions menu; use a compact Todoist-inspired editor with schedule basis, frequency/interval, selectable weekday circles, Planned/Due and starting date, Ends as Never/On date with a conditional end-date picker, Replace/Keep helper text, a readable summary, and context-sensitive recurrence actions. This is approval of initial design direction only, subject to practical usage and later UI/UX refinement; no UI was implemented here.

## Resource and release considerations

The evaluator's 90-day inclusive horizon and 500-output fail-closed safeguard are unchanged. Six daily series can exceed 500 projections within the current horizon, producing an unavailable view. Review a shorter default horizon or a bounded expansion interaction before activation; this slice adds no resource-management subsystem. Runtime/PostgreSQL timezone-data compatibility remains a pre-release gate documented in the [Phase 7D.1 report](recurring-tasks-projection-evaluator.md).

Production activation still requires the existing independent server timeout, response/resource, authenticated performance, management-pagination transfer-cost, and security reviews. Exact-slot `ensure_recurring_occurrence`, UI wiring, arbitrary-series targeted lookup, archived-history presentation, hosted schema/grants, jobs, and Broadcast remain outside this phase.

## Verification

- Targeted date, projection, coherent-read adapter, and TasksStore suites: **363 passed** across four files.
- Full Angular suite: **776 passed, 2 skipped** across 39 passing and 2 skipped files. The skips are the existing opt-in local Supabase integration tests.
- Pinned Prettier check over `src/**/*.{ts,html,scss,css}`: passed.
- `ng build --configuration production`: passed. Existing AppSidebar (4.31 kB) and TaskRow (7.25 kB) style-budget warnings remain against the 4 kB warning budget; no budgets changed.
- `git diff --check` and changed-document relative-link checks: passed.

The repository-installed Angular and Prettier tools were invoked directly with Node 24.22.3 because the shell's pnpm shim does not select Node in this environment. PostgreSQL was not rerun: this phase changes no database behavior; the existing date-boundary golden evidence remains in the [Phase 7D.1 report](recurring-tasks-projection-evaluator.md).
