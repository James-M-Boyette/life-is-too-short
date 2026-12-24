# Recurring Tasks — Production Deployment Runbook

Task Priorities Phase 1 and Phase 2 are owner-reported deployed for the private two-user release; this runbook does not independently inspect hosted state. The owner reports 24 installed migrations at the Phase 2 release boundary (8 predecessors + 14 recurrence + 2 priority migrations), a validated application-data export of 152,863 bytes, and a combined Auth/application export containing 14 tables and 157,745 bytes. The current source manifest adds one pending recurrence conflict-compatibility migration, making the recurrence manifest 23 files; after it is separately reviewed and applied, the expected totals are 23 recurrence-installed, 24 priority-installed, and 25 priority-customized. This branch makes no hosted change. See [backup coverage](backup-and-recovery.md) and the [recurrence RPC compatibility report](../verification/recurring-rpc-conflict-compatibility.md).

**Status, December 20, 2026:** This is an operational procedure, not evidence of actions performed by the current feature branch. The owner reports applying the approved recurrence migration set, installing the worker, and verifying API permissions; the server conversion control remains stopped. PR #154 has changed the committed Pages mode to recurrence-aware, but this branch makes no deployment or hosted changes. Supporting evidence remains owner-reported or isolated-local as indicated below.

## Decision and evidence boundary

The MVP and local application/database acceptance are complete. The production rollout is **not ready to activate** until the finite gates below pass. There is no need to upgrade the recorded Free plan: use the accepted owner-operated manual backup process and accept its documented limits. Do not reopen the accepted Auth recovery workstream without evidence of a material defect.

Evidence labels in this runbook are deliberate:

- **Repository/local verified** means source, disposable database, or synthetic harness evidence; it is not live hosted evidence.
- **Owner-reported** means sanitized information supplied after owner-run Dashboard/SQL inspection. The agent did not query hosted state.
- **Owner must verify** means an action for the owner, against the intended project, before the indicated operation.
- **Engineering blocker** means a code/test change is required before that stage can proceed.

Read the [integrated acceptance report](../verification/recurring-tasks-integrated-acceptance.md), [final local readiness report](../verification/recurring-tasks-final-release-readiness.md), [connection-based worker acceptance](../verification/recurring-tasks-connection-cron-acceptance.md), [hosted preflight](../verification/recurring-tasks-hosted-preflight.md), [prepared read-only queries](../verification/hosted-deployment-preflight-queries.md), [worker evidence](../verification/recurring-scheduled-worker-local.json), [recovery design and CLI acceptance](../verification/auth-recovery-design.md), and [backup/recovery runbook](backup-and-recovery.md) for details. This document determines the execution order; it does not replace their evidence or authorize hosted actions.

## Ordered release gates

| Order | Gate and existing evidence | Remaining action and owner | Acceptance / stop condition | Authorization boundary |
| --- | --- | --- | --- | --- |
| 1 | Toolchain and target identity. The pinned CLI is 2.120.0. The owner reports 24 migrations installed at the Phase 2 release boundary; refresh read-only history to confirm that exact state and whether this branch’s compatibility migration is pending. | Owner checks Node, pnpm, CLI, Dashboard organization/project reference, plan, Auth sign-in/registration settings, and repository link. Refresh the read-only migration list and compare it with the current 8+15 manifest. | Versions and target match exactly; live history agrees with the owner-reported 24 installed and this branch’s one pending compatibility migration (or a separately reviewed state) and Broadcast is absent. Stop on a different project, version, migration, missing permission, or ambiguous result. | Dashboard/read-only SQL only. No credentials or query results shared in chat. |
| 2 | Pre-migration recovery. Synthetic pinned-CLI export and transactional restore passed in both schema modes. The owner previously reported a verified production **pre-recurrence** app-only artifact; its contents were not independently inspected. | Owner pauses task/Auth writes and worker activity; creates a new `pre-recurrence` app-only export and combined Auth/application SQL export; verifies exact COPY allowlist, framing/footer, size and SHA-256, and stores both privately on an owner-approved encrypted local volume. | Both exports and private manifests verify; the combined file contains only the exact mode-specific tables. If any check fails, retain privately and stop before DDL. Owner accepts single-device/manual recovery risk. | Production data export requires separate explicit owner authorization. Never send or commit export contents, password data, hashes, or credentials. |
| 3 | Exact migration package. The approved manifest contains 8 predecessor plus 15 recurrence migrations; Broadcast migration `20261109060000_add_private_task_broadcast.sql` is excluded. The new conversion-stop migration is additive; its control is empty and fails closed by default. | Owner uses the checked-in manifest to stage a temporary CLI workdir containing exactly the approved 23 recurrence migrations, verifies each SHA-256, links it only to the confirmed target, and reviews `migration list --linked`. The compatibility migration replaces routines owned by dedicated roles, so run `migration up --linked` only through a database superuser-capable migration identity (the isolated harness uses `supabase_admin`). Verify this capability before production DDL; if the linked CLI identity is not privileged enough, stop and resolve the supported owner-operated execution route before applying the migration. | Before execution: list shows precisely the 8 installed / 15 pending approved migrations and no extra local or remote IDs. After execution: all 23 approved IDs are installed, no pending IDs, Broadcast remains absent. Stop on any partial/nonzero outcome; inspect read-only state before deciding next action. Never use `db push`, edit migration history, or blindly rerun after partial failure. | Production DDL requires separate explicit authorization. CLI `migration up` is not a dry-run; the staged directory is the exact source boundary. The isolated test does not establish the hosted linked role�s effective privilege. |
| 4 | Post-migration integrity/security. The 23-file chain and data-preservation migrations passed isolated verification; owner-reported hosted object inspection exists but live source/runtime was not independently inspected. The migrations deliberately leave client execution closed and the conversion control empty/stopped. | Owner runs the post-migration-only catalog checks, validates source, RLS, trigger/constraint validity, and effective ACLs, verifies the conversion control has no row and no scheduler/job exists, then creates and verifies `recurrence-installed` app-only and combined Auth/app backups. | All 13 recurrence wrappers are non-executable by `authenticated`, `anon`, and `service_role`; private reconciliation is inaccessible to API roles; recurrence remains disabled; conversion control is stopped; no worker job exists; all 23 migrations present, Broadcast absent, and both backups pass. Stop on any privilege, schema, data, policy, or job mismatch. | Read-only checks and new production backups require explicit owner decision; no grant/worker change here. |
| 5 | Worker and service limits. The [connection-based local acceptance](../verification/recurring-tasks-connection-cron-acceptance.md) passed against PostgreSQL 17.11/pg_cron 1.6.4 with network `none`, no published ports, `cron.host=localhost`, background workers off, SCRAM and a private mode-0600 synthetic `.pgpass`. Hosted settings are owner-reported: pg_cron available but not installed, `cron.host=localhost`, background workers off. | Owner confirms the hosted authentication method and supported private credential route, then reviews the scheduler/runner roles, initial cadence, limits and installation plan. After separate authorization, measure bounded representative hosted read-only workloads and actual API deadlines. | Local scheduled authentication/identity, fixed generation, expired Replace, rollback/retry, idempotency, job monitoring and statement/lock cancellation passed. Hosted connection auth/credential provisioning and effective service limits remain unverified. Stop if auth/deadlines/resource ceiling are unknown or exceeded. | Local engineering complete. Hosted inspection/install requires separate explicit authorization. Never put a scheduler password in job text or grant API roles worker execution. |
| 6 | Client activation control. The explicit `production,production-recurring` config is API-only. PR #154 committed `recurrence-aware` in `deployment/production-mode.json`; the owner reports the server conversion control remains stopped. This is distinct from proof that a Pages artifact was published. | Check the live Pages artifact and configured environment only through owner-authorized deployment evidence. Do not change the committed mode as part of the priority feature. The workflow builds both production variants and fails closed on missing or invalid configuration; once recurrence-aware mode appears in main history, ordinary deployment cannot downgrade to task-only. | The deployed artifact matches the reviewed recurrence-aware source, with API-only sync and no raw Postgres Changes fallback. | Deployment verification or config changes require separate owner authorization; this priorities assignment does neither. |
| 7 | Conversion and rollback control. The additive server stop is implemented and locally tested. Its private control table has no initial row and defaults `enabled` to false, so new conversion is denied even to a stale authenticated client; matching committed receipts replay before the series-insert trigger. The shared/exclusive transaction advisory-lock boundary is verified with independent sessions. | Owner keeps the control empty until the separately approved activation point. Enable or emergency-stop only within a transaction holding the exclusive advisory lock `pg_advisory_xact_lock(741123, 20261216)`, using the exact procedure below. The stop waits up to the stated lock timeout for admitted conversions; queued conversions fail after commit. Validate read/manage/safe operations and retry behavior in local acceptance before using this control operationally. | New conversion fails with SQLSTATE `55000` after stop commit; an already-admitted transaction may finish before that boundary; existing converted rows remain intact; safe reads/management/actions and exact receipt retry continue; API roles cannot view or change the control. A timeout/rollback means the stop did not take effect. | Local verification now; production control changes require separate explicit authorization. |
| 8 | Two-user release and monitoring. Local application-to-Auth/TasksStore/PostgREST workflows passed. Browser/device owner acceptance and simultaneous live two-user workflow have not been recorded as complete. | After gates 1–7, coordinate both users, deploy the reviewed recurrence-aware API-only bundle disabled, verify ordinary tasks, then separately authorize exact grants/worker/activation in the approved sequence. Exercise conversion, Complete/Skip/Restore, reschedule, pause/resume/end, Today/Upcoming, recovery and account isolation with the two real users. | Both users can sign in and see only their own tasks; representative recurring paths work; no duplicate/lost tasks; refresh/recovery works; no client fallback or data mutation surprise. Watch read/RPC errors, task counts, worker failures/latency, timeouts and resource-limit errors. Stop activation on any integrity, ownership, repeated timeout, worker, or stale-client issue; preserve recurrence-aware access if any conversion has occurred. | Deployment, grants, worker installation and activation each require separate explicit authorization. No automatic merge/deploy is authorized by this runbook. |

The exact 13-function authenticated allowlist and its **post-grant** expected results are in the recurrence-specific [function owners, settings and executable-rights section](../verification/hosted-deployment-preflight-queries.md#recurrence-function-owners-settings-and-executable-rights). The immediately post-migration query in that same section expects all recurrence API wrappers closed. The conversion control is a private table, not an API RPC; API roles must have no access to it. Do not grant `anon`, `service_role`, `public.catch_up_recurring_tasks(...)`, or `recurrence_private.run_reconciliation_batch(...)` to API roles. The private reconciliation function is scheduler-only; worker identity must follow the least-privilege pattern in the final readiness report.

### Connection-based worker operating procedure

The isolated connection-based test passed, but managed-host authentication and private credential provisioning have not been established. Supabase's pg_cron uses the installed PostgreSQL extension; in connection mode pg_cron needs a valid localhost authentication path and libpq credentials ([pg_cron connection configuration](https://github.com/citusdata/pg_cron/blob/main/README.md), [Supabase Cron](https://supabase.com/docs/guides/cron)). **Do not install the production job until the owner confirms the managed platform supports a narrow secure path.** Prefer a private password file readable only by the PostgreSQL OS process user. If the managed service does not expose an approved way to provision it, accept only a platform-documented localhost trust rule narrowed to the dedicated scheduler role/database/loopback; never broaden authentication or use a project-owner password. If neither is available, this remains a worker activation blocker.

For the private two-user release, the recommended initial cadence is **once per minute** (`* * * * *`). A single invocation calls the existing worker with `(10,4)` under a 10-second statement timeout and 2-second lock timeout; the worker's internal five-second cooperative deadline and existing transaction limits remain authoritative. The cadence is a starting operational choice, not a product guarantee. Review run durations and delayed-work backlog before changing it. Do not create parallel jobs or raise batch sizes to compensate for a failure.

After separate authorization, the owner installs only the already reviewed scheduler and runner roles, verifies their effective rights, then schedules one named transaction. The command contains no password, key or token:

```sql
BEGIN;
SET LOCAL statement_timeout = '10s';
SET LOCAL lock_timeout = '2s';
SET LOCAL ROLE recurrence_cron_runner;
SELECT recurrence_private.run_reconciliation_batch(10, 4);
COMMIT;
```

Create the job as the dedicated login scheduler using the reviewed `cron.schedule` signature and the one-minute schedule. Keep job identity/command details in the operator's private change record. Confirm one active job, the expected `username`, schedule, run status and durations; do not copy command text or raw error messages into public evidence. Supabase exposes job status/history through its Dashboard and `cron.job` / `cron.job_run_details` catalogs. For a read-only query, use the scheduler section of the [hosted preflight](../verification/hosted-deployment-preflight-queries.md), which deliberately omits command and error text.

Rotate the scheduler credential only while its job is paused and no run is active. Update the role verifier and the platform-supported private credential source as one coordinated operator change, then exercise the exact login path and resume only after it succeeds. Never expose the password in shell history, job text, migration source, reports or chat.

To pause new runs, first identify the exact job ID and request deactivation, then verify it is inactive:

```sql
SELECT cron.alter_job(<verified-job-id>, active := false);
SELECT jobid, username, jobname, schedule, active
FROM cron.job WHERE jobid = <verified-job-id>;
```

An already running transaction may finish; confirm no run remains active before rotating credentials, changing role membership or changing the job. For recovery, retain diagnostics privately, inspect task/series/progress state and receipts, and determine whether the bounded transaction committed. Correct only the confirmed authentication/configuration or transient locking cause. Re-enable the same job only after a controlled successful check, then verify the next scheduled result and backlog movement. If commit status or integrity is uncertain, leave it paused and follow the existing receipt/recovery procedure rather than blindly replaying operations. The local induced-interruption test verified rollback of the worker transaction and safe later retry; hosted behavior remains to be confirmed under separate authorization.

### Durable Pages production mode

`deployment/production-mode.json` is the checked-in Pages build selection. It remains `task-only` in this branch and may be changed to `recurrence-aware` only by a separately reviewed, owner-authorized activation transition. The Verify job builds both production variants; Pages builds the selected one. Missing/invalid current configuration blocks the workflow. The resolver compares the candidate with `main` and its configuration history, so an ordinary later push cannot replace an already activated recurrence-aware artifact with task-only. This is a client delivery safeguard; it does not grant database access or authorize activation.

Both artifact publication and deployment jobs are restricted in workflow logic to `push` or `workflow_dispatch` where `github.ref` is `refs/heads/main`; pull requests and manual dispatches from other branches cannot publish. The repository owner must also configure **Settings → Environments → github-pages → Deployment branches and tags** to allow only `main`. This environment restriction protects against older workflow definitions on historical branches that do not contain the current job condition. Review that setting before enabling Pages deployment; no GitHub setting was changed by this work.

## Owner sequence: before production DDL

### A. Check the local tools and target

In a normal owner PowerShell session, from the repository checkout:

```powershell
nvm use 24.22.3
node --version
pnpm --version
pnpm exec supabase --version
```

Expected: Node `v24.22.3`, pnpm `9.15.9`, Supabase CLI `2.120.0`. The direct installed Node binary and CLI were verified locally; pnpm activation through the managed nvm shim was blocked in the agent environment. This is an owner-tooling check, not a recovery-system blocker. If `nvm use` fails, pnpm is unavailable, or any version differs, stop and resolve the local shell selection without upgrading repository dependencies or changing the lockfile. The CLI must not be invoked against a linked hosted target until all target checks below pass.

In Supabase Dashboard, inspect the organization and project name/reference in the project URL and project settings, subscription plan, **Database → Backups** availability/retention/PITR, **Authentication → Providers** (email/password enabled), and **Authentication → Settings** (public sign-up disabled/invitation-only as intended). Confirm the Dashboard project reference matches `supabase/.temp/project-ref`. For the recorded Free plan, do not expect managed backup/PITR; the accepted manual SQL export is the recovery method. Do not copy project keys, password hashes, tokens, or credential values into this repository or a report.

Run only the unanswered read-only blocks from the [hosted preflight query set](../verification/hosted-deployment-preflight-queries.md), one bounded read-only transaction at a time. Confirm database version and exact migration history, runtime function definitions/owners/ACLs, RLS/policies and current scheduler configuration. This is still owner-operated inspection; no agent hosted access is authorized. Stop if current state differs materially from the owner-reported preflight.

### B. Capture the pre-recurrence recovery point

Use the [backup and recovery runbook](backup-and-recovery.md) as the exact procedure and its pinned scripts. Select `pre-recurrence` explicitly for **both** exports. Use the established credential-helper invocation; verify the CLI target prompt against the Dashboard. Pause task and Auth writes, migrations, and worker runs across the app-only and combined exports. The combined CLI SQL export is the coherent Auth/application snapshot; the app-only export supplements it with repository manifest validation. Place artifacts on an owner-approved encrypted local volume and do not paste SQL, hashes or secrets into logs/issues.

The combined export must have exactly these COPY tables before recurrence migration: `auth.users`, `auth.identities`, `public.projects`, `public.tasks`, `project_hierarchy_private.account_guards`. Validate each COPY has a terminating `\.` line, exactly one final `-- PostgreSQL database dump complete` footer follows all COPY sections, and there are no unexpected or duplicate COPY sections. Verify bytes and SHA-256, store them in the private manifest, and verify the hash again before any restore. If Auth settings show other enabled identity features, stop and review; do not expand the allowlist ad hoc.

### C. Stage and apply only the approved migration set

Stage a temporary CLI workdir locally from a clean checkout. After you have verified the Dashboard project reference, replace the placeholder below with that reference. This script reads the repository manifest, hashes the canonical UTF-8/LF migration contents, and copies exactly the 23 approved recurrence files. It stops if the repository link differs or the unique destination already exists. It does not contact Supabase.

```powershell
$repoRoot = (Get-Location).Path
$expectedRef = '<verified-20-character-project-ref>'
$linkedRef = (Get-Content -LiteralPath (Join-Path $repoRoot 'supabase/.temp/project-ref') -Raw).Trim()
if ($expectedRef -notmatch '^[a-z0-9]{20}$' -or $linkedRef -cne $expectedRef) {
    throw 'Dashboard, repository link, and explicit project reference do not match.'
}

$deploymentRoot = Join-Path $env:TEMP ("lits-recurring-deploy-{0}-{1}" -f $expectedRef, [guid]::NewGuid().ToString('N'))
$manifest = Get-Content -LiteralPath (Join-Path $repoRoot 'scripts/backup-migration-manifest.json') -Raw | ConvertFrom-Json
if ($manifest.approvedMigrationFiles.Count -ne 23 -or $manifest.recurrenceMigrationNames.Count -ne 15) {
    throw 'The approved manifest does not have the expected 8+15 inventory.'
}
New-Item -ItemType Directory -Path (Join-Path $deploymentRoot 'supabase/migrations') -Force:$false | Out-Null
New-Item -ItemType Directory -Path (Join-Path $deploymentRoot 'supabase/.temp') -Force:$false | Out-Null
Copy-Item -LiteralPath (Join-Path $repoRoot 'supabase/config.toml') -Destination (Join-Path $deploymentRoot 'supabase/config.toml')
foreach ($entry in $manifest.approvedMigrationFiles) {
    $source = Join-Path (Join-Path $repoRoot 'supabase/migrations') $entry.name
    if (!(Test-Path -LiteralPath $source -PathType Leaf)) { throw "Approved migration is missing: $($entry.name)" }
    $content = [System.IO.File]::ReadAllText($source, [System.Text.Encoding]::UTF8)
    $canonical = $content.Replace("`r`n", "`n").Replace("`r", "`n")
    $bytes = [System.Text.UTF8Encoding]::new($false).GetBytes($canonical)
    $shaProvider = [System.Security.Cryptography.SHA256]::Create()
    try {
        $sha = [BitConverter]::ToString($shaProvider.ComputeHash($bytes)).Replace('-', '').ToLowerInvariant()
    }
    finally { $shaProvider.Dispose() }
    if ($sha -cne $entry.sha256) { throw "Approved migration hash mismatch: $($entry.name)" }
    Copy-Item -LiteralPath $source -Destination (Join-Path (Join-Path $deploymentRoot 'supabase/migrations') $entry.name)
}
[System.IO.File]::WriteAllText(
    (Join-Path $deploymentRoot 'supabase/.temp/project-ref'),
    $expectedRef,
    [System.Text.UTF8Encoding]::new($false)
)
$staged = @(Get-ChildItem -LiteralPath (Join-Path $deploymentRoot 'supabase/migrations') -File -Filter '*.sql')
if ($staged.Count -ne 23 -or (Test-Path -LiteralPath (Join-Path $deploymentRoot 'supabase/migrations/20261109060000_add_private_task_broadcast.sql'))) {
    throw 'Staged workdir is not the exact approved migration set.'
}
"Prepared isolated migration workdir with $($staged.Count) approved files for the verified target."
```

The staged set must be exactly the manifest (8 predecessors + 15 recurrence migrations); the deferred Broadcast migration remains excluded.

The pinned CLI v2.120.0's `--workdir` flag reads the temporary link and configuration. Keep `$deploymentRoot` for the read-only list, then the separately authorized migration-up command below. Retain the temp directory until post-migration verification is complete; afterward, remove only this uniquely named directory if its resolved path is still under `$env:TEMP`.

The 15 recurrence files, in approved application order after the eight predecessors, are:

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
14. `20261216000000_add_recurring_conversion_emergency_stop.sql`
15. `20261221000000_fix_recurring_rpc_conflict_sqlstates.sql`
11. `20261207000000_add_completion_recurring_series_resume.sql`
12. `20261207010000_add_recurring_working_set_read.sql`
13. `20261208000000_add_exact_recurring_occurrence_materialization.sql`
14. `20261216000000_add_recurring_conversion_emergency_stop.sql`

The last migration creates a private empty-by-default conversion control (`enabled` defaults to false) and an insert trigger. Empty means stopped. No API role can read or modify the control; only a separately authorized database-owner action can enable new conversions. Conversion attempts acquire a transaction-scoped shared advisory lock before checking the control. The owner stop/re-enable operation takes its exclusive partner, making a successful stop commit the boundary: a conversion already admitted may finish first, and conversions queued behind the stop observe the disabled state and fail. If the stop cannot acquire the lock before its timeout, it has not taken effect; inspect and retry only under the approved stop procedure.

After confirming the staging directory contains exactly 22 migration SQL files, define this Windows PowerShell 5.1-compatible native-process wrapper. It restores the caller's error preference, captures the exit code immediately from pnpm, and fails closed on launch errors or a nonzero exit:

```powershell
function Invoke-RequiredMigrationCli([string[]]$Arguments, [string]$Action) {
    $savedPreference = $ErrorActionPreference
    $exitCode = $null
    try {
        $ErrorActionPreference = 'Continue'
        & pnpm exec supabase @Arguments
        $exitCode = $LASTEXITCODE
    }
    catch {
        throw "Could not start the pinned Supabase CLI for $Action. Stop without proceeding."
    }
    finally {
        $ErrorActionPreference = $savedPreference
    }
    if ($null -eq $exitCode -or $exitCode -ne 0) {
        throw "The pinned Supabase CLI failed during $Action (exit $exitCode). Stop and inspect the target before any retry."
    }
}

Invoke-RequiredMigrationCli -Arguments @('--workdir', $deploymentRoot, 'migration', 'list', '--linked') -Action 'the read-only migration list'
```

Stop unless the strict table shows exactly the approved 8 installed predecessor IDs and 14 pending recurrence IDs, with no unknown local/remote rows and Broadcast absent. Save sanitized evidence privately. After separate explicit production-DDL authorization, apply only this staged list:

```powershell
Invoke-RequiredMigrationCli -Arguments @('--workdir', $deploymentRoot, 'migration', 'up', '--linked') -Action 'migration up'
```

The pinned v2.120.0 command was verified locally to support `migration up --linked`; it has no dry-run mode. The staged directory is therefore essential. The wrapper checks the native exit code before subsequent steps can continue. On any nonzero exit, partial migration, or mismatch, stop. Do not rerun blindly, edit the ledger, or use `supabase db push`. Resolve the state from read-only inspection and reviewed source before any further command.

## Owner sequence: after migrations, before recurrence activation

1. Immediately after migration, run the **post-migration / pre-grant** query in the recurrence-specific preflight section. Confirm all 13 public recurrence wrappers remain closed to `authenticated`, `anon` and `service_role`; `catch_up_recurring_tasks` and the private batch function are also closed to API roles. Confirm `recurrence_private.conversion_controls` is empty (the default stop), API roles cannot access it, the guard trigger is enabled, worker roles/jobs are absent, recurrence is still disabled, the exact 23 migrations are installed, and Broadcast is absent. Check schemas, definitions, owners, constraints and RLS separately. Stop if any wrapper is executable by an API role before grants.
2. While recurrence remains disabled and the worker remains stopped, capture app-only and combined Auth/application exports in `recurrence-installed` mode. Run the local verifier, exact COPY-set/framing/footer checks, and private hash manifest procedure. Require every expected durable recurrence COPY section; `recurrence_private.conversion_controls` is operational state and is intentionally excluded even when the source is enabled. Stop if any durable table is absent or any unexpected table appears.
3. Complete engineering gates 5–7 above. Local connection-based pg_cron authentication is now proven in the disposable harness, but the hosted role-authentication and private credential-provisioning route, hosted API timeouts and resource ceilings remain unverified. PostgreSQL settings alone do not establish API proxy deadlines. The production build mode remains task-only until separately authorized; do not enable conversion control during this stage.
4. With separate approval, install the minimally privileged scheduler role/job only after connection-auth, effective execution deadlines, bounded cadence and interruption/idempotence are accepted. Record exact job identity/command privately. Verify due fixed generation and expired Replace handling through the hosted database without granting worker execution to API roles.
5. Only after the worker and client prerequisites are accepted, and with separate grant authorization, apply the exact 13-function authenticated allowlist from the recurrence-specific preflight section. Run the **post-grant** query: only those 13 functions should be executable by `authenticated`; every listed function stays denied to `anon` and `service_role`; `catch_up_recurring_tasks` and private reconciliation stay denied to all API roles. Worker execution remains controlled by the separately reviewed scheduler/runner roles, never API grants. Stop on any extra or missing effective privilege; do not enable the client yet.
6. Publish the recurrence-aware, API-only Pages artifact only through the separately approved mode transition. Verify both users' ordinary task workflows and compatibility while the database conversion control remains empty. Once recurrence-aware mode is committed, routine Pages builds preserve it and reject task-only rollback. No private cohort or branch-preview canary exists for static Pages; coordinate both users for the release.
7. After the separate go decision, enable the conversion control as the final conversion-specific server gate. As the database owner, execute only after verifying the target and recording authorization:

   ```sql
   BEGIN;
   SET LOCAL lock_timeout = '30s';
   SELECT pg_advisory_xact_lock(741123, 20261216);
   INSERT INTO recurrence_private.conversion_controls(singleton, enabled)
   VALUES (true, true)
   ON CONFLICT (singleton) DO UPDATE
      SET enabled = true, updated_at = clock_timestamp();
   COMMIT;
   ```

   Verify one enabled row. To stop new conversions, use the exclusive advisory lock in a transaction and wait for the commit boundary:

   ```sql
   BEGIN;
   SET LOCAL lock_timeout = '30s';
   SELECT pg_advisory_xact_lock(741123, 20261216);
   DELETE FROM recurrence_private.conversion_controls WHERE singleton = true;
   COMMIT;
   ```

   The exclusive lock waits for conversions already admitted under a shared lock; those transactions may finish before the stop commits. A new conversion waiting behind the stop sees the empty table after commit and fails closed. A timeout or rollback means the stop did not commit; do not claim it is active. Matching committed conversion receipts are checked before the guard and remain replayable while stopped. The private table and lock helper cannot be directly controlled through PostgREST. Neither enabling nor stopping has been run against hosted Supabase.
8. Monitor task/series integrity, owner isolation, working-set refreshes, RPC denials/errors, API timeout/resource errors, worker duration/failures and recovery retries. The current database response ceiling is 32 MiB and the working-set contract has a 25-second statement timeout. Local full-response measurements were 4.36 MB at 5,000 tasks, 25.93 MB at 30,000 tasks (77.3% of ceiling), and explicit failure at 40,000; hosted gateway limits and workload performance remain unknown. Treat SQLSTATE `54000`, timeout, incomplete response, any RLS/ownership anomaly, or repeated worker failure as stop signals; do not accept partial snapshots.

## Rollback and stop rules

Before any task is converted, a previous compatible task-only client may be restored while retaining the additive schema. Once recurrence data exists, **never** deploy a task-only client or disable the global recurrence-aware read/management/recovery path. Preserve recurrence history and continue safe occurrence operations. Disable new conversions with the exclusive-lock transaction above; this server-side guard rejects stale clients but allows exact replay of an already committed conversion receipt. Pause/stop faulty worker activity without dropping data. Restore a previous recurrence-aware client version if required. Do not reverse migrations or delete recurrence rows as a rollback shortcut. The guard is locally rehearsed; production migration and control actions remain separately authorized and unperformed.

Stop before each separately authorized boundary if project identity, migration history, backup verification, function ownership/grants, resource/timeouts, worker identity, or client configuration is uncertain. An error is not permission to retry a possibly committed mutation or to widen privileges. Preserve private diagnostics and use the existing receipt/recovery procedures.

## Deferred beyond this two-user release

Automated Auth backups; off-device/cloud copies; backup scheduling/retention; comprehensive disaster-recovery automation; session preservation; Broadcast; scheduled Pause/resumption; persistent recurring ordering; and wider-beta cost, support, privacy and onboarding systems remain deferred. They are not hidden prerequisites for the scoped release. Physical device/browser acceptance is a final owner check for the two actual users, not a generalized accessibility certification.
