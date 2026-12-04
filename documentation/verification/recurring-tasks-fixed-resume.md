# Recurring tasks — Phase 6B2 fixed-series Resume

December 3, 2026. Branch `codex/recurring-tasks-fixed-resume`, based on main `6df14e4` after PR #119 merged. Disposable local databases only; no hosted access, frontend changes, job activation or Broadcast work.

## Operation and immutable history

[The additive migration](../../supabase/migrations/20261203080000_add_fixed_recurring_series_resume.sql) adds `resume_recurring_series(uuid,uuid,bigint,date,jsonb)`. A verified authenticated owner supplies the series ID, request UUID, expected coordination revision, explicit first occurrence and the accepted fixed-rule definition. Only Paused fixed series are eligible. Active, terminal Ended and completion-based series are rejected. Existing boundary quarantine is never cleared or implicitly repaired.

The operation reuses the fixed-rule normalizer and calendar evaluator: Daily/Weekly/Monthly/Yearly, intervals, selected weekdays, Planned/Due, Replace/Keep, inclusive ends, retained anchors and IANA zones. The selected occurrence must exist in its zone, match the rule, remain within its end and activate strictly after the locked server cutoff. Invalid/exhausted choices are rejected rather than shifted.

After the series-first lock it creates the next immutable version, with generation_from equal to the requested first activation, switches Paused to Active, changes the current pointer, increments the coordination revision, and recomputes next_work_at. The local series value is evaluated as Active when discovering the new open window; no partial state is published. A regression case with only empty old windows and no old expiry checks that the new first activation supplies the hint. No task or progress row is written. All old versions/windows, task UUIDs/content/order/current and original dates, outcomes, frozen expiries, sticky Keep overrides, successor lineage and generation cursors remain unchanged.

Historical windows must already be closed. An inconsistent unclosed or nonempty still-future historical window fails closed rather than becoming renewed authority across the paused gap. Legitimate future windows closed empty by Pause remain empty and unchanged. The existing End terminal trigger is not replaced or weakened.

## Catch-up and retry contracts

The [closed-window engine](recurring-tasks-closed-window-catchup.md) remains responsible for old eligible pre-pause slots. Resume performs discovery, not inline generation. Old unfinished progress remains discoverable; no slot belongs to the paused gap, and the new window cannot generate before its selected activation. Existing old future tasks are preserved even outside the now-closed generating window. Different versions can retain separate identities on the same calendar date; there is no date-only deduplication.

The normal bounded worker may still expire an unprotected pending Replace obligation at its frozen boundary. Resume itself does not resolve any obligation. A subsequent invalid historical boundary is still discovered/quarantined by reconciliation; Resume is not an exhaustive historical validator or repair operation. A currently detected invalid discovery boundary aborts Resume without partial writes; an already quarantined series always fails.

The existing owner/request advisory lock and durable receipt namespace are reused. Canonical input includes the expected revision; the receipt records the applied rule ID, cutoff and revision. Identical retries return that original effect with fresh current series state/revision/pointer, including after later Pause, Resume or End. Changed arguments or a reused ID from another operation fail. A distinct stale request fails. No stale whole-task snapshot is returned.

New rules, state/pointer/hint/revision and receipt commit together. Injected rule/receipt failures prove complete rollback and safe same-ID retry. Series-first locks coordinate with existing actions; a competing change that advances the series revision conflicts, while an already-Paused no-op or occurrence-only reschedule can legitimately commit without advancing that revision. REPEATABLE READ/SERIALIZABLE conflicts require a new transaction. Preserve the original arguments for an uncertain same-ID retry; refresh and use a new request ID for a newly intended action. There are no automatic retries.

## Authorization

The existing NOLOGIN/NOBYPASSRLS rule editor receives only the additional `UPDATE(state)` column privilege. Its existing owner-scoped policies remain in force. It gains no task writes, rule-definition UPDATE, cursor writes, quarantine writes, broader reads or client membership. The private helper is SECURITY INVOKER with an empty search_path; the public SECURITY DEFINER wrapper is owned by the editor with an empty search_path, row_security enabled, UTC and bounded lock wait. Temporary ownership-transfer privileges are revoked before commit. The existing verified request-owner bridge remains the authorization source.

Committed EXECUTE remains disabled for anon, authenticated and service_role, including private helper access. Only disposable tests activate the public RPC locally. No hosted activation is implied. Installation is transactional with bounded installation lock/statement deadlines; operational transaction deadlines remain a separate caller responsibility.

## Verification

[The PostgreSQL harness](../../scripts/test-recurring-fixed-resume.py) composes every Phase 2–6B1.5 group, applies the new migration unchanged as non-superuser postgres and checks effective privileges and function configuration. Historical fixtures provide fixed cutoffs without adding a caller-controlled production clock. Coverage includes:

- Daily and weekly unchanged cadence; changed interval/weekdays/timezone/policy/date field; retained month/leap anchors and first-index calculation; invalid dates, exhausted definitions and unsupported states/modes.
- Unchanged old rules/tasks/cursors; actual revised-future-window Pause then Resume; a 367-slot historical backlog over bounded transactions; no paused-gap/early-new-window generation; frozen Replace expiry and actual Restore/reschedule sticky Keep.
- Future old materialization and same-date cross-version identities using trusted synthetic fixtures. These fixtures do not add an API for early future materialization and do not claim a wall-clock wait until 2040.
- Independent connections, observed blocking (not timing sleeps), both operation orders and READ COMMITTED/REPEATABLE READ/SERIALIZABLE for Resume against Resume, Pause/End, worker and Complete/Skip/Restore/Reschedule. Resume-first worker uses SKIP LOCKED and honest remaining-work reporting. Paused edits fail; an edit waiting behind Resume conflicts, then succeeds with a fresh revision. Concurrent same-ID READ COMMITTED retries share one receipt/version.
- Project deletion in both observed lock orders preserves child promotion and Inbox/template semantics. Auth deletion in both observed READ COMMITTED lock orders cannot leave or reactivate an owned graph. Final owner cleanup preserves the other account.
- Atomic injected failures, terminal End guard, anonymous/cross-owner/forged-owner denial, quarantine preservation and one-off CRUD/completion.

[The native harness](../../scripts/test-recurring-conversion-supabase.mjs) adds `--fixed-resume`, including all previous modes. It copies exact migration bytes into a new loopback-only CLI environment, uses real synthetic GoTrue sessions and PostgREST requests, and verifies closed committed grants before disposable-only activation. It covers Resume and retained-anchor metadata, immutable tasks/windows, receipt replay after End, cross-account/anonymous/direct-write denial, blocked-series rejection, old historical catch-up without paused-gap rows, and Auth cleanup. Only its own stack/data are removed. The normal development stack is preserved. Broadcast is excluded.

Commands (existing NVM Node 24.22.3 and pnpm 9.15.9; CLI 2.120.0):

```powershell
$node = 'C:/Users/james/AppData/Local/Author Software/nvm/.nodejs/node.exe'
python scripts/test-recurring-fixed-resume.py --node $node --report tmp/fixed-resume-final-source-17-11.json
python scripts/test-recurring-fixed-resume.py --node $node --image public.ecr.aws/supabase/postgres:17.6.1.063 --report tmp/fixed-resume-final-source-17-6.json
& $node scripts/test-recurring-conversion-supabase.mjs --fixed-resume
pnpm format:check
& $node --check scripts/test-recurring-conversion-supabase.mjs
git diff --check
```

**Final results:** PostgreSQL **17.11 and 17.6 each passed the same 14 Resume groups plus 11 closed-window, 11 fixed-editing, 14 series-state, 20 reconciliation, 10 rescheduling, 13 outcome, 12 conversion and 18 schema groups: 123 per version, no skips**. These final-source runs include the new hint/quarantine assertions and Auth-deletion races. Native local Supabase **PostgreSQL 17.11 / CLI 2.120.0** passed the complete `--fixed-resume` mode, including every earlier native mode, actual Auth/PostgREST requests and owned-stack cleanup. Formatting, Python/JavaScript syntax, report links, effective-permission assertions and diff checks passed.

During harness development, a malformed native historical fixture omitted the required explicit Keep-override value; it was corrected and the complete native run rerun successfully. A new backlog assertion also incorrectly demanded exactly 100 slots. It now requires positive progress within the 100-slot cap, because the existing cooperative deadline may legitimately stop a batch earlier. Final completion and every expected historical identity/date remain asserted. No production SQL correction was needed during these test adjustments.

Self-review checked lock/revision ordering, canonical retry versus fresh-intent semantics, closed/empty old windows, state-dependent hint discovery, least-privilege ownership and rollback paths. All historical migrations, Angular source/configuration and normal development data remain unchanged. Angular tests/builds and browser/device checks were not repeated for this database-only change. Generated reports/workspaces remain ignored.

## Remaining limitations

Completion-based Resume/editing, frontend integration, projections, quarantine repair, RPC activation, job scheduling and hosted rollout remain separate work. New generation is lazy and requires the bounded worker/owner catch-up at or after activation. Old-rule discovery cost is not a constant-time guarantee; existing monitoring, per-transaction budgets and external deadlines remain necessary. Schema drift/inconsistent histories are rejected, not automatically repaired. No browser/device or hosted compatibility claim is made. Independent database/security review is recommended before deployment. Production stays API-only and Broadcast remains deferred.
