# Recurring tasks — Phase 2 inactive schema

December 3, 2026. Branch `codex/recurring-tasks-schema`, based on main `1d02291` after Phase 1 merged in PR #110. Local disposable database verification only. No hosted access, credentials, migration push, frontend activation or Broadcast work.

## Implementation

[20261203000000_add_recurring_task_schema.sql](../../supabase/migrations/20261203000000_add_recurring_task_schema.sql) adds:

- `public.recurring_series`: owned stable identity, lifecycle/mode, template content/project, required current rule, revision/cursor, head and worker hints.
- `public.recurring_rule_versions`: immutable owned definitions, Monday-weekday selection, retained anchor, explicit Planned/Due association, IANA zone, fixed rollover policy and generation window. A window may close once; definitions cannot be overwritten or deleted while the account exists.
- Fifteen nullable columns on existing `tasks`: owned series/rule/index, original dates and resolved instants, policy/override, outcome/effective/recorded timestamps, revision, retained completion calendar anchor and immutable predecessor ID. Ordinary rows receive NULLs without inference/backfill.
- `recurrence_private.action_receipts`: owner-scoped request key, operation, bounded JSON request, revision and affected IDs. Its optional task reference uses `(task_id, series_id, user_id)` to require a task in that same owned series; taskless receipts remain valid. No public receipt API or retention job.

Composite FKs prevent cross-owner, cross-series, wrong-rule/head and template-project references. Current-rule/head/cursor FKs are deferred to allow coherent circular creation in one transaction; committed dangling references still fail. Unique partial indexes protect `(series, rule, index)` and one successor per predecessor. Immediate predecessor existence plus immutable lineage prohibits cycles, including multi-row cyclic construction. Advancement lineage is restricted to completed/skipped completion-based predecessors; restoration preserves that link, so re-completion cannot allocate a second successor.

CHECKs distinguish wholly ordinary metadata from fully linked records. Pending/completed/missed/skipped have separate coherent status/is_done/completed_at contracts. Missed requires a Replace expiry and uses that frozen instant as its effective time; it is never Completed. Rule intervals are positive PostgreSQL integers (not the previously proposed unapproved 365 cap); the evaluator supports safe integers, but persistence accepts only the narrower integer range. No operational account/row-generation quotas are claimed yet. Dates are limited to 0001–9999, generation instants are finite, weekday arrays are one-dimensional/nonempty/unique ISO days, and weekly schedules must contain a slot within their supported end range.

## Security boundary

Authenticated clients get only owner-RLS SELECT on new public tables. Anonymous and service_role receive no new table rights. Receipts and all helper functions are private and unavailable to API roles. New objects have explicit revokes; private-schema defaults are restrictive. Existing task/project RLS, table grants and functions are untouched.

All new functions are **SECURITY INVOKER**, owned by the migration principal with an empty search_path. No new role, membership, SECURITY DEFINER function or publicly executable recurrence RPC is introduced. This avoids provisioning a powerful unused executor before its entry points exist. The private schema is absent from checked-in Data API exposure.

The task guard reserves metadata and recurring completion/status/date changes for SQL `current_user = postgres`, the existing trusted application-table owner. It does not trust JWT metadata, request GUCs, session_user, frontend checks or service_role's RLS bypass. This is an inactive installation boundary, **not a completed user-facing authorization model**. The existing `delete_project` SECURITY DEFINER function may still update project assignments; that path changes no protected lifecycle/provenance fields. Authenticated content/project/order edits remain possible on linked fixtures and increment their recurrence revision.

Provenance and predecessor links remain immutable even for postgres after conversion. Linked physical deletion is refused while the Auth owner exists, preserving history and advancement uniqueness. FK-driven Auth-owner deletion is allowed and was tested from a separate fixture-admin session. No trigger-depth or editable flag provides a bypass. One-off operations take their original path and retain their completion trigger behavior.

Before later RPCs are introduced, an additive migration must replace the postgres-only lifecycle gate with a narrowly reviewed trusted executor and explicit RLS/grants. Each entry point must derive auth.uid, verify ownership/revision, serialize series writes and bound work. Do not grant API roles membership in that executor or expose partially implemented routines. Trusted database owners can still alter tables/disable triggers; these protections are an API boundary, not protection against privileged operators.

## Timestamp contract

Private `resolve_boundary(date, zone)` validates the Gregorian range and IANA-style zone against PostgreSQL's catalog, converts local midnight with `AT TIME ZONE`, then verifies the local-date round trip. Midnight gaps/folds follow PostgreSQL's established conversion policy; an entire skipped civil date raises SQLSTATE `23514`. Creation/conversion validates provided activation/expiry instants against the immutable rule zone and policy. Later ordinary edits do not recalculate historical instants after timezone-database changes.

The installed function is tested against all seven [Phase 1 boundary goldens](../../src/app/features/tasks/recurrence/recurrence-date.golden.ts): six exact instant matches and rejection of Samoa's skipped date. New York 23/25-hour days, São Paulo's midnight gap and Havana's midnight fold are included. A timestamp mismatch or invalid zone fails closed. This phase does **not** implement PostgreSQL's complete indexed schedule evaluator or generation-window/cutover enforcement; only the trusted, currently unavailable conversion/generation operations may eventually issue slots, and they must verify the date/index/rule association against Phase 1 goldens.

## Tests and actual evidence

[test-recurring-schema.py](../../scripts/test-recurring-schema.py) reuses only the existing disposable PostgreSQL container/connection lifecycle with application bootstrap disabled. It creates a new network-isolated container, no ports or existing volumes, and an SQL-only synthetic Auth fixture. It installs the first seven migrations, the completion migration and the candidate, all unchanged. Broadcast #75 is explicitly excluded.

The fixture first creates a separate bootstrap administrator, then creates `postgres LOGIN NOSUPERUSER CREATEROLE` with NOBYPASSRLS and makes it database/app-object owner. Auth fixtures retain a separate owner; postgres receives only the fixture access needed for FK creation and inspection/setup/cleanup. Actual migration execution asserts the non-superuser attributes and task ownership. The existing #70 temporary membership/ownership transfer also executes unchanged under this principal. No extra role membership or superuser setting is granted to make the candidate pass.

PostgreSQL **17.6 and 17.11: 18 check groups passed on each**, including the final Phase 2 hardening, covering:

- Installation and field-for-field equality of a preexisting ordinary task, with all new metadata NULL.
- Owned deferred references, owner-only RLS reads, effective table/function/private-schema privileges, and anonymous/authenticated/service-role denials.
- Ordinary task insert/edit/complete/restore/delete, Markdown/date/order updates and timestamp-forgery protection; cross-account insert/update denial.
- Metadata/lifecycle forgery, fake trusted GUC, immutable origins and predecessor links, wrong owner/series/head, self-lineage and duplicate slots/successors.
- Deterministic two-connection duplicate-slot and duplicate-successor schedules: first transaction holds an uncommitted unique-index key; the second is observed blocked through `pg_blocking_pids`; commit the first; second fails `23505` and rolls back. No sleep-based race assumptions.
- Invalid frequencies/intervals/weekday masks/zones/windows, one-time closure, and complete transaction rollback on bad series creation.
- Nullable series `reconciled_through` and `next_work_at` accept finite timestamps and NULL; positive/negative infinity fail without changing the previous value.
- Completion timestamp agreement, restoration retaining the successor, re-completion without duplicate advancement, distinct missed/skipped outcomes, frozen provenance after rescheduling and wrong-boundary rejection.
- Trusted fixture attachment of metadata to an existing task without changing its ID, content, companion date or ordering; this is not an exposed conversion RPC.
- Existing project RPC ownership, child promotion, retained pending/completed/missed/skipped task IDs and NULL project/template assignment.
- Private receipt FK/uniqueness/size limits, rejection of same-owner/different-series task references on insert/update, valid taskless receipts, and full owner-account cascade cleanup with nested projects and linked template/task references, leaving the other account intact.
- Installed midnight resolver, no Broadcast objects/publication dependency and no new public RPC.

Other executed regressions: `test-database-privileges.py` passed **28 baseline + 30 candidate groups**, including its existing independent hierarchy concurrency suite. `test-recurrence-dates.py` passed **46 TypeScript/native PostgreSQL comparisons** with identical results under three Node host timezones.

Reproduce (Node 24.22.3, pnpm 9.15.9; Python standard library and the cached Docker image only):

```powershell
python scripts/test-recurring-schema.py --node 'C:/Users/james/AppData/Local/Author Software/nvm/.nodejs/node.exe' --report tmp/recurring-schema-report.json
python scripts/test-recurring-schema.py --image public.ecr.aws/supabase/postgres:17.11.0.004 --node 'C:/Users/james/AppData/Local/Author Software/nvm/.nodejs/node.exe' --report tmp/recurring-schema-17-11-report.json
python scripts/test-database-privileges.py
python scripts/test-recurrence-dates.py --node 'C:/Users/james/AppData/Local/Author Software/nvm/.nodejs/node.exe'
```

No application files changed; application type checks/builds and the full Angular suite are unnecessary for this SQL-only phase. Source formatting, local documentation links and `git diff --check` are checked separately.

The reused fixture's root/runuser startup initially failed on the 17.11 image because that executable is absent. The new schema harness starts its own container as the image's postgres OS user instead; both versions then passed without changing migration SQL or SQL-role authority. The existing shared fixture and historical verification reports remain unchanged.

## Limits, review and later dependencies

- These are real PostgreSQL tests with a role/Auth-table fixture, **not** GoTrue, PostgREST, SDK or hosted Supabase acceptance. Actual Auth-service account deletion, API exposure/schema cache and hosted grants/defaults still need independently approved integration checks before deployment.
- Atomic conversion must retain the existing task ID, verify it is an eligible one-off, map only the chosen Planned/Due field, allocate identities and validate actual schedule slots. No conversion API exists now.
- Completion/skip/restore/reschedule, prospective revision, pause/end, reconciliation and retention remain inaccessible future work. The schema does not claim to serialize whole lifecycle transactions, allocate revisions automatically on series/rules, compare reused receipt payloads, enforce request-retention jobs or limit lifetime history.
- Restoration's approved UI is a dismissible information pop-up **after success**, stating that other occurrences and the repeating schedule remain unchanged; it is not a pre-action confirmation. Notification verbosity preferences remain deferred.
- The migration is transactional, with a 5-second lock timeout and 60-second statement timeout. ALTER TABLE/index validation requires task-table locks and scans; rehearse representative volume and lock impact before any hosted approval. Name collisions abort rather than adopt unknown objects. No existing file/history is amended.
- Failure before commit rolls back the installation. After a future installation, prefer fix-forward while keeping recurrence inactive; do not drop columns/tables or erase retained history as an automatic rollback. Later production release must explicitly exclude still-deferred #75, rather than pushing the ordinary migration directory.
- Independent database/security review is recommended before deployment. Production remains API-only, and Broadcast acceptance remains deferred. This work authorizes no hosted operation.
