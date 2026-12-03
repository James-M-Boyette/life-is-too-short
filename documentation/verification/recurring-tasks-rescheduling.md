# Recurring tasks — Phase 4B inactive occurrence rescheduling

December 3, 2026. Branch `codex/recurring-tasks-rescheduling`, based on main `69443df` after Phase 4A merged in PR #114. Verification used disposable local databases and synthetic accounts only. No hosted access, frontend changes, Broadcast activation or deployment.

## Contract and preserved state

[The additive migration](../../supabase/migrations/20261203030000_add_recurring_task_rescheduling.sql) installs the closed RPC:

```text
reschedule_recurring_occurrence(p_task_id uuid, p_request_id uuid,
    p_expected_task_revision bigint, p_expected_series_revision bigint,
    p_field text, p_date date, p_keep_outstanding boolean) returns jsonb
```

Only an owned pending recurring occurrence is eligible. The selected current Planned or Due field changes; the companion field is not in the UPDATE target list. UUID, content, project, order, due_at, outcome, series/rule/slot identity and all original dates/instants remain intact. Existing triggers maintain updated_at and the task recurrence revision. Explicit confirmation can additionally set the occurrence-only Keep override; subsequent false flags never remove it.

No series row, rule, head, cursor, generation hint or other occurrence is written. In particular, the series generation revision and updated_at remain unchanged. The receipt's applied_revision records the inspected series revision; responses also return current task/series revisions and identities, with refresh_required, rather than replaying an old task snapshot. Replaying a receipt after another edit or completion does not reapply dates or reopen history.

Date validation uses the originating rule's timezone, not a newer rule's timezone. Unsupported dates, infinities and nonexistent civil dates fail atomically. Current dates remain separate from immutable nominal schedule dates: Skip advances from the original nominal date and retained anchor; Complete advances from actual completed_at. Rescheduling itself never generates or recalculates a successor.

## Replace boundary and clearing

The original expiry is exclusive. Moving either selected date to or beyond its frozen expiry date/instant requires explicit Keep confirmation unless the task is already protected. The comparison uses both the frozen local date and resolved instant. An unprotected occurrence already expired at the post-lock server cutoff fails with `55000 / RECURRENCE_CATCH_UP_REQUIRED`, even when confirmation is supplied; this phase does not reconcile it as Missed.

The existing scheduler emits a nullable date for Clear. Supported database semantics are:

| Request | Behavior |
| --- | --- |
| Clear the controlling field of Replace with a frozen expiry | Require explicit Keep or an existing override. |
| Clear its companion field | Allowed while pending and unexpired; original obligation remains. |
| Clear a Keep-policy or completion-based occurrence | Allowed; nominal history and advancement basis remain. |
| Clear a final Replace occurrence without an expiry | Allowed without Keep confirmation. |
| Supply Keep confirmation for a non-Replace occurrence | Reject as inapplicable. |

Clearing does not cancel an occurrence or series. No UI integration or confirmation dialog is added here. Future UI must distinguish confirmation-required, catch-up-required and ordinary validation errors.

The future reconciliation worker must lock the series before the task and re-read each task's Keep flag and frozen expiry. A protected occurrence stays pending/actionable while the fixed series continues. It must not infer expiry from a rescheduled current date, remove an override, or assume that a date/Keep change increments the series generation revision. Worker implementation remains a separate phase.

## Security, concurrency and rollback

The private implementation is VOLATILE SECURITY INVOKER with an empty search_path. The public SECURITY DEFINER wrapper reuses the existing restricted recurrence_outcome_executor, with row_security enabled, empty search_path and bounded lock timeout. Its only new table privileges are UPDATE on planned_date and due_date. The conversion executor is unchanged. Temporary ownership-transfer membership and public-schema CREATE are revoked before commit. PUBLIC, anon, authenticated and service_role have no committed EXECUTE on the new entry points.

Ownership comes from the established verified auth context bridge. Account/request advisory locking serializes durable receipts; series-before-task row locking and expected task/series revisions serialize lifecycle changes. Concurrent stale actions fail rather than overwrite committed work. READ COMMITTED, REPEATABLE READ and SERIALIZABLE races were tested using independent connections and observable lock waits, without timing sleeps. A failure inserting the receipt rolls back the selected date, Keep flag and revision together.

## Executed verification

- [PostgreSQL harness](../../scripts/test-recurring-rescheduling.py): passed on disposable PostgreSQL **17.11** and **17.6**, each running **10 rescheduling groups plus 13 outcome, 12 conversion and 18 schema regression groups**.
- [Native Supabase harness](../../scripts/test-recurring-conversion-supabase.mjs), `--rescheduling`: passed using CLI **2.120.0**, PostgreSQL **17.11**, actual GoTrue sessions, PostgREST and unchanged checked-in migration bytes. Test-only EXECUTE grants were confined to the disposable stack. Its synthetic data and stack were removed.
- Coverage includes Planned/Due preservation, exact/beyond expiry, sticky Keep, supported clearing, expired conflicts, terminal-history rejection, cross-account/anonymous denial, raw-write denial, stale tokens, duplicate/conflicting receipts, rollback, completion/skip calendar bases, independent successors, one-off CRUD/scheduling, delete_project and Auth cascade cleanup.
- Concurrent Reschedule versus Complete/Skip/Restore ran in both lock orders at all three isolation levels; duplicate rescheduling applied one revision and receipt.

Commands (Node 24.22.3 from the existing NVM installation):

```powershell
$node = 'C:/Users/james/AppData/Local/Author Software/nvm/.nodejs/node.exe'
python scripts/test-recurring-rescheduling.py --node $node
python scripts/test-recurring-rescheduling.py --node $node --image public.ecr.aws/supabase/postgres:17.6.1.063
& $node scripts/test-recurring-conversion-supabase.mjs --rescheduling
```

The composed PostgreSQL harness closes idle connections retained by completed prerequisite suites before opening its own race connections; it does not increase database connection limits. Native API schema readiness uses bounded observable polling. Angular runtime code is unchanged, so application tests/builds and browser checks were not repeated for this database-only phase. Syntax, source-format and diff checks are recorded with the completion report.

## Remaining gates

Independent database/security review is recommended before any deployment. Hosted installation, client activation, UI confirmation/clearing behavior and worker integration are not verified or authorized. Automatic Missed reconciliation, rule edits, pause/end/resume and fixed future materialization remain unimplemented. Existing API-only synchronization and deferred Broadcast status are unchanged. These tests establish local database behavior, not hosted or physical-device acceptance.
