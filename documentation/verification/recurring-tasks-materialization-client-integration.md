# Recurring tasks — exact-slot materialization client integration, Phase 7E.2

December 8, 2026. Continued from `0933c49` on `codex/recurring-tasks-exact-slot-materialization`. The separate `codex/task-priorities` worktree was not modified. Backend corrections were committed separately as `9600304`; client integration and this report are committed in the follow-up Phase 7E.2 commit. No hosted database, production grant, deployment, UI, worker, or Broadcast change was made.

## Result

TasksStore now exposes `materializeRecurringOccurrence(projection)` and `retryRecurringOccurrenceMaterialization(seriesId, ruleId, slotIndex)`. New intentions must still be present in the current owner-scoped, coherent fixed projection evaluation after the coordinator's preflight refresh. Retry is explicit and uses the stored natural slot identity, request UUID, and expected series revision even when a newer snapshot no longer projects that slot.

The operation calls only the established `ensure_recurring_occurrence` RPC. The adapter sends `p_series_id`, `p_rule_id`, `p_slot_index`, `p_request_id`, and `p_expected_series_revision`; it does not send an owner, task UUID, date, timezone boundary, or expiry. Receipt validation is in [recurrence-materialization.queries.ts](../../src/app/features/tasks/recurrence/recurrence-materialization.queries.ts#L44), with request/result/error contracts in [recurrence-materialization.model.ts](../../src/app/features/tasks/recurrence/recurrence-materialization.model.ts).

`resolution` remains the original `created` or `existing_slot` result. `receipt_replayed` independently indicates replay. A new creation must acknowledge exactly one generation-revision increment and the initial pending task revision/outcome. An existing-slot response may succeed with a stale expected series revision; replay retains its original applied revision while allowing current series/task state to have advanced. The adapter treats recognized SQL rejections, including quarantine (`55000`), as definitive; malformed receipts and transport failures remain uncertain.

## Coordination and publication

The new pending request type joins the existing `RecurringTaskOperations` registry. Slot requests use the canonical `[seriesId, ruleId, slotIndex]` tuple namespace and share the coordinator's duplicate-intention ownership, explicit retry registry, per-series guard, receipt acknowledgement/recovery, and operation-owned publication retirement. The coordinator accepts a request-key override but continues to guard on the series. Guard acquisition precedes request creation and RPC dispatch. Duplicate calls share the same receipt result; a lifecycle action on the same series is rejected while materialization is active. No task mutation queue is keyed with a projected identity.

TasksStore validates the slot against `fixedOccurrenceProjections` derived from the accepted server snapshot, then passes the request through the existing coherent receipt refresh and affected-task protection. It never appends a fabricated optimistic task. The result returns the canonical database task UUID, validated receipt, `published: true` after an operation-owned coherent publication, and `actionable` only when that accepted snapshot contains the matching pending occurrence. A completed, missed, skipped, or bounded-out task body is not reopened or reported actionable. Accepted materialized slot metadata suppresses the projection through the existing evaluator.

This path remains disabled unless recurrence reads are explicitly enabled and synchronization is API-only. Production remains task-only. A definitive error retires the fresh request; an uncertain result or failed/superseded publication retains the original request for explicit replay. Independent refreshes do not retire unresolved request identities.

## Backend corrections

The backend correction is additive to the unmerged Phase 7E.1 migration candidate. The materializer has only column-level SELECT on `reconciliation_turns`, with an owner-scoped RLS read policy; it receives no mutation or repair privilege. Fresh creation checks `boundary_blocked_at` and returns `RECURRENCE_BOUNDARY_REPAIR_REQUIRED` (`55000`). The receipt lookup remains first and the existing-slot natural-identity path remains before the quarantine check, so replay and canonical identity resolution do not create a new obligation or depend on repair access. See the [migration grants/policies and execution order](../../supabase/migrations/20261208000000_add_exact_recurring_occurrence_materialization.sql#L30) and [fresh-creation check](../../supabase/migrations/20261208000000_add_exact_recurring_occurrence_materialization.sql#L130).

Existing-slot validation still checks the natural slot date, calendar anchor, policy, and absence of incompatible lineage. It no longer re-resolves `original_available_at` with current timezone data. That value and all other frozen provenance remain unchanged; fresh creation continues to resolve and validate its own current boundary.

The Phase 7E.1 migration is still an unmerged candidate, so editing it in place followed the repository's fresh-stack migration harness convention. A disposable database that already installed the earlier candidate must be recreated before rerunning the selected migration stack; its migration checksum is not edited in place inside a persistent installed database. The native harness uses a unique local Supabase project and a temporary test-only grant that is removed with that project. No hosted grant or schema was changed.

## Verification

- Disposable PostgreSQL 17.11 materialization harness: **15 acceptance groups passed**, including narrow role privilege checks, receipt replay and existing-slot identity under quarantine, fresh-slot quarantine denial, a boundary-drift probe that makes `resolve_boundary` fail if existing-slot lookup recomputes it, Due-field materialization, concurrency, timeout, rollback/retry, and cleanup.
- Native local Supabase/PostgREST harness: **passed** on PostgreSQL 17.11 with real synthetic GoTrue sessions. It installed the selected migration chain on a uniquely named disposable project, confirmed default RPC denial before the temporary local grant, then verified creation/replay, quarantine denial plus existing/replay resolution, Due-field materialization, owner isolation, anonymous denial, and teardown. An initial run found that the added disposable Due fixture needed an explicit transaction around its deferred series/rule relationship; the fixture was corrected and the complete rerun passed.
- Focused Angular suites: **287 tests passed across 5 files**, including the final retry-retention and stale-read regressions.
- Full Angular suite: **797 passed, 2 skipped** across 40 passing and 2 skipped files. The skips are the existing opt-in local Supabase tests. Existing ReactiveForms disabled-control warnings were emitted by unrelated component tests.
- Formatting check: `prettier --check 'src/**/*.{ts,html,scss,css}'` passed using the repository-pinned Prettier installation.
- Production build: `ng build --configuration production` passed. Existing style-budget warnings remain for TaskRow (7.25 kB against the 4 kB warning budget) and AppSidebar (4.31 kB against 4 kB); budgets were not changed.
- `git diff --check`: passed.

Focused client coverage includes strict RPC parameters and response validation, created/existing/replayed revision semantics, uncertain retry with stable parameters after projection disappearance and an independent refresh, canonical publication without duplicate rows, archived non-actionability, duplicate coalescing, lifecycle guard conflict, stale projection rejection, default-off/API-only configuration, session loss, and older refresh supersession.

## Remaining limits and release gates

- RPC execution remains closed to `anon`, `authenticated`, `service_role`, and `PUBLIC` in the migration. The native harness's temporary authenticated grant is confined to its disposable local project. No client activation in production or hosted schema inspection occurred.
- Recurrence remains disabled by default and requires API-only synchronization. No recurrence UI, projected-card interaction, or follow-on lifecycle operation is included.
- Retain the existing pre-release gates: hosted migration/security review; effective server-side timeout and API/proxy behavior; response/output/resource budgets; authenticated performance measurements; timezone database compatibility between PostgreSQL and client runtime; management-page transfer cost; and separate browser/UI acceptance.
- Arbitrary series targeting beyond the bounded management page, archived-history presentation, worker/job installation, Broadcast, and hosted grants remain separate work.

The [current status](../project-context/Current_status.md), [product roadmap](../project-context/product_roadmap.md), and [recurring-task implementation plan](../features/recurring-tasks-implementation-plan.md) now point to this review branch and report. No settled product decision or approved UI specification was changed.
