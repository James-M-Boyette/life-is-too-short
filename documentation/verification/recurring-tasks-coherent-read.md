# Recurring tasks — Phase 7B.1 coherent working-set read

December 7, 2026. Additive source implementation on `codex/recurring-tasks-coherent-read`, based on updated `main` after Phase 7A.1 / PR #126. The read operation is implemented but deliberately has no client execution grants and is not connected to `TasksStore`.

## Acceptance result

The migration adds one `SECURITY INVOKER`, `STABLE`, read-only SQL operation. It derives the owner from `auth.uid()`, runs under existing caller SELECT grants and RLS, and returns all eligible task bodies plus recurrence metadata from one table-reading SQL statement. PostgreSQL's stable-function snapshot semantics make that statement use the invoking statement snapshot. A caller therefore receives one coherent response, or an explicit error; there is no partial task-page success. Execution is revoked from `PUBLIC`, `anon`, `authenticated`, and `service_role` pending Phase 7B.2 integration and a separately reviewed grant. The function uses a fixed empty `search_path` and forces RLS. [Migration](../../supabase/migrations/20261207010000_add_recurring_working_set_read.sql#L18)

The response contract is version 1 and contains:

- The complete owner-scoped working set: ordinary tasks and all completed occurrences. Missed/Skipped task bodies are excluded.
- Relevant series and immutable rule versions for returned tasks, their current rules, fixed rules applicable to the projection horizon, and archived slots inside that horizon.
- Canonical materialized slot keys for every eligible recurring task and horizon-bounded Missed/Skipped rows, retaining original schedule identity after rescheduling.
- An inclusive projection-horizon descriptor, explicit complete/count fields, resource limits, and a separate keyset-paginated management page. The management page includes every series state, including paused, ended, and headless series, plus current rule versions.

The function requires a finite ordered horizon of at most 90 days and management page size 1–100. It has a 25-second statement timeout and fails with SQLSTATE `54000` if the complete JSON response exceeds 32 MiB. Working-set tasks have no count cap. These are database/API resource limits, not product recurrence-policy limits. Horizon boundary dates must fall within the supported occurrence-date range (year 0001–9999). See [input checks and bounded metadata](../../supabase/migrations/20261207010000_add_recurring_working_set_read.sql#L33), [response fields](../../supabase/migrations/20261207010000_add_recurring_working_set_read.sql#L159), and [failure/closed grants](../../supabase/migrations/20261207010000_add_recurring_working_set_read.sql#L230).

## Implemented operation inventory

| Operation | Current implementation |
| --- | --- |
| Convert an existing task | `convert_task_to_recurring`; atomic series/rule/task conversion with request idempotency. [Migration](../../supabase/migrations/20261203010000_add_recurring_task_conversion.sql#L161) |
| Complete, skip, restore | `complete_recurring_occurrence`, `skip_recurring_occurrence`, `restore_recurring_occurrence`; revision-checked outcomes and receipt handling. [Migration](../../supabase/migrations/20261203020000_add_recurring_task_outcomes.sql#L329) |
| Reschedule | `reschedule_recurring_occurrence`; preserves original slot provenance and uses explicit override semantics. [Migration](../../supabase/migrations/20261203030000_add_recurring_task_rescheduling.sql#L100) |
| Catch-up/reconciliation | Owner `catch_up_recurring_tasks` and private `run_reconciliation_batch`; bounded work with durable cursor/error state. No scheduler is installed. [Migration](../../supabase/migrations/20261203040000_add_recurring_task_reconciliation.sql#L419) |
| Series state | `pause_recurring_series`, `end_recurring_series`; [migration](../../supabase/migrations/20261203050000_add_recurring_series_state.sql#L102). |
| Rule lifecycle | `revise_recurring_rule`, fixed `resume_recurring_series`, `revise_completion_recurring_rule`, and `resume_completion_recurring_series`; immutable versioning and mode-specific resume contracts. [Fixed revision](../../supabase/migrations/20261203060000_add_fixed_recurring_rule_revision.sql#L235), [fixed Resume](../../supabase/migrations/20261203080000_add_fixed_recurring_series_resume.sql#L89), [backend acceptance inventory](recurring-tasks-backend-acceptance.md). |
| Coherent working-set read | Phase 7B.1 `read_recurring_task_working_set(date,date,uuid,integer)`; one complete response, currently closed to every API role. [Migration](../../supabase/migrations/20261207010000_add_recurring_working_set_read.sql#L18) |

The remaining dependencies are fixed projections, exact selected-slot ensure, integrated TasksStore snapshot publication, deliberate archived-history UI/read, API activation approval, and production deployment review. The migration history and operation-level acceptance evidence remain catalogued in the [backend acceptance report](recurring-tasks-backend-acceptance.md).

## Capability status

| Capability | Status after Phase 7B.1 source change |
| --- | --- |
| Fixed-occurrence projections | Absent. Date evaluation exists, but no bounded projection enumeration/merge is wired to tasks. |
| Exact projected-slot materialization | `ensure_recurring_occurrence` absent. Catch-up/reconciliation is not an arbitrary selected-slot ensure contract. |
| Series/rule read contracts | Phase 7A REST prototypes plus Phase 7B.1 database response; not integrated into application refresh. |
| Materialized slot keys / deduplication | Phase 7B.1 returns keys for all eligible recurring tasks and horizon archived outcomes. Projection merge/deduplication remains unimplemented. |
| Archived Missed/Skipped filtering | RPC excludes those bodies from ordinary task array and retains bounded slot keys. UI grouping/filtering and deliberate archived-history body retrieval remain open. |
| Coherent task + recurrence snapshot | Complete, coherent single-response read is implemented, with no task count truncation. It is not paginated by tasks; management-series discovery is separately keyset-paginated. TasksStore still uses its existing task-only pagination path. |

The system still has no arbitrary exact projected-slot `ensure_recurring_occurrence` operation. Fixed slot calculation/reconciliation does not replace that owner-selected, idempotent materialization contract. UI projections, exact-slot ensure, job installation/activation, Broadcast, and client lifecycle RPC activation are out of scope and remain absent or gated.

## Findings and remaining gates

### P1 — activation and release gates at the Phase 7B.1 baseline

1. **The single-response resource boundary needs acceptance against real account distributions.** Disposable PostgreSQL returned complete working sets of 100, 1,000, and 5,000 tasks while series, rule history, and archived-slot volume increased. A 45,000-task synthetic owner exceeded the byte cap and failed explicitly. This is useful local evidence, but synthetic task density and local hardware do not establish production percentiles. Before enabling the client path, review actual anonymized workload estimates and the chosen 90-day / 25-second / 32-MiB limits. Do not reduce the working set silently. [Measurement harness](../../scripts/test-recurring-working-set-read.py#L80)
2. **Phase 7A REST orchestration — resolved on the Phase 7B.2 branch.** At this report's baseline, `recurrence-read.queries.ts` could not provide a coherent cross-table snapshot. Phase 7B.2 now routes opt-in acquisition through this RPC, reuses compatible models, preserves the store's cancellation/reconciliation behavior, and removes the superseded multi-request working-set orchestration after replacement tests passed. See the [Phase 7B.2 report](recurring-tasks-store-snapshot.md). The database grant remains closed.
3. **Deployment/security gates remain closed.** The migration grants no client execute privilege. Its five ordinary `CREATE INDEX` statements run in a transaction and should be scheduled/reviewed for production write-lock duration. Independent database/security review, reviewed production migration preflight, hosted compatibility, explicit API grant, and rollback/recovery approval are required before any production activation. This task performed no hosted access or deployment.

### P2 — subsequent feature slices

- Build bounded fixed-occurrence projections and deduplicate by `(series_id, rule_id, recurrence_index)` using the returned materialized keys. A projected identity must never be treated as a persisted task UUID.
- Specify and implement owner-authorized, idempotent exact-slot materialization as its own additive/reviewed backend capability; preserve the unique slot constraint and immutable provenance.
- Phase 7B.2 now implements the TasksStore read integration on an unmerged branch. Retain the existing complete working-set requirement, 30-second abortable refresh deadline, latest-request/session generation protection, mutation queues, optimistic reconciliation, and all-or-nothing snapshot publication. On RPC error, timeout, failed validation, or size limit, publish no partial recurrence-aware snapshot. See the [Phase 7B.2 report](recurring-tasks-store-snapshot.md).
- Implement archive/history access deliberately and separately from ordinary task grouping. Missed/Skipped bodies are excluded from ordinary task groups while their slot keys remain available for horizon deduplication.
- Keep recurring mutations, UI/editor/actions, background jobs, Broadcast, and activation as later independently reviewed slices.

## Verification evidence

- Applied the complete recurrence migration stack selected by the existing disposable PostgreSQL 17.11 harness plus this migration. As in that harness, the private Broadcast migration was intentionally excluded. Catalog checks verified `prosecdef=false`, `provolatile='s'`, fixed `search_path`, `row_security=on`, and no default execution grants.
- Disposable PostgreSQL acceptance verified owner isolation, anonymous denial, invalid/overlong horizon and management-limit failures, complete task results, archived-slot response retention, all referenced historical rule IDs, varying synthetic series/rule/archive volumes, management keyset pagination across 60 series (50 + 10, disjoint, terminal cursor), no silent truncation at the task cap (none exists), and the explicit 32-MiB error.
- Scale results (single local run; response character count approximates JSON response bytes for this ASCII synthetic data):

| Working tasks | Series | Rule versions per series | Horizon archived slots | Response chars | Elapsed |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 100 | 1 | 2 | 0 | 95,563 | 7.18 ms |
| 1,000 | 10 | 5 | 100 | 983,931 | 24.81 ms |
| 5,000 | 60 | 10 | 1,200 | 5,165,756 | 130.40 ms |

- `EXPLAIN` selected sequential scans for the eligible-task scan at all three synthetic sizes because each fixture retrieved most rows in its database. Archived-key lookup selected the partial index-only scan at 100 archived slots and bitmap index scan at 1,200. The small rule-window joins used hash joins and sequential scans at 1/10/60 series with 2/5/10 rules per series; the generation-window index was not chosen for these fixture sizes. `EXPLAIN ANALYZE` of a SQL-language function's internal PL/pgSQL statements is not exposed by the outer function-scan plan; timings include database execution and JSON construction, excluding network serialization/transport. Benchmark index use on representative production-sized account distributions before activation.
- A disposable native local Supabase project installed the complete recurrence migration stack selected by the existing harness (which omits the private Broadcast migration). Real GoTrue sessions and PostgREST verified the closed default RPC, temporary disposable-only grant, owner/anonymous denial, skipped-body exclusion with archived original slot retained, rule/current-series relationships during a concurrent rule revision, completed occurrence retention, paused/headless management discoverability, invalid horizon errors, no read mutation, and teardown of only the unique disposable project.
- Migration compatibility was checked against that final recurrence migration stack, not a production manifest/preflight. The existing recurrence lifecycle PostgreSQL/native Supabase evidence was reused by the dedicated harness; no hosted environment was contacted.

## Phase 7B.2 integration prerequisites

1. Keep the new RPC grant closed until independent review and integration acceptance.
2. Map contract version 1 to Phase 7A's recurrence-aware result types; runtime-validate owner, counts, required links, and response contract/horizon. Do not merge independently fetched REST series/rules into this result.
3. Treat the RPC as a single response inside the existing refresh cancellation/deadline scope. It may return an error at the 32-MiB/25-second limits; retain the last known valid state or existing refresh failure behavior, never publish an incomplete set.
4. Preserve TasksStore's latest-refresh token, account/session-generation checks, pending mutation/queue behavior, optimistic edits, tombstones, and snapshot revision merge. Recurrence state must be published/cleared atomically with tasks across refresh and account changes.
5. Add focused store tests for overlapping reads, session switch/logout, pending optimistic edits during response, timeout/abort, RPC failure, invalid contract/count, completed task inclusion, archived slot deduplication, and paused/headless metadata.
6. Once the replacement is integrated and tested, remove only the superseded Phase 7A multi-request orchestration; retain useful models, validation, pure transformations, and focused tests.

## Phase 7B.2 status follow-up

The unmerged [TasksStore snapshot integration report](recurring-tasks-store-snapshot.md) records the completed client source integration. The Phase 7A multi-request working-set orchestration has been removed; reusable models and bounded archive-history pagination remain. The RPC is still disabled by default, production remains task-only, and the database execution grant remains closed. The local measurements above remain the available evidence; authenticated production-like performance and effective statement-timeout behavior still require review before activation.

## Documentation synchronization

This branch synchronizes `documentation/project-context/Current_status.md`, `documentation/project-context/product_roadmap.md`, `documentation/features/recurring-tasks-implementation-plan.md`, and the follow-up status/integration sections of `documentation/verification/recurring-tasks-backend-acceptance.md` and `documentation/verification/recurring-tasks-read-contracts.md`. They identify the new work as unmerged and preserve the original phase baselines. Once the PR merges, refresh the project-context headers/review dates against the resulting `main`. `documentation/project-context/decisions_and_rational.md` remains a dated decision record; this implementation follows its accepted single-coherent-read recommendation and does not reopen it.
