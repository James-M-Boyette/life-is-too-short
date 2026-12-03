# Recurring tasks — Phase 4A inactive outcomes

December 3, 2026. Branch `codex/recurring-tasks-outcomes`, based on main `bd77277` after Phase 3 merged in PR #113. Local disposable verification only. No hosted requests, UI, worker, rule-editing API, general materialization, Broadcast activation or deployment.

## Implemented contract

[20261203020000_add_recurring_task_outcomes.sql](../../supabase/migrations/20261203020000_add_recurring_task_outcomes.sql) adds three closed RPCs:

```text
complete_recurring_occurrence(p_task_id uuid, p_request_id uuid,
    p_expected_task_revision bigint, p_expected_series_revision bigint)
skip_recurring_occurrence(same arguments)
restore_recurring_occurrence(same arguments)
```

They derive ownership through the existing private `auth.uid()` context bridge, validate the task and series revisions, and use account/request-scoped durable receipts. No owner, completion date, successor identity, historical schedule or privileged flag comes from a caller.

- Complete changes only the requested pending occurrence, using the unchanged `set_task_completed_at` trigger. Its persisted `completed_at`, converted to the current applicable rule's timezone, is the completion-based date origin. Fixed completion creates no successor and changes no rule, frozen boundary or fixed scheduling hint.
- Skip records Skipped with is_done false, status cancelled and completed_at NULL. Fixed skip creates no task. Completion skip advances from the prior **original nominal date**, retaining its calendar anchor; overdue successors remain pending/actionable, with no invented intermediate history.
- Restore accepts only Completed and reopens the same UUID with completed_at cleared through the existing trigger. Successors, current head, other outcomes, rule versions and schedule hints remain unchanged. An expired fixed Replace occurrence receives its own Keep override while retaining the frozen original expiry. The series coordination revision advances; that is not a schedule revision.

Completion-based advancement creates at most one owned successor under the locked series's current applicable rule, with server-generated UUID/index and the series template content/project. Only that rule's Planned/Due field is populated; companion dates are not copied. Positions append within the account/project and effective-date groups without renumbering existing tasks. New successor materialization is exclusively a completion/skip consequence; no general projection/materialization entry point exists.

An inactive series or exhausted inclusive end/date range creates no successor. Future pause/end/resume APIs remain out of scope; resume will need an explicit restart design, not rewinding a completed head. A current-rule pointer outside its generation window fails with `55000 / RECURRENCE_RULE_NOT_APPLICABLE` rather than generating against an inapplicable rule. Future rule editing must preserve compatible pending-head calendar anchors, particularly across frequency/timezone changes; those editing semantics are not implemented by this phase.

## Durable non-rewind marker

Nullable `tasks.recurrence_advanced_at` records that a completion-based obligation's advancement has been **handled**, including cases where an end date/inactive series produced no successor. It is not a claim that a successor exists or a new historical completion timestamp. Once nonnull, it cannot be changed or cleared by the guard; one-off tasks must keep it NULL. Direct API mutation is denied.

The marker is written atomically with the outcome/head/receipt. Restoration retains it; restoring a legacy completed row without a marker sets it once to prevent restarting a previously resolved obligation. Existing immutable predecessor links and unique successor indexes remain in force. No historical backfill or existing outcome is rewritten during installation.

Tests specifically exhaust an end date, restore, install a test-only later rule with an extended end, then re-complete: there is still no new successor and the series is not restarted. Without a durable no-successor marker, checking only for an existing child would miss this case.

## Expiry and date authority

After locking, a server cutoff is compared to the fixed Replace boundary. At **or after** expiry, pending Complete and Skip fail atomically with SQLSTATE `55000` and message prefix `RECURRENCE_CATCH_UP_REQUIRED`. No outcome, timestamp, revision, receipt or task is changed. The RPC does not label the row Missed, fabricate a completion or generate fixed future work. An existing Keep override exempts that occurrence.

The shared private expiry predicate is tested immediately before, exactly at and immediately after a boundary. Actual expired RPCs are tested separately. The completion-date helper matches all 11 Phase 1 completion goldens, including month-end recovery, leap years, inclusive ends and timezone-derived completion dates. The normal RPC tests verify the unchanged trigger's timestamp feeds successor calculation; historical month/leap anchors are additionally exercised through real chained Skip RPCs. No production test clock or editable session bypass is introduced.

The authoritative completion timestamp remains the existing trigger's `statement_timestamp()`, not commit time or a client click. The expiry decision separately uses `clock_timestamp()` after the row locks; starting a request before expiry does not allow it to bypass a boundary crossed while waiting.

Nonexistent successor civil dates are rejected through the existing boundary resolver, rolling back the entire outcome. For example, skipping December 29, 2011 in Pacific/Apia cannot silently discard the missing December 30 obligation. The user will need a separately designed schedule/reschedule remedy; no automatic retry or silent date shift is implemented.

## Authorization model

The conversion role is unchanged. New `recurrence_outcome_executor` is NOLOGIN, NOINHERIT, NOSUPERUSER, NOBYPASSRLS, NOCREATEROLE, NOCREATEDB and NOREPLICATION. It owns only the three hardened SECURITY DEFINER wrappers (empty search_path, row_security on, UTC and a 5-second lock timeout). Their shared private implementation and date/expiry helpers are SECURITY INVOKER. The existing narrow `request_owner()` context bridge is reused without managed Auth grant changes.

The executor receives owner-RLS SELECT, lifecycle-column UPDATE on **linked tasks only**, successor INSERT with a mandatory predecessor, and selected coordination-column UPDATE on owned series. It cannot DELETE/TRUNCATE tasks, edit titles/owners/provenance, convert an ordinary task, edit rules or insert series. Template copying requires SELECT; it conveys no ability to rewrite other accounts' rows. Receipts allow owner-scoped SELECT/INSERT only. API roles have neither executor SET/inherited membership nor private helper EXECUTE.

The existing task guard is replaced additively to recognize that actor for linked outcome updates and successor construction, while preserving historical identity/date/expiry/lineage immutability. Marker writes are separately protected. One-off RLS/CRUD and the original completion trigger are untouched. Auth-owner cascades may still remove the owned history; ordinary physical recurring-task deletion remains denied.

Installation follows the tested non-superuser ownership-transfer pattern. Temporary SET-only/non-inherited membership and public-schema CREATE are revoked before COMMIT; creator ADMIN-only membership may remain without SET/inherited rights. Helper-role future object defaults are restrictive. **Committed client EXECUTE is revoked for all three wrappers, including service_role.** No partially implemented API is activated.

## Transaction/concurrency policy

1. Validate owner, operation, request ID and positive expected revisions.
2. Serialize the account/request ID using the same transaction advisory-lock convention as conversion. Receipt replay precedes revision/state checks; changed parameters or a different operation under an existing ID fail `22023`.
3. Discover the immutable series association without locking the task. Lock the series **first**, then the owned task, re-read versions/state and check expiry.
4. Apply the outcome, optional single successor, head/cursor updates, a real series revision increment and receipt in one transaction. Any failure aborts everything; no exception-swallowing or automatic write retry.

Replies contain stable IDs, the original affected-ID acknowledgement, applied/current revisions and `refresh_required=true`, not old whole-task snapshots. Same-request retry after an uncertain response returns the committed acknowledgement and current revisions. Future clients must preserve original parameters for retry, read authoritative data and retain TasksStore's session/mutation safeguards. A stale reply is not permission to reopen or overwrite newer state.

Different requests based on the same revisions serialize: one wins, the other gets `40001`. REPEATABLE READ/SERIALIZABLE may also produce serialization failures. Deadlocks remain possible with project deletion/Auth cleanup and other lock paths; PostgreSQL rollback and deliberate state-aware retry are required. The tests do not claim deadlock freedom or implement a new mutation queue.

## Executed verification

| Check | Result |
| --- | --- |
| [PostgreSQL outcome suite](../../scripts/test-recurring-outcomes.py), 17.11 | 13 outcome groups + 12 conversion groups + 18 schema groups passed. |
| Same suite, PostgreSQL 17.6 | 13 outcome groups + 12 conversion groups + 18 schema groups passed. |
| [Real local Supabase smoke](../../scripts/test-recurring-conversion-supabase.mjs) `--outcomes`, 17.11 | Closed installation; real GoTrue/PostgREST Complete, Skip, Restore/re-complete; exactly retained successors; cross-owner/direct-marker denial; native Auth cascade cleanup passed. Owned local stack removed. |
| Existing privilege/hierarchy suite | 28 baseline + 30 candidate groups passed; its regenerated historical JSON is excluded. |
| Existing date-engine comparison | 46 shared TypeScript/native PostgreSQL comparisons passed under three host timezones. |
| Source review | Python/Node syntax, formatting, local links and git diff --check. No application files changed, so Angular builds/full UI tests and physical-device acceptance are not claimed. |

Independent connections and observed `pg_blocking_pids` establish Complete/Complete, Complete/Skip in both orders, Restore/Complete in both orders, at READ COMMITTED, REPEATABLE READ and SERIALIZABLE. A separate same-request race returns one acknowledgement. No arbitrary sleeps determine these races. A test-only failing successor trigger proves rollback of the completed task, advancement marker, series revision/head and receipt, followed by a successful retry. Cross-account and same-session UID switching tests verify ownership is not cached across actions.

The suite also verifies fixed early/current/Keep completion, fixed skip, late completion-based advancement, retained month/leap skip chains, successor-preserving restoration/re-completion, current-rule/date-field adoption, end exhaustion, stale revisions, expiry conflicts, one-off completion/restoration, project deletion and account cascades. SQL helpers use the existing shared TypeScript fixtures rather than inventing separate expectations.

```powershell
python scripts/test-recurring-outcomes.py --node 'C:/Users/james/AppData/Local/Author Software/nvm/.nodejs/node.exe' --report tmp/recurring-outcomes-17-11.json
python scripts/test-recurring-outcomes.py --image public.ecr.aws/supabase/postgres:17.6.1.063 --node 'C:/Users/james/AppData/Local/Author Software/nvm/.nodejs/node.exe' --report tmp/recurring-outcomes-17-6.json
& 'C:/Users/james/AppData/Local/Author Software/nvm/.nodejs/node.exe' scripts/test-recurring-conversion-supabase.mjs --outcomes
python scripts/test-database-privileges.py
```

Resources are new disposable Docker databases/stacks only, with synthetic accounts/tasks; existing development databases/volumes and credentials are untouched. Native-service smoke reuses Phase 3's unlinked isolated workspace, local endpoint guards, bounded HTTP calls, secret-safe output and owned-stack cleanup. All local migration packages exclude deferred #75. Existing migration files and Angular API-only configuration are unchanged.

## Remaining gates and later UX

This phase is **not ready for hosted activation**. Fixed expired work needs a bounded, authorized reconciliation path; a read-only refresh alone cannot resolve `RECURRENCE_CATCH_UP_REQUIRED`. Working-set/archive filtering, projected materialization, occurrence rescheduling, rule editing, pause/end/resume, quotas, receipt retention and UI integration remain later phases. Current series/rule invariants must be carried into those operations, including not rewinding a handled head.

After a confirmed successful Restore, later UI must show a dismissible information pop-up:

> Recurring task restored. You've reopened this occurrence. Your future recurring tasks and repeating schedule haven't changed.

It is not a pre-restoration confirmation, does not apply to one-off restoration, and introduces no notification-preferences system here. Receipt replays must not blindly apply an old task snapshot or manufacture repeated local mutations.

Future activation requires a separate reviewed migration granting only intended wrapper EXECUTE under temporary SET to `recurrence_outcome_executor`, revoking temporary membership before commit, as in the [Phase 3 ownership pattern](recurring-tasks-conversion.md#inactive-release-boundary-and-remaining-work). API/private-schema access, role membership and direct recurrence DML must stay denied. Rollback disables entry-point grants and preserves data, markers and history; do not clear a marker or drop rows to restart a series. Independent database/security review and separately authorized hosted compatibility/lock-impact checks remain necessary. Production stays API-only and Broadcast remains deferred.
