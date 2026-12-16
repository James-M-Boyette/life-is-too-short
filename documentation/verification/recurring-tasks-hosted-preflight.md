# Recurring Tasks — Hosted Supabase Read-Only Preflight

**Status, December 10, 2026:** This report was prepared on `codex/recurring-tasks-hosted-preflight`, based on updated `main` at merge commit `479c995832bae0bcb911cee2045f1cd7dc44a96e` after PR #145 merged. Direct hosted inspection remains **Blocked before connection**. The owner has since supplied sanitized hosted findings, recorded below as owner-reported rather than independently verified. No hosted project was queried by this review, and no credentials or hosted data were accessed.

## Outcome and access boundary

The production source configuration identifies the Supabase project reference `xvrcqlecgxmttrixvpln`. This is a source-level comparison value only; it does not prove which project is currently deployed or verify the Dashboard project name and organization.

No Supabase inspection connector or verified direct read-only session was available to this agent. The repository includes a Supabase CLI shim, but the local help invocation was blocked by the sandbox when the CLI attempted to write its telemetry file outside the workspace. No hosted CLI command was run. I did not inspect CLI credentials, use a signed-in browser profile, or connect to hosted Supabase. The owner has since completed a substantial owner-run read-only inspection and supplied sanitized findings below; those results remain owner-reported rather than independently queried by this agent.

The approved inspection blocks are prepared in [hosted deployment preflight queries](hosted-deployment-preflight-queries.md). They are query preparation, not evidence of hosted state. No database SQL, API request, Dashboard query, migration, mutation probe, grant change, job operation, configuration change, or deployment was performed.

## Check matrix

| Check | Status | Evidence / limitation |
| --- | --- | --- |
| PR #145 merged and updated-main starting point | **Passed** | GitHub reports PR #145 merged. The branch starts at merge commit `479c995832bae0bcb911cee2045f1cd7dc44a96e`. |
| Production source project reference | **Passed, source only** | `environment.prod.ts` contains the project reference above. Dashboard organization, project name, and currently deployed artifact were not verified. |
| Direct agent read-only hosted access and target confirmation | **Blocked for this review; owner-run inspection reported complete** | No approved direct session or Supabase connector was available to this agent. The owner reports completing read-only inspection of the intended hosted project and supplied summarized findings; raw output and credentials were not shared. |
| Database version, role, effective read-only enforcement, and inspection privileges | **Owner-reported in part; direct verification Not Run** | PostgreSQL 17.11 and owner-run read-only inspection were reported. The exact inspection role, effective privileges, and transaction enforcement details were not included in the sanitized summary. |
| Migration ledger versus ordered 21-file manifest; required predecessors and Broadcast exclusion | **Owner-reported; local rehearsal passed** | The owner reports eight predecessor migrations recorded, thirteen recurrence migrations pending, and Broadcast absent. The exact 8+13 source sequence installed successfully in the isolated restore rehearsal below. Hosted history and live definitions were not independently checked. `20261109060000_add_private_task_broadcast.sql` remains deliberately excluded. |
| Schema definitions, ownership, constraints, indexes, triggers, and drift | **Owner-reported; local source stack passed** | The owner reports hosted definitions matched expected sources with no collisions. Local objects installed as expected; no triggers were disabled at catalog level, while the data dump suppressed ordinary trigger execution for its import session. Hosted catalog definitions were not queried here. |
| RLS, effective table/column/function privileges, executor roles and memberships | **Owner-reported; local checks passed** | The owner reports hosted effective privileges and policies matched expectations. Local restored checks are summarized below; they do not independently establish hosted grants or memberships. |
| Aggregate ownership, hierarchy integrity, task/account sizing | **Owner-reported; local restore matched** | The owner reports 180 tasks, 25 projects, two task accounts, a maximum account size of 179, and no inspected integrity violations. The isolated restore reproduced these counts and reported zero invalid project/task relationships, self-links, or cycles. |
| Realtime publications, API exposure, service versions, and synchronization compatibility | **Owner-reported; source checked** | The owner reports raw task publication disabled. The local restored catalog has no task publication membership; source defaults remain API-only with recurrence disabled. Hosted service and deployed-client state were not independently checked. |
| Plan, spend controls, usage, quotas, service timeouts, response/egress limits | **Owner-reported in part; remaining Not Run** | The owner reports the Supabase Free plan. Usage, quotas, gateway deadlines, and hosted resource limits remain unverified. |
| Backups, PITR, recovery points, restore options, and restore rehearsal | **Backup and local application-data restore passed; platform recovery incomplete** | The owner reports a fresh public data-only backup. Its checksum and restore were independently verified locally. No hosted PITR/restore configuration, Auth continuity, Storage, or platform recovery was inspected. |
| pg_cron availability/settings/jobs and worker identity | **Owner-reported; hosted execution blocked** | The owner reports pg_cron settings below. The isolated database-native worker test is separate evidence and does not establish hosted connection authentication, timeout, or Cron execution. |
| Production Pages artifact, runtime synchronization, recurrence gate, cached clients | **Not Run** | Source configuration is API-only with recurrence disabled, but deployed artifact and active clients were not checked. |
| Hosted migrations, grants, activation, or deployment | **Not Run by design** | These actions are outside this read-only assignment. |

## Owner-reported hosted findings

The following values and results were supplied by the owner after completing a read-only hosted inspection. The agent did not independently query or validate them:

- PostgreSQL 17.11; eight expected predecessor migrations recorded; thirteen recurrence migrations remain. The deferred `20261109060000_add_private_task_broadcast.sql` migration is absent.
- Existing task/project schemas, constraints, indexes, triggers, policies, application functions, and effective privileges matched the reviewed definitions. No inspected data-integrity violations or recurrence object/role collisions were reported. Raw task publication is disabled.
- Supabase Free plan. The owner reports a fresh application-data backup was created and initially validated.
- Hosted scheduler settings reported: pg_cron 1.6.4 is available but not installed; pg_cron is preloaded; scheduler database `postgres`; `cron.host=localhost`; background workers off; run logging on; maximum 32 concurrent jobs; timezone GMT; `max_connections=60`; `max_worker_processes=6`.

These settings do not establish whether the hosted connection-based scheduler can authenticate to the scheduler database, apply effective statement/lock deadlines, or call the worker with its required identity. The prior local scheduled-worker test used background workers and is not evidence for those hosted conditions. Do not install hosted Cron until a separately authorized local-equivalent connection-mode acceptance and hosted change review are complete.

## Isolated backup restoration and migration rehearsal

**Correction to the prior report revision:** the phrase “restored with application triggers enabled” described the catalog state, not trigger execution. The triggers remained enabled in `pg_trigger`, but the dump's session setting suppressed ordinary trigger execution during import. “No trigger was disabled” means the rehearsal did not alter trigger catalog state; it does not mean the triggers fired.

This rehearsal used the owner-authorized backup only. Its size was 61,747 bytes, SHA-256 matched `CF5F110CBA39E1DC1011A49737398B8801F11E9D62F29E5CBE667A19EB7AF5FE`, and the PostgreSQL dump completion marker was present. Programmatic inspection found two data-only INSERT blocks for `public.projects` and `public.tasks` (25 and 180 rows), plus the dump statement `SET session_replication_role = replica;`. The file contains no schema, migration ledger, roles, function definitions, policies, Auth records, private schemas, Storage objects, or project configuration. No backup contents or identifiers were emitted or written to Git.

A uniquely labeled PostgreSQL 17.11 container used Docker network `none`, no published ports, and no mounts. A minimal local `auth.users`/`auth.uid()` fixture and two placeholder Auth IDs were created solely to satisfy predecessor foreign keys; these do not restore production Auth accounts. The eight approved predecessor migrations were applied first. The dump was then streamed unchanged through `psql`; its `SET session_replication_role = replica;` ran in that import session. No `ALTER TABLE ... DISABLE TRIGGER` statement was present. PostgreSQL therefore suppressed ordinary (`tgenabled='O'`) triggers on the public tables—including `set_task_completed_at` and foreign-key triggers—during import; the separate reference tables had no triggers. The actual catalog triggers were never disabled: the completion trigger remained enabled in `pg_trigger`. The import connection ended afterward, and a new connection reported `session_replication_role=origin`.

The reference schema used tables created with `LIKE ... INCLUDING DEFAULTS`, which do not copy table triggers. It was populated directly from the original dump SQL and therefore held the source row values without application-trigger rewriting. The public data and reference data came from the same backup, but only the public tables had application triggers; `replica` mode suppressed those triggers on public import, while the reference tables had none. A pre-migration complete row-image comparison found zero differences for both projects and tasks. After recurrence migrations, comparison of every pre-existing field again found zero differences and no rows were missing.

The restored counts were 25 projects and 180 tasks across two task accounts (largest 179), matching the owner-reported totals. Additional aggregates below were independently computed from the restored dump/reference, not supplied by the owner: 132 completed tasks; 96 of those completed tasks retain a legacy NULL `completed_at`, 36 have non-NULL `completed_at`, and zero incomplete tasks have a non-NULL completion timestamp (144 total tasks have NULL `completed_at`); 122 tasks have planned dates, eight have due dates, and six have both. All 180 tasks retained non-NULL creation and modification timestamps and ordering positions. Invalid task/project links, invalid project parents, self-parenting projects, and project cycles were all zero.

The exact thirteen recurrence migrations then installed successfully in this order:

1. `20261203000000_add_recurring_task_schema.sql`
2. `20261203010000_add_recurring_task_conversion.sql`
3. `20261203020000_add_recurring_task_outcomes.sql`
4. `20261203030000_add_recurring_task_rescheduling.sql`
5. `20261203040000_add_recurring_task_reconciliation.sql`
6. `20261203050000_add_recurring_series_state.sql`
7. `20261203060000_add_fixed_recurring_rule_revision.sql`
8. `20261203070000_reconcile_closed_recurring_windows.sql`
9. `20261203080000_add_fixed_recurring_series_resume.sql`
10. `20261203090000_add_completion_recurring_rule_revision.sql`
11. `20261207000000_add_completion_recurring_series_resume.sql`
12. `20261207010000_add_recurring_working_set_read.sql`
13. `20261208000000_add_exact_recurring_occurrence_materialization.sql`

The Broadcast migration was not applied. Post-migration checks found all 180 tasks and 25 projects still present, zero differences in the restored pre-existing columns, zero missing rows, zero recurrence metadata on legacy tasks, and zero rows in recurrence series, rules, receipts, restart origins, generation progress, reconciliation budgets, or reconciliation turns. A catalog-driven audit checked all 23 foreign keys across `public`, `project_hierarchy_private`, and `recurrence_private`: zero violations were found. Separate task/project owner, project membership, self-parent and recursive cycle checks also returned zero. All four public application tables had RLS enabled; within `public` and `recurrence_private`, no unvalidated constraints, invalid indexes, or disabled non-internal triggers were found. API roles had no SELECT access to recurrence-private tables and no EXECUTE access to recurrence RPC wrappers. A rollback-only synthetic direct-write attempt against recurrence outcome metadata was rejected with SQLSTATE `42501`; its synthetic row rolled back and the task count remained 180.

A positive-control `INSERT` in a normal new session (`session_replication_role=origin`) supplied a synthetic old completion timestamp for a completed task. The enabled trigger replaced it with `statement_timestamp()`, confirming that an ordinary restore INSERT without the dump’s replica-mode statement would rewrite completed timestamps. The positive-control transaction was rolled back; the original task count remained 180. No Cron extension, scheduler schema, scheduler role, or task publication was installed in the rehearsal database. Source defaults in both `environment.ts` and `environment.prod.ts` keep recurrence disabled. The rehearsal container was removed and the original backup checksum remained unchanged.

This proves restoration of the backed-up public application tables and compatibility with the selected local migration chain. It does not restore or validate Auth continuity, hosted schemas/roles/grants, Storage, Edge Functions, secrets, project settings, actual hosted migration history, PITR, managed service configuration, or production worker behavior.

## Recovery coverage and recommendation

The current `scripts/backup-prod.ps1` data export is scoped to `--data-only --schema public`; this rehearsal confirms it captures the present application `projects` and `tasks`, but recurrence introduces operationally important tables under `recurrence_private`. A future recovery procedure must deliberately include the approved recurrence-private data (receipts and progress state) as well as application tables, while retaining the checked-in migration chain for schema reconstruction. The current backup cannot restore Auth accounts, Auth configuration/continuity, Storage, roles/grants/functions/triggers/RLS, Cron jobs, Edge Functions/secrets, or Supabase project configuration. The local fixture IDs are not substitutes for production identity records.

The initial broader-beta recommendation was to establish backup cadence/RPO, encrypted off-site copies and repeated restore drills. The December 16, 2026 scope correction defers those improvements. For the current two-user recurrence release, Supabase's Free-plan documentation confirms that manual CLI export is available without a plan upgrade, while automatic backups/PITR are not included: [Free plan backups FAQ](https://supabase.com/kb/faqs/platform/free-plan-backups) and [Database Backups](https://supabase.com/docs/guides/platform/backups). Use the manual combined Auth/application SQL procedure in the [backup and recovery runbook](../operations/backup-and-recovery.md), with explicit owner acceptance of manual and same-device recovery limits. Hosted Auth export/restore remains unperformed.

## Owner-run inspection procedure

1. In the owner-controlled Supabase Dashboard, select the intended organization and project. Confirm the project reference is exactly `xvrcqlecgxmttrixvpln`, matching the production source configuration. Record the Dashboard organization/project names privately. Stop if the reference differs or the target cannot be confirmed.
2. Use an already-authorized inspection session whose effective privileges are suitable for read-only inspection. Do not create a role or share credentials, API keys, connection strings, emails, task content, or raw sensitive catalog output. If no appropriate existing read-only path is available, leave the checks blocked and request a separately approved access arrangement.
3. Open [hosted deployment preflight queries](hosted-deployment-preflight-queries.md). Submit the complete transaction wrapper and **one** approved numbered query block together in the same database session. The wrapper sets `BEGIN READ ONLY`, a 1-second lock timeout, a 15-second statement timeout, and `search_path=pg_catalog`, then ends with `ROLLBACK`. Do not split the wrapper across separate Dashboard submissions; if same-session transaction behavior cannot be established, stop.
4. Run the identity/version/privilege block first. Confirm the intended database and role, a compatible PostgreSQL version, `transaction_read_only=on`, and the expected 1-second lock / 15-second statement deadlines and `pg_catalog` search path. Stop on unexpected identity, ineffective read-only mode, insufficient visibility, a timeout, missing prerequisite, or any query error. A restricted or empty result is not proof of security.
5. Continue through the prepared blocks in order, obeying each conditional instruction (for example, only query migration columns or scheduler relations if the preceding existence check confirms them). Read the sizing output and low-load warning before running the recursive hierarchy check; stop if it is not suitable or times out. Compare hosted migration history to the exact ordered 21-file manifest in the integrated acceptance report and compare runtime object definitions; a ledger version alone does not prove source equivalence. Keep the Broadcast migration absent. Do not repair history or schema drift.
6. Obtain separate redacted Dashboard/support evidence for plan and spend limits, API/egress/compute usage, managed service versions, backups/PITR/restore capability, Pages artifact/client versions, and external API exposure settings. SQL cannot establish these platform facts.
7. Provide sanitized pass/fail/blocker summaries and only the minimum redacted evidence needed for review. Keep full catalog/function output private. The owner has completed substantial read-only inspection and supplied the findings in this report; Dashboard usage limits, PITR/restore options, deployed artifact/cache state, and omitted catalog details remain unverified unless separately documented.

The SQL blocks are intentionally SELECT-only and are not an instruction to run application RPCs, write probes, DDL, migration commands, `supabase db push`, or hosted scheduler operations. Do not use a read-only query session to repair or work around denied access. This agent performed no hosted SQL/API calls; the owner-run read-only inspection is reported separately above.

## Remaining activation blockers

No hosted release gate is cleared by this report. Before any separately authorized deployment or activation, remaining requirements include direct verification of migration/schema compatibility and least-privilege RPC allowlists; API gateway and timeout/response-budget evidence; production usage and workload assessment; hosted PITR/recovery options and a backup procedure covering recurrence-private data plus Auth/Storage/platform boundaries; connection-based pg_cron authentication, deadlines and job readiness; API-only and cached-client compatibility; browser/device acceptance; and the recurrence-compatible rollback bundle plus a narrowly scoped conversion/operation kill switch. The local public application-data restore passed but is not full Supabase disaster recovery. Preserve the production recurrence-off state and additive history. Do not enable recurrence or apply migrations as part of resolving this blocked preflight.

## Source references

- [Final local release readiness](recurring-tasks-final-release-readiness.md)
- [Integrated acceptance and exact migration manifest](recurring-tasks-integrated-acceptance.md)
- [Prepared hosted inspection blocks](hosted-deployment-preflight-queries.md)
- [Database-native scheduled-worker evidence](recurring-scheduled-worker-local.json)
- Production source configuration: `src/environments/environment.prod.ts`
