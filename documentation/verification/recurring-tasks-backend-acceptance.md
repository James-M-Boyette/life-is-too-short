# Recurring tasks — backend acceptance and integration readiness

December 7, 2026. Source baseline `2f396f0` (updated `main`, PR #123 merged). Read-only acceptance review of the final local migration stack and existing client. No SQL, Angular code, hosted state, test suites, RPC grants, jobs, or Broadcast settings were changed or exercised.

## Acceptance summary

The merged local backend contains the calendar evaluator, owned series/rule schema and guards, conversion, occurrence outcomes, rescheduling, bounded reconciliation, pause/end, prospective rule revisions, and fixed/completion-based Resume. The latest disposable verification reports establish the documented PostgreSQL 17.11/17.6 and native local Supabase cases for those operations. This review found no new backend source defect in those completed lifecycle paths.

This is **not ready for client activation**. Phase 7A has since added opt-in typed read models and owner-scoped query primitives; see the [Phase 7A report](recurring-tasks-read-contracts.md). The new queries are not connected to the app and cannot establish a combined recurrence/task database snapshot. Projections, exact projected-slot materialization, and recurrence-aware task rendering/mutations are absent. In particular, current open-task filters classify Missed and Skipped rows as open. RPCs remain revoked from API roles by design. Keep recurrence inactive until the integration blockers and separate release gates below are met.

**Status follow-up, December 7, 2026:** Phase 7B.1's `read_recurring_task_working_set` migration is now on updated main. The unmerged [Phase 7B.2 branch](recurring-tasks-store-snapshot.md) integrates it into TasksStore behind a default-off non-production gate and removes the superseded multi-request orchestration. Client RPC grants remain closed; the branch is pending independent review. This historical baseline still records the original source audit, while activation gates and the current implementation state are in the linked follow-up reports.

## Implemented operation inventory

| Capability | Current source contract |
| --- | --- |
| Calendar and schema | Pure TypeScript date evaluator and SQL date/boundary helpers; owned `recurring_series`, immutable `recurring_rule_versions`, task recurrence columns, unique slot/lineage constraints, private receipts/progress, and lifecycle guards. [Schema migration](../../supabase/migrations/20261203000000_add_recurring_task_schema.sql#L52), [date/schema report](recurring-tasks-schema.md). |
| Convert | `convert_task_to_recurring`: preserves the existing task identity and atomically creates its series/rule and recurrence metadata. [Migration](../../supabase/migrations/20261203010000_add_recurring_task_conversion.sql#L161), [report](recurring-tasks-conversion.md). |
| Outcomes and occurrence changes | `complete_recurring_occurrence`, `skip_recurring_occurrence`, `restore_recurring_occurrence`, and `reschedule_recurring_occurrence`; use expected row/series revisions and receipts. [Outcomes](../../supabase/migrations/20261203020000_add_recurring_task_outcomes.sql#L205), [reschedule](../../supabase/migrations/20261203030000_add_recurring_task_rescheduling.sql#L10). |
| Catch-up | Owner `catch_up_recurring_tasks` and private bounded worker `run_reconciliation_batch`; cursor, budgets, missed outcomes, and explicit catch-up/deadline state. No scheduler/job is installed by these migrations. [Migration](../../supabase/migrations/20261203040000_add_recurring_task_reconciliation.sql#L266), [report](recurring-tasks-reconciliation.md). |
| Series lifecycle | Pause/end; prospective fixed and completion-based rule revision; fixed Resume; completion Resume with retain-head/restart-root paths. [State](../../supabase/migrations/20261203050000_add_recurring_series_state.sql#L32), [fixed revision](../../supabase/migrations/20261203060000_add_fixed_recurring_rule_revision.sql#L158), [fixed Resume](../../supabase/migrations/20261203080000_add_fixed_recurring_series_resume.sql#L10), [completion revision](../../supabase/migrations/20261203090000_add_completion_recurring_rule_revision.sql#L177), [completion Resume](../../supabase/migrations/20261207000000_add_completion_recurring_series_resume.sql#L319). |
| Read authority and cleanup | Authenticated owner-scoped SELECT exists for series/rules. Private receipts and provenance are not client-readable. Composite ownership FKs, guards, and tested project/Auth deletion cleanup preserve ownership and lineage. [Schema RLS/grants](../../supabase/migrations/20261203000000_add_recurring_task_schema.sql#L330), [restart origin](../../supabase/migrations/20261207000000_add_completion_recurring_series_resume.sql#L49). |

Every new public mutation RPC explicitly revokes execution from `PUBLIC`, `anon`, `authenticated`, and `service_role`; the migration stack intentionally does not expose browser calls yet. No public `ensure_recurring_occurrence` or recurrence projection/read RPC is present.

## Findings ranked by severity

### P1 — Activation blockers

1. **Missed/Skipped would appear in open task lists.** `TasksPage` defines open and Upcoming rows using only `!task.is_done`; the recurrence contract deliberately records Missed/Skipped with `is_done = false`. Add outcome-aware archival filtering before recurrence rows enter these views, and ensure completed counts/date groups still use actual completion timestamps. [TasksPage open/Upcoming filters](../../src/app/features/tasks/pages/tasks.page.ts#L256), [outcome contract](../features/recurring-tasks-spec.md#L26), [schema checks](../../supabase/migrations/20261203000000_add_recurring_task_schema.sql#L145).

2. **Existing task mutations cannot safely operate on recurring occurrences.** `TasksStore.toggleDone` writes `is_done/status` directly through the ordinary task update path. Database guards reject direct recurring lifecycle writes, and the recurrence RPC grants are closed. Route complete/skip/restore/reschedule through typed RPC calls before exposing those actions for linked tasks; retain the current direct one-off path. [Store toggle](../../src/app/features/tasks/state/tasks.store.ts#L1301), [write](../../src/app/features/tasks/state/tasks.store.ts#L1328), [outcome RPC grants](../../supabase/migrations/20261203020000_add_recurring_task_outcomes.sql#L344).

3. **There is no fixed-occurrence projection or exact-slot materialization operation.** The evaluator and SQL catch-up worker calculate/materialize required due work, but the final migration stack has no `ensure_recurring_occurrence` RPC and no client projection utility that merges future fixed slots with persisted tasks. Consequently, a projected card cannot yet acquire its canonical task ID atomically before an action or drag. Implement bounded projections and an owner-authorized ensure operation keyed by series/rule/index; preserve the unique slot key and do not enumerate indefinite futures. [Plan phases 7 and 9](../features/recurring-tasks-implementation-plan.md#L25), [unique slot constraint](../../supabase/migrations/20261203000000_add_recurring_task_schema.sql#L156), [spec projection contract](../features/recurring-tasks-spec.md#L171).

4. **Historical baseline finding — coherent read integration now exists on an unmerged branch.** At this report's baseline, `TasksStore.refreshSnapshot` keyset-paginated `tasks` only and separate table requests could not share one PostgreSQL snapshot. The Phase 7B.1 migration is now on main; the Phase 7B.2 branch integrates it while preserving store reconciliation guarantees. See the [Phase 7B.2 report](recurring-tasks-store-snapshot.md), [task snapshot source](../../src/app/features/tasks/state/tasks.store.ts#L488), and [Phase 7B.1 read](recurring-tasks-coherent-read.md).

### P2 — Required before release approval

5. **Hosted compatibility and independent security review remain unverified.** The consolidated local stack was installed with the non-superuser migration role and passed PostgreSQL 17.11/17.6 plus native Supabase API checks; do not repeat that completed acceptance. No hosted schema/grant/job inspection or production release-manifest preflight was performed. Obtain the documented independent database/security review and separately approved hosted preflight before any deployment or activation. [Latest completion-Resume evidence and limits](recurring-tasks-completion-resume.md#L121), [release gates](../features/recurring-tasks-implementation-plan.md#L98).

6. **End-to-end scale and device acceptance remain open.** The feature has no UI yet; projection budgets, large working-set recurrence metadata reads, and browser/device interaction acceptance are therefore not established. Measure the planned representative workloads and perform browser/device checks after those slices exist. Physical iPhone/Safari/VoiceOver acceptance remains a separate gate; it is not a blocker to this source-only review. [Performance plan](../features/recurring-tasks-implementation-plan.md#L90), [frontend acceptance](../features/recurring-tasks-implementation-plan.md#L77).

No additional defect was identified in the reviewed lifecycle sources. This statement is limited to source review plus the existing verification evidence; it is not a substitute for the independent security review or hosted acceptance.

## Requested implementation status

| Area | Status |
| --- | --- |
| Fixed-occurrence projections | **Absent.** Calendar evaluation exists; no bounded client projection/read model is implemented. |
| Exact projected-slot materialization (`ensure_recurring_occurrence`) | **Absent.** Worker/owner catch-up materializes required schedule slots, not an arbitrary selected projected slot. |
| Series/rule read contracts | **Phase 7A typed read queries implemented, not integrated.** Owner-scoped SELECT grants/RLS exist; the queries do not provide an atomic combined read. |
| Materialized slot-key retrieval and projection deduplication | **Phase 7A slot-key retrieval implemented, not integrated.** It reads rescheduled and archived rows by canonical `(series, rule, index)`; no projection merge exists. |
| Archived Missed/Skipped history filtering | **Read-query filtering implemented, UI filtering absent.** The ordinary recurrence task query excludes those bodies and a separate bounded archive query returns them; current live views still use `is_done`. |
| Coherent complete task + recurrence metadata snapshot | **Phase 7B.1 migration is on main; Phase 7B.2 TasksStore integration is implemented on an unmerged branch.** RPC grants remain closed and production continues on the task-only path. |

## Smallest integration sequence — historical baseline

1. **Use the Phase 7B.1 read contract after review.** Keep the execution grant closed until the migration/security review is accepted; no additional snapshot-token protocol is currently justified by the local measurement evidence.
2. **TasksStore snapshot integration:** extend `refreshSnapshot` to acquire the complete read model and publish it atomically. Keep the existing 30-second deadline, latest-refresh ownership, account/session generation, per-task revisions/tombstones, pending queues, and optimistic merges. Clear all recurrence state on logout/account change. Add focused tests for stale/superseded responses, account switches, and local edits/deletes during the snapshot.
3. **Outcome RPC integration and projections:** add narrow typed methods that reuse stable request IDs on uncertain retries and pass expected task/series revisions. Add bounded fixed projections keyed by `(seriesId, ruleId, recurrenceIndex)`; materialize the exact slot before an action and then mutate/reconcile by canonical task ID. Never queue a projection ID in existing task mutation, reorder, or drag paths. Add tests for duplicate materialization and a refresh racing a multi-row RPC response.
4. **Archive-aware presentation, then editor/actions:** exclude Missed/Skipped from open/completed groups while retaining a deliberate history route/query; add Repeat editor and distinct occurrence/series actions per plan. Keep ordinary TaskCreate and one-off task interactions unchanged.
5. **Local end-to-end acceptance:** validate owner/cross-account/anonymous authorization, concurrent same-slot materialization and outcome races, recovery after app closure, complete pagination, API-only refresh, representative load, and browser acceptance before proposing release gates.

## Remaining backend and release dependencies

- Phase 7B.2 now implements the coherent read integration on an unmerged branch. After its review, implement `ensure_recurring_occurrence` plus bounded projections; do not grant read or lifecycle RPCs to clients until corresponding client and authorization acceptance is complete. See [Phase 7B.2 report](recurring-tasks-store-snapshot.md).
- Keep RPCs closed, recurrence inactive, and production API-only. Do not install a job or change Broadcast as part of integration.
- Before release, independently review executor privileges/guard branches and run the exact migration manifest with the real non-superuser Supabase migration role and full local API services. Then use separately approved hosted preflight, backup/recovery, and activation steps.
- Job scheduling/authority, hosted behavior, client rollout/cached tabs, performance budgets, and rollback operations remain separate operational gates. Existing local evidence does not establish them.

## Documentation synchronization

`documentation/project-context/Current_status.md` and `documentation/project-context/product_roadmap.md` were reviewed against the merged branch and synchronized to record backend completion through Phase 6B4B.1, local-only acceptance, and Phase 7 as the next implementation slice. The top-level state and stale “next action is date-engine implementation” text in `documentation/features/recurring-tasks-implementation-plan.md` were also updated. `decisions_and_rational.md` remains a dated design record and does not need rewriting; the implementation and verification documents supersede its original proposed sequence.
