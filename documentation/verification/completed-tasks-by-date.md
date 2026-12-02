# Completed tasks grouped by completion date

Prepared December 2, 2026 on `codex/completed-tasks-by-date`, based on main `7f62760`. Source implementation and local verification only; no hosted operations or deployment were performed.

## Behavior and ownership

The existing Completed disclosure and its total count remain. Its expanded content contains Today and Earlier subsections, using the existing TaskList/TaskRow presentation and outputs. Neither subsection has an independent disclosure. Empty subsections have explicit messages.

TasksPage retains `completedTasks` and its existing view scope: Inbox filters unassigned tasks, Project filters the selected project, and All/Today/Upcoming retain their existing account-wide completed collection. A computed grouping uses CalendarClockService's local date, including its midnight, focus and visibility recovery. No scheduling-date filter was added to completed tasks.

The pure grouping utility parses completion timestamps into instants, compares their local calendar date, and sorts a new array by descending timestamp with task ID as the tie-breaker. Missing/invalid timestamps sort after known timestamps by ID. Any non-today timestamp is retained in Earlier, including a future timestamp from clock skew, so no task disappears from the total.

The Task contract now requires `completed_at: string | null`; optimistic creation and affected test factories include it. `toggleDone()` estimates a completion time locally, clears it on restoration, then accepts the database-returned row. Failed writes restore completion, status and timestamp together while preserving unrelated fields. Existing queues, revisions, snapshot merging and session guards are retained.

## Database migration

`20261202000000_add_task_completed_at.sql` adds a nullable `timestamptz` with no default and **no backfill**. Legacy completed tasks remain unknown until explicitly restored and completed again. Neither `created_at` nor `updated_at` is treated as historical completion evidence.

A BEFORE INSERT OR UPDATE trigger manages the field:

| Operation | Result |
| --- | --- |
| Insert incomplete / completed | NULL / database statement timestamp |
| Incomplete to complete | New database statement timestamp |
| Complete to incomplete | NULL |
| Unchanged completion state | Preserve OLD timestamp, including legacy NULL; ignore client timestamp edits |

The function is SECURITY INVOKER with an empty search path and no explicit API-role/PUBLIC EXECUTE grants. It uses no privileged data access. The existing updated-at trigger, RLS, table permissions and project deletion RPC are unchanged. No index or history table is added.

Installation is transactional with a five-second lock timeout and a thirty-second statement timeout. ADD COLUMN requires an exclusive table lock, even though adding this nullable column requires no timestamp backfill. Schedule installation deliberately and stop on timeout; do not automatically retry or repair the ledger.

## Changed files

- Runtime: [Task model](../../src/app/features/tasks/models/tasks.model.ts), [TasksStore](../../src/app/features/tasks/state/tasks.store.ts), [TasksPage TypeScript](../../src/app/features/tasks/pages/tasks.page.ts), [template](../../src/app/features/tasks/pages/tasks.page.html), [styles](../../src/app/features/tasks/pages/tasks.page.scss), and [completion grouping utility](../../src/app/features/tasks/utils/task-completion.util.ts).
- Regression coverage: TasksStore, TasksPage and completion-utility specs. Required fixture-field additions also touch task-ordering, task-row and synchronization specs; their runtime implementations are unchanged.
- Database: [new migration](../../supabase/migrations/20261202000000_add_task_completed_at.sql) and [isolated regression runner](../../scripts/test-task-completion-db.py). Existing migration SQL is unchanged.
- This verification/deployment report. Temporary synthetic browser fixtures remain ignored and are not part of the commit.

## Local verification

- `pnpm exec tsc --noEmit -p tsconfig.spec.json` passed after required fixture updates.
- Initial focused TasksStore, TasksPage and grouping tests: 189 passed; the final full run also includes two added completed-content preservation cases.
- `pnpm testNoWatch`: 432 passed, two opt-in local integration tests skipped. Existing reactive-form disabled-state warnings remain.
- `pnpm build` and `pnpm build:prod` passed. Existing component-style warnings remain TaskRow 7.15 kB and AppSidebar 4.31 kB; neither exceeds the 8 kB error budget.
- `pnpm format:check` passed. The three grouping tests also passed independently with process-local `TZ=America/New_York` and `TZ=Asia/Tokyo`.
- A synthetic Chromium fixture at 1440px and 390px passed heading/count/order, native Space-key disclosure activation, actual disclosure focus, restoration and no-horizontal-overflow assertions. Screenshots were inspected. This fixture uses mocked persistence, so it does not establish live API or physical-device acceptance.
- `python scripts/test-task-completion-db.py` passed in a new network-isolated PostgreSQL 17.6 container, which was removed afterward. It reused the existing minimal auth/role fixture and applied the actual first seven migrations plus the new completion migration, excluding #75.

Database tests cover inserts, state transitions, re-completion, ordinary edits and timestamp tampering, historical NULL preservation, updated-at continuity, ordinary authenticated CRUD, cross-account denial, restricted function execution and unchanged raw-publication absence. The initial attempt with the local 17.11 image did not become ready under the existing harness; the supported 17.6 image succeeded. These results do not establish full native hosted Supabase service compatibility.

Component/store tests cover counts, disclosure, empty states, restoration output, all five view scopes, calendar rollover, estimated versus authoritative timestamps, failed completion/restoration rollback, account switching, and completion timestamps surviving a stale refresh. Existing reconciliation, queue and session regressions also ran in the full suite.

## Controlled hosted deployment proposal — not authorized

Production remains API-only. Migration #75 (`20261109060000_add_private_task_broadcast.sql`) remains deliberately unapplied there and must stay excluded. Staging's installed #75 and failed live acceptance do not authorize a production installation.

1. Obtain separate approval for a bounded read-only hosted inspection. Confirm the intended project, actual seven-version production ledger, no completion-column/function/trigger collisions, migration-role ownership/DDL authority, current RLS and raw-publication absence. Refresh backup/recovery evidence and assess lock impact.
2. Prepare a separate release workspace with the seven approved baseline/security migration files and **only** the new `20261202000000` file. Exclude #75 and all future files. Hash the exact deployed bytes, verify baseline hashes, disable seeds/unrelated operations, and preserve existing secure target/password protections. Do not alter the normal repository migration directory to achieve this.
3. Independently review this package and its accurate ledger gap. The new migration has no Broadcast dependency; the seven earlier migrations are retained for CLI history comparison, not replay.
4. Under separate authorization, use the pinned CLI's supported linked-workspace workflow and a dry run. Require exactly the completion migration pending; stop on target/history discrepancies or any appearance of #75. No general repository `db push`, reset, repair, or placeholder ledger entry is appropriate.
5. Under a further explicit installation approval, apply only that verified package. Let the migration runner record the completion migration normally. Verify the real ledger contains the seven earlier versions plus `20261202000000`, with #75 still absent.
6. Verify column type/nullability, trigger enablement, function security/privileges, preserved RLS/updated-at trigger and publication topology. Existing completed tasks should still have NULL timestamps. Separately authorize synthetic functional tests; do not change real tasks to manufacture evidence.
7. Deploy the frontend only after backend installation and compatibility checks are approved. GitHub Pages frontend deployment is independent of database migration deployment; merging frontend changes must not substitute for the database gate. Verify completion/restoration on approved accounts and local-day grouping on desktop/mobile.

Applying a later migration while leaving #75 unapplied is intentional. A future #75 deployment will need a separately reviewed out-of-order migration plan and an exact pending-file allowlist; never mark it applied to conceal the gap. Refresh the CLI's actual help/history behavior at that time.

If installation fails, inspect transaction/ledger state before any action; the migration is intended to roll back as a unit. If a post-install problem appears, reverting the frontend leaves an additive nullable column and trigger safely installed. Do not drop the column and destroy newly collected completion times as an automatic rollback. Prefer a separately reviewed fix-forward migration.

## Remaining acceptance boundaries

No hosted SQL, authentication, credentials, staging test writes, publication changes or Broadcast activation were performed. The frontend requires the new database migration before release for authoritative completion dates. Physical iPhone/Safari/VoiceOver acceptance and the pre-existing mobile project-menu focus defect remain outside this local verification.
