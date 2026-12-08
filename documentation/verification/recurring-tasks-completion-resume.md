# Recurring tasks — completion-based Resume (Phase 6B4B)

December 7, 2026. Branch `codex/recurring-tasks-completion-resume`, based on main `159eaf7` after design PR #122. **Local implementation and disposable verification only.** No hosted connection, deployment, Angular change, client RPC grant, worker/job activation or Broadcast change.

## Implemented contract

The additive [migration](../../supabase/migrations/20261207000000_add_completion_recurring_series_resume.sql) introduces the separate six-argument `resume_completion_recurring_series` RPC. Fixed Resume and completion editing keep their signatures and behavior.

- **A, retain:** expected head UUID plus NULL restart date. Require the designated Pending, unadvanced, successor-free head to match the owned last-generated slot. Install one new rule and activate immediately; write no existing task and create no occurrence. Preserve overdue dates, original rule/anchor, ordering, content, companion date and independently restored history.
- **B, restart:** explicit NULL expected head plus a finite restart date. The last-generated slot must identify a handled, successor-free witness; no other unhandled Pending candidate may exist. Create one new UUID/root in the same series, new rule/slot zero, NULL predecessor, Pending/todo, no completion, handled or expiry metadata. Copy the series template/project; populate only the selected Planned or Due field. Append positions using existing max-plus-1024 conventions without renumbering history.
- Both require Paused completion mode and the expected coordination revision. Ended is terminal. An exhausted Active series must be deliberately Paused first. An A request losing to paused completion remains stale; it never becomes a B request.
- Validate closed historical windows, owned cursor/lineage, root origins and quarantine under the series lock. Ambiguous or inconsistent history fails closed; Resume is not repair. Preserve old windows, tasks, frozen boundaries, progress and diagnostics. A preserves the materialization cursor; B records its new rule/slot. Clear only the event-driven next-work hint, not durable progress.

**Approved provisional date policy:** new roots must be today or future in the new rule's timezone, using `clock_timestamp()` sampled after acquiring the series lock. Rule activation is that instant; original availability remains the resolved nominal civil date, possibly in the future. Retained overdue heads are allowed. Early Complete continues to calculate from persisted actual completion; Skip uses nominal date/compatible affinity. There is no paused-gap chain, scheduled reactivation or Active-series Restart operation. Reassess the date/activation UX after practical use; see the [specification](../features/recurring-tasks-spec.md#completion-based-resume--owner-approved-provisional-contract) and [design](../features/recurring-tasks-completion-resume-design.md).

## Durable origins and history

The final assignment requires later authorized restart roots to remain distinguishable from unexplained roots even after retry receipts are pruned. A version greater than one plus NULL predecessor is insufficient evidence by itself. This refines the earlier tentative no-new-table recommendation: one private `completion_restart_origins` table binds root, owned series/rule, request ID, handled witness and finite activation cutoff. No public task/series columns or generalized event framework were added. The original `9cc98a9` Windows working-tree SQL (CRLF, 35,725 bytes; copied unchanged by its native acceptance) has SHA-256 `945f8ce7f6469c5f598483cdc9aa2e512e07e639636c38879d6417649b94401e`. Git normalizes it to LF (35,320 bytes), SHA-256 `8e94a787da441cffeeb5814cf23db2ce8ed0b94308cc8a4d0e5ea4e397f6024d`. Independent byte comparison confirms the 405 CR characters are the only difference. Python SQL fixtures read text with universal newline normalization, matching the staged LF content. These initial digests are superseded by the corrected Phase 6B4B.1 digests below. Future release packages must hash their actual deployed bytes, not assume a working-tree digest is a Git-blob digest.

Owned composite FKs, per-rule/per-request uniqueness, owner-scoped insertion checks and an immutable-history trigger protect certificates. The constructor reserves the certificate before inserting its root, using a deferred root FK. Its witness must be the current handled last-generated task, without a successor, with marker no later than activation. Inserts require a new current completion rule on a Paused headless series. Root insertion must match that certificate. Updates are prohibited; deletion is prohibited while the Auth owner exists. Account cascade removes certificates and tasks together. Receipt pruning does not remove this evidence. No pruning job is introduced.

The migration locks tasks/series/rules transactionally with a five-second lock timeout and 60-second installation statement timeout. It aborts unexplained pre-existing later-version roots rather than adopting or repairing them. Runtime history validation verifies roots, owned rules, pending-head consistency, predecessor markers and certificate/witness chronology. This is integrity within the trusted database-write model, not protection against an administrator rewriting every related object.

## Authorization and guard review

`recurrence_completion_resumer` is NOLOGIN, NOINHERIT, NOSUPERUSER, NOBYPASSRLS, NOCREATEDB, NOCREATEROLE and NOREPLICATION. It has owner-scoped series/rule/receipt access, minimal series UPDATE and rule INSERT, metadata/order-only task SELECT, and column-limited root INSERT. It cannot SELECT existing task title/description, UPDATE or DELETE tasks, create one-offs, insert ordinary successors, reopen historical rules, edit templates, clear quarantine or execute the worker. The ordinary rule editor receives no task DML.

The public wrapper is SECURITY DEFINER owned by this dedicated role, with empty search_path, row_security on, UTC and a five-second lock timeout. Private helpers remain SECURITY INVOKER with empty search_path. Temporary schema CREATE and SET-only ownership-transfer membership are removed before COMMIT. PostgreSQL's permitted creator ADMIN-only membership does not confer SET or inherited rights. All new PUBLIC/anon/authenticated/service_role EXECUTE grants remain closed; no API role has helper membership or private-table access. Tests enable only explicit RPC signatures inside their own disposable databases.

An independent source comparison removed the three intentional INSERT additions from the new `guard_task_recurrence` body and obtained the **exact Phase 5 body**: new-actor declarations, INSERT actor admission and the strict root branch are the only differences. Existing UPDATE/DELETE, conversion, outcome and reconciliation branches are unchanged. The root branch checks template equality, selected date/NULL companion, anchor/slot, availability, finite ordering, normal Pending flags, no competing head and its permanent certificate. Service-role raw writes still encounter the guard. Native Auth grants, outcome/evaluator functions, `completed_at`, `delete_project`, budgets and all historical migrations are unchanged.

## Atomicity, replay and concurrency

The existing owner/request advisory lock protects shared receipt IDs, then a fresh request locks the owned series before classifying A/B. Canonical input contains mode, series/revision, expected head, restart date and normalized rule. Effects are stored separately. Replay precedes current state/revision/clock-relative eligibility, returning original applied IDs/cutoff/revision plus fresh current metadata, never stale task snapshots. Changed input or operation collisions fail. A historical committed-restart fixture proves that a now-past original date does not invalidate replay. Fresh past-date intent is still rejected. After simulated receipt pruning, durable origins and stale-revision checks prevent old history from becoming an unexplained root or duplicated action.

A fresh transaction installs the new rule/current pointer while still Paused, optionally reserves/inserts its root, switches Active/head/cursor/revision, then inserts the acknowledgement. All effects commit together. No existing-task lock or UPDATE authority is added: existing lifecycle/reschedule operations already serialize at the series lock; independent content/order edits are never overwritten.

The [PostgreSQL harness](../../scripts/test-recurring-completion-resume.py) uses separate connections and observed `pg_blocking_pids` barriers, not sleeps:

| Schedule | Actual coverage and required outcome |
| --- | --- |
| A versus Resume, Pause, End, Complete, Skip, Restore, reschedule | Both orders at READ COMMITTED, REPEATABLE READ and SERIALIZABLE: 42 schedules. Stale conflicting tokens fail, while a Paused no-op or date-only reschedule can preserve the token; stronger isolation can require rollback. Losing retained-head requests create no root. |
| B versus historical Complete, Restore, reschedule, Pause, End | Both orders at all three isolation levels: 30 schedules. Historical handled tasks never become advancing again; at most one root. |
| Two B requests / same ID | Distinct stale requests conflict; simultaneous identical requests share the same root/receipt under READ COMMITTED. A-versus-Resume above also covers stronger isolation. |
| Completion editing | Paused edit is ineligible. An old-token edit waiting behind Resume conflicts; a refreshed Active edit succeeds. |
| Worker / Resume | Overlapping transactions in both orders for A and B. Healthy completion series have no worker generation candidate; this is intentionally nonblocking, not invented automatic work. Old tasks remain unchanged. |
| Project deletion / Resume | Both observed orders at all three isolation levels; serialization failures, or the observed REPEATABLE READ deletion-side 23503 from a new root outside its older snapshot, roll back completely before a separately issued fresh test transaction. Promotion, assignments and template remain unchanged on failure. All historical/new assignments and template become Inbox, children promote, no deleted project is resurrected. |
| Auth deletion / Resume | Both observed orders at all three isolation levels with multiple roots; cascade removes all owned tasks/rules/receipts/origins/progress/diagnostics and preserves the other account. |
| Rollback | Ten injected A/B failure points across rule, pointer, certificate, root, Active update and receipt; no partial state survives, same-ID retry succeeds once. Actual lock timeout (55P03), caller statement deadline (57014), controlled two-series deadlock (40P01), and real stronger-isolation serialization conflicts are also tested. Either deadlock victim rolls back its receipt and effects. |

The actual lock-wait test samples a timestamp only after observing the blocked Resume, releases the blocker, then verifies activation is no earlier than that barrier. Deterministic pure-helper fixtures cover timezone/date boundaries, including UTC/local disagreement and Pacific/Apia's skipped civil date; no public clock parameter or production clock override was introduced. The historical replay fixture is trusted synthetic setup, not a live wait until a date expires. No trigger or integrity policy is disabled to permit it.

## Initial Phase 6B4B verification (`9cc98a9`)

Docker Desktop, Python 3.13, NVM Node 24.22.3, pnpm 9.15.9 and the existing Supabase CLI 2.120.0 were used without upgrades or persistent PATH changes. SQL fixtures use separate disposable PostgreSQL containers without network/host ports. Native acceptance creates a uniquely named loopback-only Supabase stack; only that stack/data is removed. Existing development databases/volumes are preserved. No hosted credentials or production data are used.

```powershell
$node = 'C:/Users/james/AppData/Local/Author Software/nvm/.nodejs/node.exe'
python scripts/test-recurring-completion-resume.py --node $node --mode final --report tmp/completion-resume-final-17-11.json
python scripts/test-recurring-completion-resume.py --node $node --mode final --image public.ecr.aws/supabase/postgres:17.6.1.063 --report tmp/completion-resume-final-17-6.json
python scripts/test-recurring-completion-resume.py --node $node --mode incremental --report tmp/completion-resume-incremental-17-11.json
python scripts/test-recurring-completion-resume.py --node $node --mode incremental --image public.ecr.aws/supabase/postgres:17.6.1.063 --report tmp/completion-resume-incremental-17-6.json
& $node scripts/test-recurring-conversion-supabase.mjs --completion-resume
pnpm format:check
& $node --check scripts/test-recurring-conversion-supabase.mjs
git diff --check
```

**Results:** PostgreSQL **17.11 and 17.6 both passed**, with no skips:

| Run | Actual executed groups per version |
| --- | --- |
| Incremental migration-prefix run | 18 schema + 12 conversion + 13 outcomes + 10 rescheduling + 20 reconciliation + 14 Pause/End + 11 fixed editing + 11 closed-window catch-up + 14 fixed Resume + 13 completion editing = **136 prefix groups**, followed by **17 Resume + 5 final-schema legacy groups**, **158 total**. The 136 are historical installation/behavior checks, not final-guard coverage. |
| Consolidated final installed stack | **17 Resume + 5 legacy = 22 groups** on each version, after all **19 selected migration files** are installed. Includes the final expanded project/Auth cleanup matrix at all three isolation levels, all 33 calendar golden cases, actual lock/deadlock/deadline failures and rollback. No earlier guard is reinstalled. |
| Native local Supabase, PostgreSQL 17.11 / CLI 2.120.0 | Complete --completion-resume mode passed: **14 reported installation/functional/security groups plus owned-stack cleanup**. All earlier native modes run under the final candidate guard. |

The incremental runs finished before the final test-only expansion of project/Auth cleanup from READ COMMITTED to all three isolation levels; the complete expanded cases were then rerun in final-stack mode on both versions. No migration SQL changed between those runs. Counts describe grouped cases, not individual assertions or distinct coverage to be added together. Formatting, Python/JavaScript syntax, relative documentation links, effective permissions, task-guard equivalence and staged/working diff checks passed. Generated reports/workspaces stay ignored. Deferred #75 is excluded everywhere.

Final-schema legacy coverage includes owner/cross-account one-off CRUD, completion/restore, content, ordering and dates; fixed/completion conversion and outcomes; prospective edits; rescheduling; Pause/End; unchanged fixed Resume; closed fixed-window catch-up through owner/private worker; Missed versus Keep; repeated uniqueness and honest blocked work. All 22 fixed and 11 completion calendar golden cases run against the final installed evaluator. These five grouped checks are focused consolidated compatibility coverage, not a claim to replay every historical prefix assertion under the final guard.

The extended [native harness](../../scripts/test-recurring-conversion-supabase.mjs) copies exact source bytes and installs the final chain through CLI as non-superuser postgres before all Auth/API cases. Real GoTrue accounts and PostgREST verify A/B, canonical retry, stale retained-head denial, early Complete, timezone today/past policy, repeated roots, private/raw-write denial, historical restore without duplication and Auth cleanup. All earlier native modes run against that same final guard. The full native mode passed its 14 reported installation/functional/security groups and final owned-stack cleanup. The native stack uses PostgreSQL 17.11; 17.6 is independently covered by the SQL fixture, not claimed as a second native service run. Realtime is deliberately excluded. Account-cascade tests delete synthetic Auth rows through trusted local SQL; they do not exercise hosted Dashboard or GoTrue administrative account deletion.

## Review notes and limitations

During development, SQL syntax checks caught a conditional CASE delimiter and parenthesis error. Test setup caught a role-membership cleanup dependency and a no-successor reader issue; fixtures now restore SET/INHERIT options without CASCADE and use explicit absence values. Added deadlock coverage initially used a migration-role connection without RPC execution/role-assumption authority. The final schedule acquires its second lock through the existing authenticated Paused no-op instead. Expanded cleanup testing also disproved an overly narrow test assumption that stronger-isolation deletion must fail only with 40001: the existing RESTRICT FK can return 23503 when the older deletion snapshot misses a newly committed root. That specific higher-isolation deletion-side category is accepted only with assertions of full rollback and successful fresh-transaction recovery. No production retry or deletion change was added. These failed/debug runs are excluded from passing evidence; the results above come from corrected cases.

Self-review covered guard equivalence, least privilege, receipt-before-clock ordering, window immutability, A/B intent, permanent origins, post-lock cutoff, historical affinity, early completion, FK/Auth cleanup, final-stack isolation and rollback. New SQL objects/collisions fail transactionally; inconsistent histories need reviewed repair, not automatic adoption.

History validation scans the owned series and position allocation scans relevant owner tasks; work does not grow with elapsed calendar slots, but is not constant in historical row count. The wrapper bounds lock waits; the caller must still impose an overall statement deadline. Permanent certificates grow one per deliberate restart and must not share retry-receipt retention. Existing max-plus-1024 allocation can tie with independent concurrent task insertion; this preserves the established ordering contract rather than adding cross-series allocation locks.

No Angular/runtime configuration changed, so no new Angular tests, build or browser/device acceptance are claimed for this database-only phase. No production installation compatibility, hosted behavior or UI usability is established by local tests. Independent database/security review is required before any deployment; client RPC activation, operational scheduling, UI and hosted release remain separate approvals. Production stays API-only; deferred Broadcast is untouched.


## Phase 6B4B.1 — historical-witness hardening

December 7, 2026; focused review follow-up to `9cc98a9`, on the same branch. The candidate is unmerged/unreleased and is amended in place; no historical migration changes. Earlier results above remain dated evidence, not proof that the old validator rejected this newly identified corruption.

**Reproduced before correction:** normal conversion, Paused Complete of A, restart B, Paused Skip of B, restart C, Paused Complete of C left an honestly headless series with cursor C. A trusted fixture changed only last_generated_rule_id/index back to A. Fresh Resume with valid current revision then incorrectly created another root consuming A a second time. Both receipt-retained and receipt-pruned trials reproduced it. The new permanent regression failed with both labels before SQL was changed. No guard was disabled or production corruption API added.

**Correction:** the validator resolves the owned cursor and rejects any lexicographically later materialized `(rule.version_no, recurrence_index)` pair. It also rejects a cursor witness already consumed by a permanent origin. This applies to retained-head and headless classification. No maximum task date or maximum unused rule version is consulted. Conversion uses version 1/slot 0; immutable owned rule versions are unique per series and authorized creation takes max(version_no)+1 under the series lock. The current completion outcome helper allocates max(index)+1 within its current rule and moves the cursor only when it creates a successor. Rule-only editing/retained Resume changes current_rule_id but preserves the cursor. These source contracts justify the ordering; they do not purport to reconstruct arbitrary administrator-forged history.

The private table additionally has **UNIQUE(handled_witness_id)**. Its owner-scoped insert policy requires the witness to be the latest materialized task, with a rule version below the new root's version. Permanent-history validation also checks strictly increasing witness-to-root versions. Unique consumption prevents a second certificate even for a trusted INSERT bypassing RLS. No new task/series fields, role powers, functions, receipt formats or general graph framework are introduced. Existing task-guard body, outcome applicability/timestamps, fixed recurrence, RPC signature and closed client EXECUTE grants remain unchanged.

The two new grouped regressions cover the exact repeated-restart rewind, retained/pruned acknowledgements, restored historical witnesses, database-level unique-consumption rollback, legitimate recovery after correcting only the test-corrupted cursor, three prospective edits without tasks, retained heads from older rules, early completion whose successor date precedes its parent's nominal date, and within-rule cursor/index consistency. Rejected histories compare tasks, rules, full series/cursor/state, permanent origins and receipts before/after. A separate assertion in the existing raw-constructor group rejects a later-version witness for an older current root rule with no state changes. Existing month-end/leap, retry/stale revision, fault injection, project/Auth cleanup, owner/anonymous denial and privilege assertions are retained.

The native harness adds real authenticated PostgREST rejection of the consumed-witness rewind before/after receipt pruning, cross-owner/anonymous denial, and full public/private snapshot equality. After a trusted local-only cursor correction, a fresh authorized restart still succeeds. Test SQL is confined to the harness's uniquely named loopback stack. It does not create a production maintenance API or activate client grants outside that disposable stack.

An initial correction attempt redundantly selected the origin table within its own INSERT policy and encountered 42P17 (recursive RLS evaluation) on a legitimate restart. That self-reference was removed; consumption is checked by the pre-write validator and the unique constraint. RLS, privileges and guards were not weakened. This failed development run is not passing evidence.

### Corrected migration bytes

- Windows working tree, **CRLF, 37,509 bytes**: SHA-256 `3226a0d417b8b7b000fdb62afb60261e385fb7fa343d17401ecfb906a85d2351`.
- Git representation, **LF, 37,087 bytes**: SHA-256 `0351f86e8f15b416970d5e0885aa21e2276a7383c7c612eee68e6b286a744c8f`.

The 422 CR characters are the only difference. Native acceptance copies actual working-tree bytes; Python's universal-newline SQL reads correspond to Git LF. Hash the actual future release payload. Environments that applied the old candidate must be recreated if disposable or separately reviewed for a corrective upgrade; do not blindly rerun CREATE statements, reset a non-disposable database or repair its ledger.

### Follow-up commands and results

Use the same Node/CLI/images and safety boundaries described above, with report names `tmp/completion-resume-witness-final-17-11.json`, `tmp/completion-resume-witness-final-17-6.json`, `tmp/completion-resume-witness-incremental-17-11.json`, and `tmp/completion-resume-witness-incremental-17-6.json`. The command entry points and --mode options are unchanged. The new unique constraint and constructor-policy checks affect installation/compatibility assumptions, so both incremental runs are required in addition to final-stack and native verification.

**Results (frozen corrected source, hashes above):** PostgreSQL **17.11 and 17.6 both passed**, with no skips. All four reports were generated after the last migration/harness modification and record:

| Run | Actual executed groups per version |
| --- | --- |
| Incremental migration-prefix run | The unchanged **136 prefix groups**, followed by **19 Resume + 5 final-schema legacy groups**, **160 total**. |
| Consolidated final installed stack | **19 Resume + 5 legacy = 24 groups** after all **19 selected migration files** are installed. |
| Native local Supabase, PostgreSQL 17.11 / CLI 2.120.0 | Complete `--completion-resume` mode passed: **15 reported installation/functional/security groups plus owned-stack cleanup**, including the new consumed-witness group. No leftover disposable stack remained. |

The two additional Resume groups and the one additional native group are the new regressions described above; the extra raw-constructor assertion is inside an existing group. `pnpm format:check`, `node --check` on the native harness, Python compilation of the SQL harness, and `git diff --check` (working tree and staged) also passed. No Angular source or configuration changed, so Angular unit tests, production build and browser/device acceptance were not rerun and are not claimed. No hosted, administrative GoTrue account-deletion, job or Broadcast testing is implied. All earlier operational limitations and independent-review requirements still apply.
