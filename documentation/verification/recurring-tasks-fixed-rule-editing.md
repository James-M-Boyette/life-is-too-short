# Recurring tasks — Phase 6B1 inactive fixed-rule editing

December 3, 2026. Branch `codex/recurring-tasks-fixed-rule-editing`, based on main `ba83f76` after PR #117 merged. Local disposable PostgreSQL/Supabase and synthetic fixtures only. No hosted access, frontend changes, Resume, completion-based editing, scheduler or Broadcast activation.

## Contract and time boundaries

[The additive migration](../../supabase/migrations/20261203060000_add_fixed_recurring_rule_revision.sql) installs the closed RPC:

```text
revise_recurring_rule(p_series_id uuid, p_request_id uuid,
    p_expected_series_revision bigint, p_first_occurrence_date date, p_rule jsonb)
```

Only an owned Active fixed series may be revised. The owner comes from the existing verified auth context bridge; no owner, cutover, version number or rule UUID is client-controlled. After the account/request advisory lock, the function locks the series before its current rule, checks the coordination revision and rejects unresolved private boundary quarantine. The current rule must be unclosed; Paused, Ended and completion-based series are rejected.

The new JSON definition uses the established mode/frequency/interval/weekdays/anchor_date/end_date/date_field/timezone/unfinished_policy keys. Mode must be fixed. Frequency is day/week/month/year; interval is an integral positive PostgreSQL integer. Weekly weekdays are bounded, sorted and unique; missing weekly selection uses the anchor's weekday. Planned/Due and Replace/Keep remain explicit. Unknown keys, incompatible dates, invalid zones, nonexistent civil dates and empty/end-exhausted definitions fail; dates are never silently moved.

anchor_date is optional and defaults to the requested first date. An explicit anchor may precede it, preserving month-end/leap/alternating-week lineage. A bounded binary search using the installed fixed-slot evaluator verifies that the first date is exactly an eligible slot. For example, anchor January 31 / first February 29 retains March 31 rather than restarting on the 29th. Both anchor and first date must exist in their IANA zone. The first date's resolved activation must be strictly after the post-lock server cutoff. This future check occurs only for a new action, so a valid receipt retry does not fail merely because time has advanced.

- An already-open old window closes exactly at the authoritative server cutover.
- If a prior edit's current window has not opened yet, it closes empty at generation_from, matching Phase 6A's constraint-safe behavior. Its immutable start is never moved backward just to close it at an earlier time.
- The new rule's generation_from is the requested first activation, not an earlier eligible anchor slot. It may therefore leave an intentional gap after cutover. Its version is max(version_no)+1 under the series lock, with a server UUID and the same series identity.
- The series pointer, coordination revision, updated_at and authoritative next-work hint update atomically. New per-rule progress is lazy: first_required_index begins at the requested window start, which can be nonzero with a retained anchor. No new cursor skips an eligible slot inside that window.

These choices permit multiple edits before the first occurrence without opening/reopening old windows or generating unwanted earlier dates. Already-closed current windows are rejected rather than overwritten. All historical rules remain immutable except their one permitted closure.

## Preserved history, cursors and quarantine

No task INSERT/UPDATE/DELETE occurs in the operation. Task UUIDs, title/Markdown content, projects, positions, current Planned/Due/due_at fields, frozen original dates/expiry, outcomes, sticky Keep and lineage remain unchanged. Existing future materialization is not removed even if it now lies outside a closed window. Different rule versions can retain tasks on the same nominal date.

Existing generation_progress rows and last-generated/reconciled hints are not rewritten. The new next_work_at is evaluated against all still-eligible old windows, saved expiry instants and the new window. Thus unaccounted pre-cutover work remains discoverable; reconciliation still handles old Replace expiry while generating the new schedule independently. Existing +1024 insertion ordering remains owned by the worker and is not changed here.

The migration also replaces two existing private discovery helpers additively: first_required_index and rule_next_work exclude dates definitely beyond a closed window **before** resolving their civil boundary. Same-calendar-date cases still compare actual instants, preserving folded-midnight behavior. This prevents an out-of-window skipped civil date from falsely quarantining the new schedule. It does not suppress an invalid boundary inside an eligible historical window. Tests cover closed Apia windows with and without a durable cursor; historical source migrations are unchanged.

An existing boundary_blocked_at marker causes 55000 / RECURRENCE_BOUNDARY_BLOCKED, with no rule/task/progress/diagnostic writes. A previously undiagnosed invalid eligible historical boundary encountered while computing the new hint causes catch-up-required conflict and complete rollback; it does not become an implicit repair. Editing cannot clear quarantine. Separate repair/release semantics remain required.

## Authorization and atomic acknowledgements

A separate NOLOGIN, NOINHERIT, NOBYPASSRLS recurrence_rule_editor gives a narrower boundary than extending the task-writing outcome executor. It has owner-scoped series/rule reads; UPDATE only on the pointer/revision/hint/timestamp and one-time rule closure; INSERT only on the rule/receipt columns actually used; and narrowly selected task-expiry/progress/blocked columns for hint evaluation. It cannot read task titles/descriptions, mutate tasks, change series state, update immutable schedule fields, alter cursors or clear diagnostics. It receives the existing pure calendar helpers and verified owner bridge, not managed Auth schema privileges or worker execution.

The public SECURITY DEFINER wrapper has empty search_path, row_security on, UTC and a five-second lock timeout. Private normalization/mutation helpers are SECURITY INVOKER. Temporary owner-transfer membership/schema CREATE are revoked before commit. API roles have neither SET/inherited editor rights nor committed EXECUTE on the new RPC/helpers. Tests activate only disposable local copies. The historical guards, RLS and dedicated worker/outcome/conversion roles remain intact.

Canonical receipts share the existing account/request namespace. Dates, defaults and weekday ordering normalize before comparison. The receipt records the server-created applied_rule_id and cutover_at beside canonical input; clients cannot supply these keys. Retry returns that immutable effect's rule ID/version/applied revision, with current state/pointer/series revision and refresh_required, never a saved whole-task/series snapshot. Changed canonical parameters or another operation with the same ID fail. Stale distinct requests fail rather than create another version. A failure after old closure, new rule insertion or pointer update rolls back the entire edit and receipt together.

## Verification

[The PostgreSQL harness](../../scripts/test-recurring-fixed-rule-editing.py) composes the 87 Phase 2–6A groups before installing this additive migration, then tests its actual installed functions. Post-install checks cover the changed discovery helpers, worker catch-up/overlap, privilege boundaries and mutation atomicity. Historical synthetic fixtures model elapsed time without exposing a production clock override. Already-materialized future rows are explicit trusted fixtures, not a newly implemented early-materialization API.

Coverage includes Friday→Thursday, all frequencies/intervals/weekday selection, retained month/leap anchors, inclusive ends, Planned/Due and policy changes, timezone/civil-date rejection, ordered multi-edit versions, replay after further edits, complete task/history/cursor snapshots, pre-cutover catch-up, same-date distinct identities, inactive/mode/quarantine/owner denial, and injected failure at new-rule INSERT and receipt INSERT. A test's random-UUID ordering assumption was corrected to inspect the imported task by identity; the outcome assertion was preserved.

Independent connections and pg_blocking_pids observations establish edit/edit, edit/Pause/End, edit/Complete/Skip/Restore/Reschedule and edit/worker schedules in both orders at READ COMMITTED, REPEATABLE READ and SERIALIZABLE. Contending revision-changing operations conflict; a reschedule alone intentionally does not change the series revision, so reschedule-first plus edit can both commit without overwriting the task. Stronger isolation can still require transaction retry. Project deletion races run in both observed lock orders at READ COMMITTED, preserving child promotion/Inbox/template semantics; Auth cleanup and one-off CRUD remain tested. There are no timing sleeps or automatic retry loops.

[Native local Supabase acceptance](../../scripts/test-recurring-conversion-supabase.mjs), `--rule-editing`, applies exact final SQL bytes in a new isolated stack, excluding #75. Real GoTrue/PostgREST sessions verify cutover, retained-anchor first index, canonical receipts, direct/foreign/anonymous denial, preserved tasks and quarantine. All previous native recurrence modes and cleanup remain included.

```powershell
$node = 'C:/Users/james/AppData/Local/Author Software/nvm/.nodejs/node.exe'
python scripts/test-recurring-fixed-rule-editing.py --node $node --report tmp/fixed-rule-editing-final-17-11.json
python scripts/test-recurring-fixed-rule-editing.py --node $node --image public.ecr.aws/supabase/postgres:17.6.1.063 --report tmp/fixed-rule-editing-final-reviewed-17-6.json
& $node scripts/test-recurring-conversion-supabase.mjs --rule-editing
pnpm format:check
& $node --check scripts/test-recurring-conversion-supabase.mjs
```

**Final results:** PostgreSQL **17.11 and 17.6 each passed the identical 11 fixed-rule editing groups plus 14 series-state, 20 reconciliation, 10 rescheduling, 13 outcome, 12 conversion and 18 schema groups — 98 groups per version, no skips**. Native local Supabase **PostgreSQL 17.11 / CLI 2.120.0** passed the full `--rule-editing` acceptance mode using the final column-level grants, including retained anchors, real owner sessions, quarantine denial, all prior native modes and cleanup. Formatting, JavaScript/Python syntax, documentation links, effective-permission assertions and diff checks passed. Runtime uses the existing NVM Node 24.22.3, pnpm 9.15.9 and CLI 2.120.0; no upgrades or persistent PATH changes. Generated stacks/reports are ignored. Angular runtime files are unchanged, so Angular tests/builds and browser/device checks are not repeated for this database-only phase. No hosted compatibility or deployment readiness is claimed.

## Remaining dependencies

Completion-based editing needs its own pending-head/anchor/applicability design; mode switching is not added. Resume must create a separately authorized new window/head, preserve paused-period semantics and never reopen Ended or erase advancement markers. Invalid historical obligations need an explicit repair/release decision; a new rule is not permission to discard them. Future UI must explain retained outstanding/future tasks and possible same-date overlap, honor session ownership, use the receipt on uncertain network outcomes and fetch authoritative rows.

Receipt retention, account abuse limits, growing rule-history scan costs, external statement deadlines, timezone-catalog/platform upgrade compatibility and activation remain separately reviewed operational requirements. There is no cron, frontend integration, general materialization or deployment in this phase. Independent database/security review is recommended before any hosted installation. Production API-only synchronization and deferred Broadcast remain unchanged.
