# Recurring tasks — Phase 3 inactive conversion

December 3, 2026. Branch `codex/recurring-tasks-conversion`, based on main `c12e80f` (Phase 2 merged in PR #112). This is conversion-only implementation and **local** verification. No hosted access or deployment; no frontend, lifecycle RPC or worker activation.

## Contract

[20261203010000_add_recurring_task_conversion.sql](../../supabase/migrations/20261203010000_add_recurring_task_conversion.sql) adds:

```text
public.convert_task_to_recurring(
    p_task_id uuid,
    p_request_id uuid,
    p_expected_updated_at timestamptz,
    p_rule jsonb
) -> jsonb
```

`p_rule` accepts only `mode`, `frequency`, `interval`, `weekdays`, `anchor_date`, `end_date`, `date_field`, `timezone`, `unfinished_policy`. Required fields are explicit; optional weekdays/end date and the completion-mode policy may be omitted or NULL. Intervals use the positive PostgreSQL integer range already chosen in Phase 2. Weekly masks are validated, sorted and deduplicates are rejected, not silently repaired. Selected weekdays are fixed-weekly only, and the anchor must be selected. Rules retain month/year anchors and use an inclusive end date. No owner, series/rule UUID, index, outcome or timestamp provenance is accepted from the client.

Eligibility requires an owned ordinary task with `is_done=false`, `completed_at=NULL` and status todo/in_progress/waiting/deferred. Cancelled or contradictory legacy states are rejected clearly rather than silently normalized, matching the approved pending-occurrence constraint. A missing/foreign task gives the same access-denied error. Send the Data API's `updated_at` string verbatim, preserving microseconds; do not round-trip it through a JavaScript Date that truncates precision.

One transaction creates a series and immutable rule, converts the **same task UUID** into slot zero and writes the private receipt. Title, Markdown description, project, ordering, created_at, due_at and the companion date are untouched. Passing an anchor explicitly updates only its selected Planned/Due field; a later UI must preview and confirm that intentional date change. Template defaults copy existing task content/project, without deriving companion-date defaults. `completed_at` remains NULL, and the existing updated-at trigger still records the update.

The series starts at generation revision 1, current/last rule version 1, last generated index 0 and a reconciliation cutoff sampled **after** locking the task. Completion mode sets the task as its head with no expiry or scheduled work hint. Fixed mode sets `next_work_at` to its first automatic successor boundary; Replace also freezes that boundary on the task, while Keep has no expiry.

### Overdue bootstrap and calendar authority

Slot zero is the imported task, even if overdue. The first automatic fixed slot is strictly after the conversion cutoff and has index at least 1; a future slot-zero task is not generated again. The rule's `generation_from` and series `reconciled_through` record the cutoff. No historical tasks or Missed rows are inserted. Indices between slot zero and the first future slot may legitimately lie outside this initial generation window; a later worker must seek from that window/hint, not manufacture a backlog by blindly incrementing from zero.

This is the approved bootstrap exception: an overdue imported slot's expiry is the first **automatic** future boundary, not the date-only evaluator's ordinary immediate successor years in the past. A final slot with no successor within its inclusive end/date domain has no invented expiry. Fixed calendar lookup uses bounded binary search and native calendar arithmetic, with no browser clock or 24-hour timezone arithmetic. The SQL indexed evaluator agrees with all 22 [Phase 1 fixed goldens](../../src/app/features/tasks/recurrence/recurrence-date.golden.ts).

The existing resolver rejects whole skipped civil dates and preserves PostgreSQL midnight gap/fold behavior. Bootstrap also compares resolved instants: Havana's second midnight can still be in the future when the local clock already shows that date. Tests cover just before, at and after that boundary. A missing chosen boundary fails conversion atomically; it is not silently skipped or shifted.

## Effective authorization

- `recurrence_converter` is NOLOGIN, NOINHERIT, NOSUPERUSER, NOBYPASSRLS, NOCREATEROLE, NOCREATEDB, NOREPLICATION. No API role can SET or inherit it. The creator may retain PostgreSQL's ADMIN-only membership, which does not confer SET/inherited rights.
- It owns the hardened SECURITY DEFINER conversion RPC. That function has empty search_path, row_security on, UTC canonicalization and a 5-second lock timeout. Fully qualified object references and typed/static SQL avoid dynamic SQL or caller-controlled privilege flags.
- Task access is column-scoped SELECT/UPDATE only: no INSERT/DELETE/TRUNCATE/TRIGGER, no title/owner/status/completion mutation grants. New tables/receipts grant SELECT/INSERT with owner-scoped RLS; no UPDATE/DELETE grant. No CREATE remains on public/private schemas. Role defaults explicitly deny future PUBLIC function execution and API table/sequence grants.
- The task guard gains only a SQL-current-user exception for this role's **ordinary → linked UPDATE**. Existing linked provenance/lineage immutability and ordinary API lifecycle denials remain. The role cannot use that exception for task insertion or a later linked lifecycle transition.

### Native Auth compatibility demonstrated locally

Real local Supabase reported Auth schema owner `supabase_admin`, auth.uid owner `supabase_auth_admin`, PUBLIC native function EXECUTE, and **no postgres grant option** for Auth schema USAGE or native function EXECUTE. The first candidate attempted a schema grant and failed its effective-permission check. That approach was removed; no managed Auth grants are changed.

The final migration adds private `recurrence_private.request_owner()`: a no-argument, STABLE, read-only SECURITY DEFINER SQL function owned by the existing postgres principal, whose entire body is `SELECT auth.uid()`. It has an empty search_path, row_security on, no owner argument, dynamic SQL, DML or table-data access. Only the converter gets EXECUTE; API roles cannot call it. The converter's RLS policies and RPC derive the same verified request UID through this narrow context bridge. The helper supplies no arbitrary privilege-bypass capability and does not confer Auth-schema access on the converter. The actual local GoTrue/PostgREST tests demonstrate nested ownership checks under real JWT sessions, not just a mocked claim setting.

Migration installation explicitly requires current_user postgres. Temporary SET-only/non-inherited membership permits configuring defaults as the helper role and transferring function ownership; all temporary SET/CREATE grants are revoked before commit. Defaults and final RPC ACL revokes are performed while SET to the actual owning role, rather than relying on superuser or inherited rights. No existing migration file is altered. The required native postgres Auth access is checked fail-closed.

## Transactions and retries

1. Validate/canonicalize the explicit rule and expected token.
2. Acquire a transaction advisory lock for the account/request pair (hashed to 64 bits). This coordinates only request identity; a hash collision adds contention without mixing accounts or receipts.
3. Check the owner-scoped receipt **before** task eligibility/token checks. The same committed request returns its stable identities and freshly read revisions. Different parameters/operation under that ID fail. Canonicalization normalizes JSON key order, optional NULLs, weekday order and numeric integer representations.
4. Without a receipt, lock the owned task FOR UPDATE, recheck eligibility and exact updated_at, compute boundaries and commit the series/rule/task/receipt together. Another request converting that task cannot allocate a second series.

Responses contain task/series/original-rule IDs, applied revision, current task/series revisions, current updated_at and `refresh_required=true`. They contain **no saved task title, content or row snapshot**. The future caller must perform an authoritative read and retain existing TasksStore session/revision guards; response arrival order is not permission to overwrite local state. Preserve the original request ID **and original parameters/token** for an uncertain-response retry. A changed intent needs a new request ID.

READ COMMITTED duplicates serialize and return one canonical conversion (same ID) or an already-recurring conflict (different ID). REPEATABLE READ/SERIALIZABLE may return `40001` and require a new transaction after inspection. Lock timeouts/deadlocks also require full rollback and deliberate retry with the same request identity, never an unbounded automatic retry. Project/task lock ordering can still produce deadlocks in other interleavings; no deadlock-freedom claim is made. The preexisting one-off updated_at token is not a new monotonic one-off revision counter; same-transaction timestamp semantics remain unchanged.

## Verification

| Executed check | Result |
| --- | --- |
| [Disposable conversion suite](../../scripts/test-recurring-conversion.py), PostgreSQL 17.6 | 12 conversion groups + 18 Phase 2 groups passed. |
| Same suite, PostgreSQL 17.11 | 12 conversion groups + 18 Phase 2 groups passed. |
| [Real local Supabase smoke](../../scripts/test-recurring-conversion-supabase.mjs), PostgreSQL 17.11 / CLI 2.120.0 | Migration installation as actual non-superuser postgres, native Auth compatibility, closed initial RPC, real GoTrue sessions, temporary local-only authenticated activation, PostgREST conversion/retry, authoritative read, cross-account/anonymous denial and direct lifecycle denial passed. SQL deletion of the synthetic native Auth user cascaded converted data while preserving the other account. Owned stack/data removed. |
| Existing privilege/hierarchy regressions | `test-database-privileges.py`: 28 baseline + 30 candidate groups passed. Its regenerated historical JSON report is excluded from this change. |
| Source checks | Python AST syntax, Node syntax, formatting, documentation links and git diff --check. |

The SQL suite covers both date associations/companion retention, fixed/completion modes, Replace/Keep, monthly/yearly clamping, invalid/forged rules, skipped dates, stale tokens, completed/already-recurring/foreign tasks, anonymous and direct-metadata denial, unchanged historical guards, future helper-function defaults, account cleanup and project deletion. A test-only trigger fails after series/rule creation and before task association; the test verifies full task equality and unchanged series/rule/receipt counts after rollback.

Concurrency schedules use independent connections and observed `pg_blocking_pids`, not arbitrary sleeps:

- Same/different request IDs on one task at READ COMMITTED, REPEATABLE READ and SERIALIZABLE: one committed series/receipt; canonical replay or full conflict rollback.
- Ordinary edit, completion and deletion versus conversion in **both orders**. An edit winning first yields a stale-token conflict; an edit after conversion remains local to that task. Completion/delete after conversion are denied; completion/delete winning first reject conversion.
- Existing delete_project versus conversion in both committed orders. A prior project deletion invalidates the token; a later deletion moves the preserved task to Inbox and clears the template FK.

The Phase 2 harness now deliberately installs only its own historical prefix, excluding later migration files. Phase 3 invokes it before installing the additive candidate; this prevents accidentally enabling future phases in a targeted test.

Reproduce with the existing Node 24.22.3/pnpm 9.15.9 (no upgrades or persistent PATH changes):

```powershell
python scripts/test-recurring-conversion.py --node 'C:/Users/james/AppData/Local/Author Software/nvm/.nodejs/node.exe' --report tmp/recurring-conversion-17-11.json
python scripts/test-recurring-conversion.py --image public.ecr.aws/supabase/postgres:17.6.1.063 --node 'C:/Users/james/AppData/Local/Author Software/nvm/.nodejs/node.exe' --report tmp/recurring-conversion-17-6.json
& 'C:/Users/james/AppData/Local/Author Software/nvm/.nodejs/node.exe' scripts/test-recurring-conversion-supabase.mjs
python scripts/test-database-privileges.py
```

The real-services test uses an unlinked UUID workspace, isolated ports 58320–58324, exact source bytes and a ten-migration chain **excluding #75**. It clears inherited Supabase/PG connection overrides, rejects non-local API URLs, uses only generated local keys/synthetic users and removes only its own stack. HTTP calls/subscription-free schema polling are bounded; no Realtime service or Broadcast is activated. No raw CLI credentials/output are printed or retained. If ports/infrastructure are unavailable, it fails rather than adopting another database.

One restricted tool shell reported that NVM had no active Node; the same existing executable in the working local execution context reported 24.22.3 and pnpm 9.15.9. No reinstall, runtime switch or persistent environment change was needed. No application code changed, so Angular type checks, full UI tests/builds and physical-device acceptance are not claimed for this database-only phase.

## Inactive release boundary and remaining work

The committed migration grants **no client EXECUTE**, including service_role. Disposable tests grant it only locally and revoke it or remove the entire owned stack. Future activation must be a separately reviewed release migration, after lifecycle APIs, compatible frontend/working-set reads, limits and hosted acceptance are ready. The required ownership pattern is:

```sql
-- Future separately approved activation only; not executed by this migration.
BEGIN;
GRANT recurrence_converter TO postgres WITH SET TRUE, INHERIT FALSE;
SET LOCAL ROLE recurrence_converter;
GRANT EXECUTE ON FUNCTION public.convert_task_to_recurring(uuid,uuid,timestamptz,jsonb) TO authenticated;
RESET ROLE;
REVOKE recurrence_converter FROM postgres;
COMMIT;
```

Do not grant API membership in the helper, private-schema access or direct metadata DML. A degraded rollback disables conversion EXECUTE using the same bounded owner pattern, preserving all task/history data. It does not make an old frontend safe for existing recurrence rows.

Completion/skip/restore/rescheduling, prospective edits, materialization, bounded reconciliation, receipt retention, quotas and UI feedback remain future work. Any additional entry point needs its own authorization/locking review; the conversion-only role has no status/complete/delete capability. Production stays API-only; deferred Broadcast #75 is unchanged and was not applied even to these local test stacks. Hosted installation, native platform drift and production data/lock impact remain separately authorized deployment checks. Independent database/security review is recommended before any deployment or activation.
