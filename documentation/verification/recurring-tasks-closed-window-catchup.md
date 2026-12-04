# Recurring tasks — Phase 6B1.5 closed-window catch-up

December 3, 2026. Branch `codex/recurring-tasks-closed-window-catchup`, based on main `e4975fc` after PR #118 merged. Disposable local PostgreSQL/Supabase only. No hosted access, job activation, Resume, completion-based editing, frontend or Broadcast work.

## Reproduced failure and focused correction

The regression installs the reviewed Phase 2–6B1 prefix, creates a Paused Keep series with three missing eligible historical slots, and calls owner catch-up. Before the correction it reports processed_slots = 0 and catch_up_required = false while only the imported slot exists. This is a false-completion defect, not permission to abandon the missing obligations.

[The new additive migration](../../supabase/migrations/20261203070000_reconcile_closed_recurring_windows.sql) replaces only series_next_work and reconcile_batch. Its substantive changes are three eligibility gates:

1. Discovery includes fixed rules when the parent is Active **or the rule has a closed generation window**.
2. The batch's fixed-generation block no longer excludes Paused/Ended parents wholesale.
3. Its per-rule selection applies the same Active-or-closed condition.

All remaining engine code is retained, including expiry/quarantine paths, original cutoff/instant checks, per-rule cursor updates, task ordering, series-first locks, 100-unit transaction accounting, fair turns, rule/series limits, cooperative deadline and unexpected-error rollback. first_required_index and rule_next_work, including Phase 6B1's early exclusion of dates beyond a closed window, are unchanged. Installation is transactional with bounded lock/statement timeouts. No role, policy, table, grant or caller signature is added or widened; existing function owners, ACLs and configuration are asserted unchanged across installation. Existing migrations are not edited.

## Eligibility and outcomes

A required fixed slot belongs to the half-open interval **generation_from <= original activation < generation_until**, remains within the rule's inclusive end date and must be due by the server batch cutoff. Equality at closure is excluded. Active open windows retain their previous behavior; inactive windows without an explicit closure are not treated as authority for unlimited generation. Normal Pause/End closes the current window, and prospective editing closes historical versions. Inconsistent manually created inactive/open windows need a separately reviewed correction, not an inferred cutoff.

A Paused/Ended series may therefore acquire task rows later for obligations that already activated before closure. This does not Resume it, manufacture a paused-period schedule or change the user-facing state operation: Pause/End itself still writes no tasks. Empty windows and not-yet-open future windows closed empty produce no automatic rows. A terminal End remains terminal.

- Late Replace rows are inserted directly as Missed when their original expiry has passed: is_done false, completed_at NULL, effective outcome time equal to frozen expiry, recorded time equal to reconciliation time. They never enter Completed counts.
- Keep rows remain independently Pending. Existing sticky Keep and restored obligations remain protected. Accounting for an existing slot never rewrites its content, outcome, current dates, override, ordering or identity; the independent existing frozen-expiry path may still correctly mark an unprotected pending Replace task Missed.
- Closure does not replace a frozen expiry. For example, a Thursday slot eligible before a Thursday-noon pause may expire Friday even though no Friday slot may be generated. Conversely, an inclusive terminal end date leaves its final allowed slot without an invented next expiry.
- Version-one imported slot zero and overdue-conversion gaps retain their existing bootstrap semantics. No pre-conversion history is filled. Existing per-rule progress advances only after each required eligible slot is durably present/accounted for, with slot uniqueness preventing duplicates.

## Discovery, completion and safety

Candidate selection, generation and remaining-work checks now agree for eligible historical windows. Once an inactive series's closed windows are accounted for and no expiry is due, repeated calls do not keep selecting it. Owner catch-up still derives its scope from verified authentication; the private no-JWT worker uses the same engine across authorized accounts.

Invalid civil boundaries inside an eligible closed window still roll back that series's generation and retain its blocked diagnostic/cursor. Frozen expiry remains separately actionable. Healthy inactive and active series continue. Out-of-window skipped dates are excluded before unnecessary resolution, including the historical Pacific/Apia gap. Quarantine is not cleared, and catch_up_required remains true while blocked work remains. Unexpected errors still roll back the entire batch rather than become successful partial acknowledgements.

The same resource limits apply to active and inactive work. Long backlogs make incremental progress; no cursor is advanced merely to satisfy a limit and no history is deleted or archived. Existing transaction-counter housekeeping is unchanged and does not delete application history. Public client EXECUTE stays disabled in committed migrations; only isolated tests activate calls locally.

## Verification

[The PostgreSQL harness](../../scripts/test-recurring-closed-windows.py) composes all 98 Phase 2–6B1 groups, reproduces the prefix defect, applies the new migration unchanged as non-superuser postgres, and tests the installed corrected functions. Trusted historical fixtures supply cutoffs; no caller-controlled production clock is introduced. Tests include:

- Paused/Ended daily Replace/Keep, exact/midday closure, zero-length/pre-first windows, inclusive end and actual revised-future-window Pause.
- Long inactive catch-up across bounded transactions; repeated calls within one transaction cannot exceed 100 units. Owner catch-up leaves another account untouched; private worker subsequently catches it up.
- Imported overdue slot zero without pre-conversion history; cursor holes around already-materialized completed slots; preexisting future materialization inside the original schedule; actual Restore/reschedule sticky Keep.
- Observed independent connection schedules against Pause/End, fixed revision, Complete/Skip/Restore/rescheduling in both orders at READ COMMITTED, REPEATABLE READ and SERIALIZABLE. A winning Pause/End still permits eligible historical catch-up; a winning worker's committed slots survive, while stale actions fail. No post-closure row is generated.
- Owner/worker contention in both orders, repeated execution without duplicate slot IDs, project deletion in both lock orders, child promotion/Inbox/template semantics, injected failure before cursor advancement, inside/outside Apia gaps with healthy mixed-state owners, one-off completion/CRUD and Auth cleanup.

The prefix's historical tests run before the correction; post-install groups assert the clarified historical behavior rather than retaining the old incorrect one-task expectation for Pause-first backlog cases. No legitimate regression is weakened. [Native acceptance](../../scripts/test-recurring-conversion-supabase.mjs), `--closed-windows`, applies the exact new migration to a separate local stack excluding #75, then runs all prior native modes and new real authenticated Data API/owner catch-up plus private-worker checks. It proves historical identity/closure, direct Missed/Keep outcomes, cross-account isolation, idempotence and continued quarantine reporting with actual GoTrue/PostgREST services. Synthetic data/stacks are removed.

```powershell
$node = 'C:/Users/james/AppData/Local/Author Software/nvm/.nodejs/node.exe'
python scripts/test-recurring-closed-windows.py --node $node --report tmp/closed-windows-final-17-11.json
python scripts/test-recurring-closed-windows.py --node $node --image public.ecr.aws/supabase/postgres:17.6.1.063 --report tmp/closed-windows-final-17-6.json
& $node scripts/test-recurring-conversion-supabase.mjs --closed-windows
pnpm format:check
& $node --check scripts/test-recurring-conversion-supabase.mjs
```

**Final results:** PostgreSQL **17.11 and 17.6 each passed the identical 11 closed-window groups plus 11 fixed-editing, 14 series-state, 20 reconciliation, 10 rescheduling, 13 outcome, 12 conversion and 18 schema groups — 109 per version, no skips**. The prefix false-completion reproduction succeeded on both, and the corrected historical cases then passed. Native local Supabase **PostgreSQL 17.11 / CLI 2.120.0** passed the full `--closed-windows` mode and all prior native modes with the exact migration bytes, including owner/private-worker isolation alongside quarantine and synthetic cleanup. Formatting, syntax, documentation links, function ACL/owner/config assertions and diff checks passed. A source self-review also confirmed that the replaced function bodies differ from the reviewed engine only in the three intended eligibility gates. Existing NVM Node 24.22.3, pnpm 9.15.9 and CLI 2.120.0 are retained without upgrades or persistent environment changes. Syntax, links and diff integrity are checked. Application source/configuration is unchanged, so Angular tests/builds and browser/device checks are not repeated for this database-only change. Generated reports and test environments are ignored, not committed.

## Remaining limitations

Quarantine repair/release, external statement deadlines and worker operational budgets/scheduling remain separately reviewed prerequisites. Large history/rule scans still need monitoring; slot budgets are not a constant-cost query guarantee. Schema drift or inconsistent inactive/open data is not silently repaired. Resume and completion-based editing remain separate phases and must preserve historical closed-window progress rather than discard it. No automatic archive/deletion, hosted deployment, client activation or physical-device acceptance is implied. Independent database/security review is recommended before deployment; production stays API-only and Broadcast remains deferred.
