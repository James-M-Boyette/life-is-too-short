# Recurring tasks — Phase 5 inactive bounded reconciliation

December 3, 2026. Branch `codex/recurring-tasks-reconciliation`, based on main `cac9095` after PR #115 merged. Disposable local PostgreSQL/Supabase and synthetic fixtures only. No hosted connection, scheduled job, frontend integration or Broadcast activation.

## Implemented entry points

[The additive migration](../../supabase/migrations/20261203040000_add_recurring_task_reconciliation.sql) installs:

```text
public.catch_up_recurring_tasks(p_slot_limit integer = 100, p_series_limit integer = 32)
recurrence_private.run_reconciliation_batch(p_slot_limit integer = 100, p_series_limit integer = 32)
```

Both return JSON acknowledgements and remain inaccessible to PUBLIC, anon, authenticated and service_role in the committed migration. Catch-up derives the verified owner through the existing auth context bridge; it accepts no owner ID. The private worker needs no user JWT. Both invoke the same private engine. Tests temporarily grant access only inside their owned disposable environments.

The result includes the server cutoff, processed-slot/generated/existing-expiry counts, affected IDs, per-rule next-index progress, transaction budget remaining, selected-series/rule counts, catch_up_required, limit_reached and deadline_reached. Hardening adds blocked_series_count, up to 32 owner-scoped blocked_series_ids, a fixed blocked_reason and blocked_attempt_units; no task content or arbitrary exception text is returned. A retry continues durable progress; it does not replay stale task snapshots. A true catch_up_required after contention is conservative, not proof that every candidate was locked or processed. Unrelated errors abort the entire transaction. A recognized invalid boundary returns an explicit blocked result rather than claiming successful reconciliation of that series.

## Generation and expiry

- Reuse the installed indexed calendar evaluator for daily, weekly/selected weekdays/alternating weeks, monthly and yearly schedules. Resolve nominal dates in the immutable originating IANA timezone. Populate only the selected Planned/Due field; copy series template content/project, append ordering by the existing +1024 convention and preserve other tasks' positions.
- Per-rule private generation_progress stores the next unaccounted required index. Version one reserves the imported slot zero (guaranteed by the current conversion-only series-creation contract); its first automatic index is strictly after generation_from, so years of pre-conversion missing indexes are not invented obligations. Later versions begin at their inclusive generation-window start. Every required intervening slot is inserted or verified present before cursor advancement. Unique slot constraints and series locking prevent duplicates.
- Only active fixed series generate. Generation respects each rule's start, exclusive generation_until, inclusive end date and supported date range. Closed historical windows can finish accounting for their eligible pre-cutover slots; slots outside those windows are not created. Pause/end/resume and rule-editing APIs remain absent.
- A separate expiry path examines pending, unprotected Replace tasks across all series states and originating rule versions. Under series-before-task locks (task IDs sorted), it re-reads the Keep flag and frozen expiry. At expiry <= server cutoff it records Missed, status cancelled, is_done false and completed_at NULL. Effective time is the original expiry; recorded time is actual reconciliation time.
- A delayed generated slot whose own expiry already passed is inserted as Missed atomically, never exposed as a resurrected pending obligation. Final end-date slots have no invented expiry. Keep-policy and sticky Keep tasks stay pending. Current rescheduled dates never change frozen expiry. Completed/Skipped history and completion-based heads are not automatically changed or expanded.

The series coordination revision advances after processed reconciliation, invalidating stale lifecycle actions. Existing Complete/Skip/Reschedule reject expired unprotected work before catch-up, and stale revision tokens fail after it. Accepted Restore semantics and the existing non-rewind successor marker remain unchanged.

## Bounds and fairness

The engine accepts 1–100 slots and 1–32 series per call. Expiring an existing task, generating a slot or accounting for an already-existing required slot consumes one unit. Private transaction-ID accounting additionally enforces **100 total units across repeated calls in the same transaction**; it cannot be reset with a caller-set GUC. An invalid-boundary attempt also consumes budget, including generation work rolled back for that series; returned processed_slots counts only durable work. Rolled-back counters/affected IDs are restored explicitly because PL/pgSQL local variables survive exception subtransactions. Counters contain no account/task data. Up to 100 committed counters older than one day are pruned per call; this is bounded housekeeping, not task-history deletion.

Least-recently-attempted durable series turns provide fairness among finite backlogs. SKIP LOCKED avoids waiting on another lifecycle/worker's series; remaining-work detection includes skipped candidates. At most 32 due rule versions are visited per selected series. A cooperative five-second deadline is checked between work units; partial progress commits only through fully accounted slots. It does not preempt a single SQL statement or database scan. **Callers must also impose a real statement timeout**; the local job harness uses 15 seconds and a two-second lock timeout. Setting statement_timeout inside a running function would not establish that external deadline.

[The local native harness](../../scripts/test-recurring-conversion-supabase.mjs), `--reconciliation`, demonstrates one worker invocation of at most ten independent transactions / 1,000 slots. It stops on remaining-work/deadline/error conditions and never retries a failed transaction automatically. Additional work waits for a later invocation. This cap is intentionally outside the function: a SECURITY DEFINER function cannot commit ten independent transactions itself.

Candidate/remaining-work discovery still evaluates database rows; row budgets are not claims of constant scan cost. Beta-scale query plans and statement deadlines need monitoring before activation. No task/archive retention limit silently truncates historical obligations. A caller receiving only blocked work should stop automatic continuation and report it for review, rather than loop on catch_up_required.

## Invalid-boundary isolation (PR #116 hardening)

The regression first failed against `6e6b556` with `23514 / Recurrence civil date does not exist in its timezone` in the owner call's candidate SELECT, before healthy series could run. The original generation-only rollback test did not protect this global query path.

The amended, still-unapplied Phase 5 migration adds one private boundary classifier and one nullable boundary_blocked_at column to the existing reconciliation_turns table. No historical migration is changed and no repair API/job framework is introduced.

- The classifier invokes the unchanged boundary validator. Only its two explicit `23514` date/timezone validation messages become reserved private SQLSTATE `P7501`. Other check violations, authorization/infrastructure failures, lock/statement timeouts and serialization errors propagate unchanged. There is no catch-all exception handler.
- `rule_next_work` converts only `P7501` into a query-only unresolved-work sentinel. This covers candidate discovery, rule discovery, next-work recomputation and the final remaining-work check. The sentinel is never stored in task dates or finite series hints.
- Selected series first reconcile safely frozen expiry instants under the existing locks. Generation then runs in a per-series exception subtransaction. A recognized failure rolls back all that series's generated rows, generation cursors and last-generated hints; valid frozen-expiry outcomes remain. Original rules, dates, identities and unaccounted slots are not shifted, discarded or marked Completed.
- The private blocked timestamp is durable and owner-associated. Quarantined series are excluded from further generation attempts, so repeated calls cannot starve healthy series. Their frozen pending Replace expiries remain eligible through an independent path that performs no new civil-date resolution. Existing turns/fairness and series-first locking remain in place.
- Blocked markers are included in owner-scoped remaining-work reporting even when no runnable series is selected. `catch_up_required` remains true, with an exact count and bounded ID list. Coordination revisions may advance and frozen obligations may become Missed; generation cursors and reconciled_through never advance past blocked work.
- Quarantine is not an automatic repair or transient cooldown. No engine call clears it. A future separately reviewed repair must resolve the boundary semantics and explicitly release the marker; merely retrying, pausing or ending a series is not reported as successful repair. In the tests, only synthetic invalid fixtures are retired/metadata-cleared to allow independent subsequent scenarios; production repair is not implemented.

Fixtures cover User A's invalid Apia next boundary (with a preexisting durable cursor), an invalid boundary encountered during generation, healthy series for A and B, and paused frozen Replace expiry. Healthy work completes while both invalid series retain their cursors/tasks; repeated worker/owner calls remain explicit and nonduplicating. A separate unrelated `23514` injection demonstrates complete multi-owner transaction rollback. The existing `P0001` injection, stale-action races and lock-timeout tests remain active. A deterministic observed advisory-lock barrier crosses the server's five-second cooperative deadline: the disposable worker function's lock timeout is temporarily extended only for this test, then restored and asserted at two seconds. No production timeout or clock hook is changed.

## Authorization and installation

A dedicated NOLOGIN, NOINHERIT, NOBYPASSRLS recurrence_reconciler owns the two hardened SECURITY DEFINER boundaries (empty search_path, row_security on, UTC, bounded lock waits). Private helpers remain SECURITY INVOKER. The role can read tasks/series/rules for evaluation and ordering, insert fixed occurrences, update only expiry-outcome columns and series coordination/cursor columns, and maintain private progress/turn/budget tables. It cannot change content, current dates, Keep flags, provenance, rules, accounts or physically delete application rows. Explicit RLS limits task UPDATE to expired unprotected pending rows becoming Missed; the guard further preserves all unrelated fields. Its INSERT policy/guard require fixed, owned-series slots within their original windows. API roles have no membership, SET/inherited rights or private-table access.

The existing task guard is replaced additively to recognize this separate actor without treating it as the completion-successor actor. Worker-only helper calls sit behind a separate PL/pgSQL IF block: including them in one SQL boolean expression caused native conversion to fail in an earlier local candidate. Post-install conversion is now explicitly regression-tested, with no extra converter grants. Original migration files are unchanged. Temporary ownership-transfer membership/schema CREATE are revoked before commit. Installation is transactional with bounded lock/statement timeouts.

## Verification

[The PostgreSQL harness](../../scripts/test-recurring-reconciliation.py) composes all Phase 2–4B regressions, then exercises installed Phase 5 functions. Trusted historical fixtures simulate elapsed closed-app time without exposing a caller-supplied production clock. Actual lifecycle/API calls use ordinary owner roles; the test job gets only private entry EXECUTE/schema USAGE, no JWT or direct application-table powers.

Coverage includes calendars, exact <= expiry comparison, DST, selected date fields, historical bootstrap gaps, fixed Keep/sticky rescheduling/Restore, paused/ended/historical rules and overlapping dates, long multi-batch progress, repeated calls within one transaction, fair selection, invalid civil-date isolation and blocked-work reporting, unrelated integrity rollback, injected failure before cursor advance, owner/anonymous/internal access denial, project deletion and Auth cleanup, and one-off behavior.

Concurrency schedules use independent connections and pg_blocking_pids observations, not sleeps:

- Worker first: hold its transaction after reconciliation; Complete/Skip/Restore/Reschedule blocks, then rejects stale revisions after commit.
- Lifecycle first: hold the actual action's series lock; worker skips it and reports remaining work, then later preserves the committed action.
- Both orders run at READ COMMITTED, REPEATABLE READ and SERIALIZABLE. Restored/sticky-protected tasks remain protected; no duplicate successors are introduced.
- Duplicate worker and owner catch-up skip an uncommitted worker's series without reporting completion; after commit, retry preserves unique slot identities.
- Worker/project-delete in both orders preserves tasks in Inbox, clears future template projects and promotes children through the unchanged RPC.

Executed commands (existing NVM Node 24.22.3, pnpm 9.15.9):

```powershell
$node = 'C:/Users/james/AppData/Local/Author Software/nvm/.nodejs/node.exe'
python scripts/test-recurring-reconciliation.py --node $node --report tmp/reconciliation-hardened-final-17-11.json
python scripts/test-recurring-reconciliation.py --node $node --image public.ecr.aws/supabase/postgres:17.6.1.063 --report tmp/reconciliation-hardened-final-17-6.json
& $node scripts/test-recurring-conversion-supabase.mjs --reconciliation
pnpm format:check
& $node --check scripts/test-recurring-conversion-supabase.mjs
```

Final hardening results: **PostgreSQL 17.11 and 17.6 each passed the identical 20 unconditional reconciliation groups plus 10 rescheduling, 13 outcome, 12 conversion and 18 schema groups (73 groups per version)**. There are no skipped groups. The exact same final SQL and Python harness ran on both versions, including the observed lock-timeout and deadline-barrier tests. Native local Supabase acceptance passed on PostgreSQL 17.11 with CLI 2.120.0. Formatting, JavaScript/Python syntax, documentation links, effective-permission assertions and diff checks also passed. The previous **18 versus 17** discrepancy was execution chronology, not PostgreSQL compatibility: the 17.6 result came from the earlier 17-group harness; the unconditional task-lock-timeout group was added before the final 17.11 rerun, without repeating 17.6. Those old counts did not describe equivalent final-source coverage. The current harness has no version-specific test skip. Native local Supabase on PostgreSQL **17.11 / CLI 2.120.0** also tests real authenticated blocked-owner reporting, another owner's healthy catch-up, private-worker quarantine and unchanged cursor/task identities, alongside the existing conversion/rescheduling/outcome/1,000-slot/cleanup acceptance. PostgreSQL fixtures are distinct from native local GoTrue/PostgREST acceptance; neither establishes hosted compatibility or browser acceptance. Application runtime files are unchanged, so Angular tests/builds are not repeated for this database-only phase. Local generated reports/workspaces are ignored.

## Remaining operational gates and eventual scheduling

Independent database/security review is recommended. Future deployment must separately authorize installation, an external statement deadline, cadence, bounded retries/backoff, monitoring and job-principal grants. A minimal trusted scheduler (for example separately reviewed pg_cron) may call the private entry under a NOLOGIN job principal with private-schema USAGE and **only worker-entry EXECUTE**, without executor membership, service-role keys, HTTP secrets or a user JWT. One transaction can process 100 slots; a later approved controller may run up to ten such transactions per invocation. No scheduler, login principal or job is installed here. Owner catch-up can be activated later with the frontend resume/refresh integration, after API/error budgets are reviewed.

A recognized nonexistent civil boundary quarantines generation for that series without blocking unrelated work. Repair semantics and marker release remain a separately reviewed operational requirement; there is no automatic date shift, lost obligation or silent success. Unexpected database errors still fail the full transaction atomically. Database deadlocks, serialization errors, deleted-account/project races and statement timeouts also require bounded external recovery; no deadlock-freedom claim is made. Historical rule/timezone editing, pause/resume policy, receipt retention, monitoring thresholds and growing-history query costs remain later operational work. Production stays API-only; deferred Broadcast is untouched.
