# Recurring tasks — Phase 6A inactive series state operations

December 3, 2026. Branch `codex/recurring-tasks-series-state`, based on main `4d2e129` after PR #116 merged. Disposable local PostgreSQL/Supabase only. No hosted requests, client activation, Resume, rule revisions, Angular changes, scheduler or Broadcast work.

## Contract and transition policy

[The additive migration](../../supabase/migrations/20261203050000_add_recurring_series_state.sql) adds:

```text
pause_recurring_series(p_series_id uuid, p_request_id uuid, p_expected_series_revision bigint)
end_recurring_series(p_series_id uuid, p_request_id uuid, p_expected_series_revision bigint)
```

Each derives the owner from the existing verified auth context bridge, takes the shared owner/request advisory lock, checks its durable receipt, and locks the owned series before the current rule. Neither locks or writes task rows. No caller-provided owner, cutoff, rule definition or new task identity is accepted.

| Current state | Pause | End |
| --- | --- | --- |
| Active | Paused; increment coordination revision once. | Ended; increment coordination revision once. |
| Paused | Revision-checked no-op; record acknowledgement. | Ended; increment coordination revision once. |
| Ended | Reject with 23514. | Revision-checked no-op; record acknowledgement. |

A real transition closes the current rule only when generation_until is NULL. Its closure is the post-series-lock server cutoff, or generation_from if that window has not opened yet (an empty interval). This satisfies the existing generation_until >= generation_from constraint without moving the immutable start. Already-closed current/historical windows are never reopened or overwritten. The existing immutable-rule guard is unchanged. A small new UPDATE-of-state guard also prevents Ended → any different state, including privileged SQL, so End is terminal independently of public Pause handling. There is no Resume operation.

The series's next_work_at hint becomes the earliest outstanding, unprotected frozen Replace expiry, not a future generation boundary. This uses saved instants, without evaluating a quarantined civil-date boundary. The operation does not touch current-rule pointers, advancing heads, last-generated hints, per-rule progress, reconciled_through or private blocked diagnostics.

## Receipts and errors

Taskless pause/end receipts use the existing table and shared account/request namespace. Same ID plus the same canonical request returns the original applied revision with **current** series state/revision/rule ID and refresh_required. It does not replay a stale task or rule snapshot; replaying Pause after a later End acknowledges the old Pause while reporting Ended now. Reusing an ID with another operation, series or expected revision fails with 22023.

Distinct IDs requesting the already-current target require the current expected revision, create a receipt and perform no state/rule UPDATE. An old revision fails with 40001 even when its desired target now matches. Concurrent identical requests serialize at the request lock; stale competing state/outcome requests conflict at the series lock/revision. Stronger isolation can require a full transaction retry; no automatic retry is added.

Anonymous/cross-account requests fail with 42501, invalid inputs with 22023, stale revisions with 40001, and Pause of Ended with 23514. Unexpected database errors propagate. Receipt failure rolls back state, revision, hint and rule closure together.

## Authorization and privileges

Reuse recurrence_outcome_executor: it already has owner-scoped series locking, task reads, receipt access and the hardened verified-context bridge. The only additional table permissions are UPDATE(state) on recurring_series and UPDATE(generation_until) on recurring_rule_versions. A new rule UPDATE RLS policy scopes access through the verified owner; clients receive no rule DML grants. PostgreSQL rechecks the rule's existing weekday CHECK even for window-only updates, so the executor also needs EXECUTE on the existing pure valid_weekdays validator. The first local run caught this missing permission; the constraint was preserved and the narrow helper grant added.

No new execution role, role membership for API callers, table ownership, BYPASSRLS, managed Auth grant or generic privileged wrapper is introduced. Public boundaries are SECURITY DEFINER owned by the same restricted NOLOGIN executor, with empty search_path, row_security enabled, UTC and bounded lock waits. The shared private implementation and terminal guard are SECURITY INVOKER. Temporary owner-transfer membership and public-schema CREATE are revoked before commit. PUBLIC/anon/authenticated/service_role EXECUTE on both public RPCs and the private implementation remains disabled in the migration; only disposable tests activate them. The worker gains no state or rule-update permission.

## Occurrence and worker interactions

Pause/End itself never completes, skips, deletes, rewrites or manufactures tasks. Existing planned/due/companion dates, frozen boundaries, Keep overrides, outcomes, content, positions, future materialized tasks and successor lineage remain byte-for-byte unchanged. A worker committed first may have materialized legitimate slots; the later refreshed state action preserves them. If Pause/End acquires the series lock first, the worker skips the lock and subsequently observes inactive state, generating no new slots. Closed generation windows remain enforced.

Frozen unprotected Replace expiries remain independent obligations under Paused/Ended and can become Missed through reconciliation at their original effective time. Keep and sticky Keep tasks remain actionable. Completed/Skipped/Missed history is not resolved again by a state change. Quarantined generation stays quarantined; Pause/End leaves its marker/progress untouched, and catch-up does not report it repaired.

The existing occurrence APIs remain unchanged: an eligible fixed or completion-based occurrence can be completed/skipped while inactive; expired unprotected Replace actions still require reconciliation first. Completion-based completion/skip records advancement handled but creates no successor while inactive, clearing the advancing head when handled. Restore retains the non-rewind marker; re-completion cannot restart advancement. A successor already committed before Pause/End is preserved even when the old parent is restored/re-completed.

## Verification

[The PostgreSQL harness](../../scripts/test-recurring-series-state.py) composes all 73 Phase 2–5 groups, then exercises the installed state functions. Historical synthetic fixtures model elapsed time; real owner-role RPC calls exercise transitions/outcomes. Independent connections and observed pg_blocking_pids establish both transaction orders for Pause/End against the worker and Complete/Skip at READ COMMITTED, REPEATABLE READ and SERIALIZABLE. Stale contenders fail; fresh explicit retries preserve the committed result. Additional tests cover identical/distinct IDs, closed/future/historical windows, pending and terminal history, future materialized rows, sticky rescheduling, inactive successor handling, receipt-insertion failure, direct-access denial, quarantine, project promotion/Inbox behavior and Auth cascade cleanup.

[The native local Supabase harness](../../scripts/test-recurring-conversion-supabase.mjs), `--series-state`, applies exact checked-in migration bytes to its own isolated stack, excluding #75. After checking closed committed ACLs, it temporarily grants only the test RPCs locally and uses actual GoTrue sessions/PostgREST for Pause/End, receipt replay/no-op handling, cross-owner/anonymous denial, direct DML denial, preserved task/rule snapshots, inactive completion/Restore/re-completion and account cleanup. Prior native conversion/rescheduling/reconciliation/authorization acceptance remains included.

Commands use the existing NVM Node 24.22.3 and pnpm 9.15.9, with no upgrade or persistent PATH changes:

```powershell
$node = 'C:/Users/james/AppData/Local/Author Software/nvm/.nodejs/node.exe'
python scripts/test-recurring-series-state.py --node $node --report tmp/recurring-series-state-final-17-11.json
python scripts/test-recurring-series-state.py --node $node --image public.ecr.aws/supabase/postgres:17.6.1.063 --report tmp/recurring-series-state-final-17-6.json
& $node scripts/test-recurring-conversion-supabase.mjs --series-state
pnpm format:check
& $node --check scripts/test-recurring-conversion-supabase.mjs
```

**Final results:** PostgreSQL **17.11 and 17.6 each passed the identical 14 Phase 6A groups plus 20 reconciliation, 10 rescheduling, 13 outcome, 12 conversion and 18 schema groups — 87 groups per version, with no skips**. Native local Supabase **PostgreSQL 17.11 / CLI 2.120.0** passed the full `--series-state` mode, including real API Pause/End, inactive head handling and cleanup. Formatting, JavaScript/Python syntax, documentation links, effective-permission assertions and diff checks passed. The initial Windows-console failure was an unsupported arrow character in a test label; it was replaced by ASCII using explicit UTF-8 source I/O and verified raw bytes, without environment changes. Local fixtures and native services are distinct evidence; neither proves hosted compatibility, browser behavior or deployment readiness. Angular runtime code is unchanged, so application builds/tests are not repeated for this database-only phase. Generated local reports/stacks remain ignored and synthetic only.

## Phase 6B requirements and unresolved decisions

- Resume must accept only Paused, never Ended. It needs a new immutable rule version/window beginning from an explicitly chosen future date; it must not reopen generation_until or invent obligations during the paused interval. The terminal guard remains applicable.
- A pending completion-based head may remain outstanding under its old origin. A head completed/skipped while inactive has already handled advancement and may be NULL; Resume must require an explicit restart occurrence/date instead of clearing markers or duplicating its old successor. The new head's identity/lineage and compatibility with a prospective rule need separate design/tests.
- New current-rule activation must define what happens when an old head completes before the new generation_from and when calendar anchors/frequency/timezone change. Do not silently bypass the existing applicability check or rewrite the old nominal date.
- Outstanding fixed tasks retain frozen original expiries and Keep overrides across revisions. Unaccounted eligible pre-pause slots/cursors must be handled explicitly; resuming cannot falsely advance old cursors or silently discard required history. This phase deliberately does not perform catch-up as part of Pause/End.
- Series-level quarantined-boundary diagnostics require separately reviewed repair/release semantics. Resume or rule editing must not silently clear the marker just to make generation work.

These are Phase 6B gates, not implemented APIs or authorization for another phase. Hosted installation/activation, operational receipt retention, statement deadlines, scheduling and frontend integration require separate review. Independent database/security review is recommended before deployment. Production API-only synchronization and deferred Broadcast remain unchanged.
