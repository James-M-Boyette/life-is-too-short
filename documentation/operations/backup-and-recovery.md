# Application Database Backup and Recovery

**Status:** Proposed owner-operated process. The script is not permission to connect to hosted Supabase or to change hosted state. Supabase documents that Free projects do not receive automatic database backups; manual CLI exports are the supported no-upgrade path. For the current two-user recurrence release, the owner should verify the Dashboard plan/backup state, create and protect a manual SQL recovery export, and accept that automated cadence/retention and off-device copies are deferred. Each use of a linked hosted target still requires owner authorization.

Supabase's [Free plan backup FAQ](https://supabase.com/kb/faqs/platform/free-plan-backups) says Free projects do not have automatic database backups and can back up manually through the CLI. The [database backup guide](https://supabase.com/docs/guides/platform/backups) says daily managed backups are provided for Pro, Team, and Enterprise plans; PITR is a paid add-on. The production project is recorded as Free in the owner-reported [hosted preflight](../verification/recurring-tasks-hosted-preflight.md). Recheck the live Dashboard manually, but do not plan a Pro upgrade for this procedure.

## Coverage

Run `scripts/backup-prod.ps1` from the repository checkout. It creates one data-only logical export with the pinned Supabase CLI, selecting `public`, `project_hierarchy_private`, and `recurrence_private` in a single `db dump` invocation. PostgreSQL logical dump uses one database snapshot for all selected schemas. The dump is validated and a versioned `backup-manifest.json` is written before the uniquely named staging directory is promoted to `app-data-*`.

The expected table inventory is explicit and selected independently of the dump. The pre-recurrence mode requires `public.projects`, `public.tasks`, and `project_hierarchy_private.account_guards`. Recurrence-installed mode additionally requires seven durable recurrence tables: `public.recurring_series`, `public.recurring_rule_versions`, and five tables in `recurrence_private` (`action_receipts`, `completion_restart_origins`, `generation_progress`, `reconciliation_budgets`, and `reconciliation_turns`). The separate `recurrence_private.conversion_controls` table is operational availability state, not user data: both backup procedures exclude its rows, even when enabled. Its migration reconstructs it empty with `enabled DEFAULT false`, so a replacement starts stopped while durable recurrence rows and receipts are preserved. The mode is an operator-supplied expectation about installed schema, not whether recurrence is enabled for application users. Before export, the script compares the supplied mode to an independently observed `supabase migration list --linked` baseline: eight predecessor migrations; all 23 approved recurrence migrations; those 23 plus the Phase 1 task-priority migration (`priority-installed`, 24 total); or the further Phase 2 customization migration (`priority-customized`, 25 total). Priority customization adds durable `public.task_priority_preferences` alongside `public.task_priorities`. Partial, intermediate, unknown, and Broadcast-installed states fail pending review. The script repeats linked-target and migration-history checks after export; migration history must not change during backup. These separate observations do not prove one atomic snapshot with `pg_dump`, so concurrent schema changes are operationally prohibited. A partial schema or unexpected table fails closed. The bounded COPY validator requires one complete section for every expected durable table, including empty tables, followed by the PostgreSQL completion marker.

The migration-list parser accepts the pinned CLI's three-column `Local | Remote | Time (UTC)` text table, including its newer backtick-wrapped identifiers, empty cells, and timestamps. It validates every nonblank row, timestamp, identifier, duplicate, exact local inventory, and exact remote baseline; malformed rows are not skipped. The complete owner-supplied diagnostic passes strict parsing and establishes 22 local migration IDs, eight installed remote migrations, thirteen pending approved recurrence migrations, and one deferred Broadcast migration. The initially reported missing migration was a transcription error in the test fixture, not an owner repository or hosted-history discrepancy. Details and regression evidence are in the [migration-list compatibility report](../verification/backup-migration-list-parser.md).

Although pinned CLI help advertises global `--output-format json`, an actual migration-list JSON response has not been verified against a connected synthetic ledger. The backup continues using and strictly validating the captured text format; do not switch formats based on help output alone. The actual pinned CLI database dump has been exercised through Windows PowerShell 5.1 against a disposable internal-network PostgreSQL target, while the separate host-to-container migration-list connection could not be tested because Docker Desktop did not activate the requested loopback port binding.

The schema is reconstructed from the exact version-controlled migration files recorded with names and SHA-256 digests in the manifest. Migration source hashes use canonical UTF-8 content with LF line endings. The recurring-task local-acceptance manifest remains the eight application predecessors plus fifteen recurrence migrations (23 total) and deliberately excludes `20261109060000_add_private_task_broadcast.sql`. The Phase 1 and Phase 2 priority migrations are separately hashed and allowlisted; Phase 2 adds the separately hashed customization migration; the conflict-compatibility migration is the fifteenth recurrence migration and changes only existing function definitions. Do not edit an allowlist to skip a migration or application table without a separately reviewed recovery decision.

The export includes app data and selected project-hierarchy coordination rows. In recurrence-installed mode, it excludes only the operational conversion-control row. `priority-installed` additionally exports `public.task_priorities`, the durable owner definitions, with task and series references. `priority-customized` also exports `public.task_priority_preferences`, preserving each owner's automatic-assignment choice and revision. The customization migration creates default-on preferences for owners before the migration and for future Auth users. The custom preference is durable user configuration, unlike the conversion-control state. Priority tables are absent from earlier modes. The export does not include schema definitions, migration-ledger rows, roles, ACLs, Auth, Storage object bytes, Cron jobs, Edge Function deployment/secrets, project settings, or other managed service state. The exported public/private durable tables come from one coherent database snapshot, but that snapshot does not make external platform components atomic with it.

`project_hierarchy_private.account_guards` is included even though its current rows can often be reconstructed from project owners: it participates in concurrency protection, and the backup must preserve private coordination state until a reviewed recovery procedure demonstrates safe regeneration. Recurrence receipts, completion restart origins, generation progress and reconciliation turns are durable correctness state and must not be discarded. The reconciliation budget table is included too; its counters are bounded/prunable runtime state, but retaining it avoids treating internal state as disposable without evidence. On restore, expired transaction budget records may be pruned only through the existing bounded worker/maintenance behavior.

## Create a backup

1. In Supabase Dashboard, confirm the organization and exact project reference for the intended project. Confirm that the repository's `supabase/.temp/project-ref` agrees.
2. From a clean repository checkout, invoke the normal command with the expected 20-character project reference and independently established installed-schema mode:

   ```powershell
   pnpm run backup:prod -- -ExpectedProjectRef '<project-ref>' -ExpectedSchemaMode recurrence-installed
   ```

3. The script compares that value with the local link, then asks for the same value interactively. It exits before calling the CLI on a missing/mismatched link or an incorrect confirmation. The operator must inspect the Dashboard and migration history to choose `pre-recurrence` or `recurrence-installed`; the script independently compares that expectation to the exact linked migration baseline. It verifies the locked CLI is version `2.120.0`, runs from this repository root with the repository's pinned pnpm and CLI, invokes one data-only export for the schemas required by the selected mode, verifies target and installed migration history both before and after, validates all expected table sections and dump termination, and records expected versus observed coverage, source provenance, baseline, bytes and SHA-256. Relevant migration, CLI manifest, package and lockfile changes must be committed before export. The before/after history checks are not a common transaction with the dump, so do not run migrations or schema edits concurrently.

   The wrapper isolates native process handling: it parses only standard output, discards standard error rather than persisting CLI diagnostics, and fails on missing commands, launch errors, or any nonzero exit code. This avoids Windows PowerShell 5.1 treating informational stderr as a terminating error when strict error handling is enabled. The script restores the caller's error preference and working directory after invocation. See the [Windows native-command verification](../verification/backup-native-command-handling.md).
4. Treat only an `app-data-*` directory with a `backup-manifest.json` whose `status` is `complete_validated` as a completed export. A `.partial-*` directory or a `failed_or_partial` manifest is **not restorable**. Preserve failed evidence for investigation, but do not mistake it for a valid backup. The script uses a timestamp plus a random identifier and never overwrites a previous directory.
5. Keep the original export and manifest together. Verify the dump hash later with:

   ```powershell
   powershell -NoProfile -File .\scripts\backup-prod.ps1 `
       -ExpectedProjectRef '<project-ref>' `
       -ExpectedSchemaMode recurrence-installed `
       -VerifyBackupDirectory '<backup-directory>'
   ```

   This verifies manifest status/version, expected target/mode, clean source provenance, exact approved migration hashes and installed/pending/excluded baseline, expected-versus-observed table coverage, file size, SHA-256 and COPY framing. A mismatch invalidates the artifact.

The existing external `Invoke-WithLitsSupabaseCredentials` DPAPI helper can continue to wrap the `pnpm run backup:prod ...` process as before. This task did not open, decrypt, change or copy that helper or any production credential. DPAPI protection of a credential is not encryption of the SQL dump. The manifest's SHA-256 detects accidental change; it does not provide confidentiality or authenticate storage against an attacker who can replace both files.

## One-command full backup

For the owner-operated combined application and Auth recovery point, use PowerShell 7 from the repository root. Activate the already installed Node 24 through the existing Windows version manager first; the command fails closed if Node 24 or the pinned package tools are not active:

```powershell
pnpm backup:full
```

The command automatically dot-sources the external helper at `%LOCALAPPDATA%\LifeIsTooShort\lits-supabase-dpapi.ps1` and uses its established `Invoke-WithLitsSupabaseCredentials { ... }` contract. It does not copy or inspect credentials. It checks Node 24, pnpm 9.15.9, Supabase CLI 2.120.0, Docker availability and the local project link before export. The existing Windows PowerShell 5.1 `backup-prod.ps1` performs the one explicit interactive confirmation and validates the application artifact. The wrapper then reuses that confirmed target for the combined export and checks the link again.

The target migration IDs must exactly match one known mode; partial, unknown, unexpected and Broadcast-installed inventories fail closed. For the expected current `priority-customized` baseline this is 25 installed approved migrations. The app dump must contain exactly 12 durable application COPY sections. The combined dump must contain those same 12 plus `auth.users` and `auth.identities`, exactly 14 sections. The Auth and operational exclusions are centralized in [`scripts/backup-contract.ps1`](../../scripts/backup-contract.ps1), including `auth.mfa_recovery_codes`, `auth.oauth_authorizations`, and `recurrence_private.conversion_controls`. Broadcast remains excluded.

Both artifacts are created in a unique timestamped directory protected to the current Windows account and SYSTEM. ACL readback rejects any other allow identity, any partial grant (including read-only grants), or missing inheritance to exported files and child directories. If the destination cannot retain those permissions, export stops before publishing. The combined dump is checked for exact table coverage, COPY terminators, the completion marker, file size and SHA-256. A complete full manifest is written only after those checks and offline verification of the app-only manifest. Failed work remains under `.partial-full-*` and is explicitly not a backup.

Verify an existing completed full backup without hosted access or credentials:

```powershell
pnpm backup:verify-full -- 'D:\path\to\full-backup-YYYYMMDD-HHMMSS-<id>'
```

This validates both dumps' hashes, sizes and expected COPY sections, plus the embedded app backup's historical-compatible manifest. It does not restore data or prove recovery fidelity. Keep the artifacts private because the combined file includes Auth credential material. See the [automation verification report](../verification/full-backup-automation.md). No hosted export was run for this change.

## Protect and retain backups

The dump contains private task descriptions, project names, account UUID references and recurrence history. Do not commit it, attach it to an issue/PR, or send it to an unapproved service. Windows BitLocker protects only the local device while its volume is locked; it does not protect a file copied to an unencrypted drive or provide off-device recovery.

For the immediate two-user beta, this project has deferred off-device backup integration and automated retention. Keep any manually downloaded recovery artifact on an owner-approved encrypted device, do not commit it or expose it in logs, and recognize that this does not protect against loss of that device. An encrypted off-device copy and independently recoverable decryption secret are wider-beta improvements, not prerequisites imposed by this assignment. The owner must explicitly accept the single-device and manual-recovery limits before recurrence activation.

Possible later operating targets (deferred; not requirements for this two-user release):

- **Frequency:** weekly while the two-user beta is low-churn; immediately before any production recurrence migration, grant change, worker change, or other risky database operation. Increase to daily if losing one week of user changes is unacceptable.
- **RPO:** seven days with weekly copies, or one day with daily copies. These are maximum data-loss windows, not platform guarantees.
- **Retention:** four weekly and three monthly encrypted off-device recovery points, plus the newest seven daily copies if daily backup is selected.
- **RTO:** one business day for a rehearsed application-data restore into a replacement database, excluding Supabase support, Auth recovery, user communications, and platform provisioning time.

These targets are examples for a later operational review. No schedule, retention, storage provider, RPO/RTO service target, or deletion automation is selected for the current assignment. Confirm egress and storage quotas before increasing backup frequency; a full logical export transfers the selected tables each time.

## Restore safely

There is no automated production restore command. A restore is a controlled recovery operation, not a test to run against the current project.

1. Confirm incident authority, freeze or account for writes, select a **new isolated target**, confirm the target reference, and verify the manifest status and SQL hash. Never restore over the source project to test a backup.
2. Provision the compatible Supabase/PostgreSQL version and required managed Auth schema/role prerequisites. Reconstruct the schema matching the manifest's **installed baseline**: for `pre-recurrence`, apply the eight predecessor migrations only; for `recurrence-installed`, apply all eight predecessors and fourteen approved recurrence migrations. The manifest's available-source list is not evidence that every listed migration was installed in the export target. The emergency conversion-control migration creates an empty table with `enabled DEFAULT false`; conversion availability rows are intentionally absent from exports. Apply any later schema upgrade only as a separately authorized and reviewed operation after data restore. Do not apply the deferred Broadcast migration as part of this release manifest.
3. Review target default privileges, migration role, owners, RLS, constraints and RPC grants before importing user data. A Supabase CLI data-only dump is not a schema/ACL/role backup; target defaults must not silently broaden client access.
4. Restore the one SQL file as a single transaction where the target supports it. The pinned Supabase CLI 2.120.0 output exercised for this workflow begins with `SET session_replication_role = replica;` and ends with `RESET ALL;`; during COPY import, this suppresses ordinary triggers, including foreign-key triggers, while leaving their catalog definitions enabled. The import process then ends, and the independent follow-up connection reports `session_replication_role = origin`. Verify the exact dump first; after import, explicitly audit all foreign keys, same-owner project/task relationships, hierarchy acyclicity, recurrence provenance, unique slots and receipt/origin relationships. Do not remove or edit the completion timestamp trigger to make a restore pass.
5. Compare synthetic or authorized aggregate counts and immutable field hashes against the manifest/reference. Preserve original task/project IDs, all task columns, series/rule/outcome history, cursor/progress, receipt and restart-origin state. Verify empty tables remain empty and present. Test an ordinary completed-task insert in a rolled-back transaction to prove normal `completed_at` trigger execution, and verify the normal trigger catalog state.
6. Run the local/native integration and recurrence acceptance suites against the restored target, including duplicate request replay and reconciliation idempotency. Keep writes frozen until the application points to the target and all post-restore checks pass.

The Phase 1 synthetic restore rehearsal reconstructed the exact approved schema chain in a separately initialized disposable PostgreSQL container, then restored the three-schema application data. The harness validated all 23 selected-schema foreign keys, compared row images and schema/security catalogs, replayed an actual Skip receipt, generated one due occurrence after restore, and confirmed a second worker run was idempotent. A positive-control insert confirmed ordinary trigger behavior after import. That rehearsal alone is not Auth continuity or full Supabase disaster recovery. A separate [synthetic Auth/PostgREST acceptance](../verification/auth-recovery-design.md) now demonstrates persistent account/identity restoration and reauthentication on compatible local Supabase service images, but does not prove a hosted export or restore.

## Auth and managed platform recovery

The current production application-data workflow selects only `public`, `project_hierarchy_private`, and `recurrence_private`; it does not select `auth` and does not recover user identities. Do not use placeholder Auth users as proof of account recovery. Current Supabase CLI documentation describes excluding managed schemas such as `auth` by default. A v2.120.0 local dry-run in the Auth recovery report generated a default `pg_dump` plan whose exclusion list did not name `auth`, and an explicit `--schema auth` plan selected it. That dry-run did not connect or export data and conflicts with the current general documentation. Until the pinned version is exercised against an Auth-populated disposable project, rely on the current backup's explicit schema allowlist: Auth is absent.

Supabase documents that Auth users, hashed passwords, and other Auth tables can be migrated using a full Dashboard `.backup` or SQL export/import. Restoring `auth.users` and linked identity rows with their original IDs preserves the IDs referenced by `projects`, `tasks`, and recurring ownership rows; Auth and application data must correspond to the same recovery boundary. The hosted project is recorded as Free, so plan on manual CLI export rather than a managed same-project recovery point. The combined SQL export is intended for restoring to a compatible replacement project; do not import into the active source. See [Supabase's Auth migration guidance](https://supabase.com/kb/troubleshooting/migrating-auth-users-between-projects) and the [Auth recovery design](../verification/auth-recovery-design.md).

The synthetic acceptance demonstrated retaining two synthetic user UUIDs, email identities and password authentication by restoring selected persistent Auth rows into a matching local GoTrue schema alongside app data. It used actual local GoTrue and PostgREST services; it was not an Auth export from a hosted project, an Angular AuthStore recovery, or a full Supabase disaster-recovery rehearsal. No production Auth data or backup contents were accessed. The production app-data script still omits Auth and was not changed by this assignment.

### Historical manual SQL export procedure (superseded)

> **Do not run the manual code blocks in this historical section.** The supported owner workflow is now `pnpm backup:full` above. The embedded PowerShell validator examples are retained only as review evidence; the command loads the shared implementation from `scripts/backup-contract.ps1` and no longer requires copying/loading a function from Markdown.

Supabase's current [Free plan backup FAQ](https://supabase.com/kb/faqs/platform/free-plan-backups) says Free projects have no automatic database backups and supports manual CLI exports. Its [database backup guide](https://supabase.com/docs/guides/platform/backups) places automatic daily backups on Pro/Team/Enterprise and PITR on paid plans. A Pro upgrade is not needed for the manual workflow below.

Before relying on a Dashboard restore feature, inspect these items in the owner-controlled Dashboard:

1. In the organization billing/plan view, confirm the project remains Free.
2. Open the selected project's **Database → Backups** page. Record privately whether it shows any recovery points, the newest timestamp, retention, and an available restore/download action. Also inspect the displayed PITR status/add-on. Under the recorded Free plan, expect no managed daily backup or PITR; if the Dashboard offers different behavior, confirm its scope and retention with Supabase before relying on it.
3. In **Authentication → Sign In / Providers** (Dashboard labels can move), verify which providers, MFA, SSO, and identity types are active. This written minimum assumes the existing two-user email/password setup. If another provider, MFA, passkeys, SSO, or custom Auth hook is active, stop and review its tables/configuration before using this subset.
4. Confirm the project reference privately against `supabase/.temp/project-ref` and the source configuration. Do not put credentials or raw Dashboard output into the recovery report.

If the Dashboard has no usable managed recovery point, the owner can take one manual SQL export without changing plans or the production backup script. The exact pinned Supabase CLI v2.120.0 export/transactional-restore path was exercised through Windows PowerShell 5.1 in both schema modes against synthetic Auth/PostgreSQL/PostgREST stacks. The documented command below additionally requires an owner-confirmed project and write freeze; no hosted export or restore was run. See the [Auth recovery report](../verification/auth-recovery-design.md) for evidence and release order.

#### Prerequisites and protected destination

- Windows PowerShell 5.1, Node.js 24 configured for this checkout, repository-pinned pnpm 9.15.9 / Supabase CLI 2.120.0, Docker Desktop for CLI `db dump`, the existing repository link to the intended project, and the existing external DPAPI credential helper.
- A PostgreSQL 17 `psql` client is required for a future SQL restore. Supabase's Windows migration guide documents installing PostgreSQL and adding its `bin` directory to `PATH`; do not install tooling as part of this documentation change. Check `psql --version` and stop if it is unavailable or incompatible.
- Choose a unique folder outside the repository on an owner-approved BitLocker-protected volume, for example under `D:\Coding - Code Files\+_DATA_BACKUPS\LifeIsTooShort`. Before creating it, inspect `manage-bde -status D:` and confirm protection is on for the destination volume. If not, stop and select an approved encrypted destination. Auth SQL contains email addresses, stable UUIDs, account metadata, identities, and password hashes; never write it to an unencrypted temp folder, repository, CI artifact, or shared log.
- A single combined `pg_dump` reads Auth and application data from one coherent PostgreSQL snapshot. If you also want the app-only validated export to match that exact state, coordinate a short freeze with both users and ensure there are no task edits, completions, sign-up/account changes, migrations, or worker runs until both exports finish. If writes cannot be paused, keep the combined dump as the coherent recovery point and treat the app-only verified dump as a separate app recovery point. Never run migrations concurrently with either export.
- The tested GoTrue v2.197.0 schema exposed 27 Auth tables. This recovery exports only `auth.users` and `auth.identities`; exclude the other 25 listed below, including audit, provider, MFA, SSO, SCIM, WebAuthn, instance, session, token, and migration tables. The exact COPY allowlist below fails closed if a new or unexpected table with data appears in a CLI dump. If Dashboard shows a non-email/password Auth feature, stop rather than expanding the export ad hoc.

#### Owner-run procedure

Run from the repository root in the PowerShell session where the external DPAPI helper is available. Use the helper's already established invocation form around each `pnpm` child command; its source/signature is outside this repository, so do not guess a new wrapper or paste a database password/token into a command line. The commands below contain no credentials.

```powershell
$ErrorActionPreference = 'Stop'
$repoRoot = (Resolve-Path '.').Path
$expectedRef = '<project reference verified privately in Dashboard>'
$schemaMode = 'recurrence-installed'
$appSchemas = if ($schemaMode -ceq 'pre-recurrence') {
    'public,project_hierarchy_private'
}
else {
    'public,project_hierarchy_private,recurrence_private'
}
$dumpSchemas = "auth,$appSchemas"
$excludedAuthTables = @(
    'auth.audit_log_entries',
    'auth.custom_oauth_providers',
    'auth.flow_state',
    'auth.instances',
    'auth.mfa_amr_claims',
    'auth.mfa_challenges',
    'auth.mfa_factors',
    'auth.mfa_recovery_code_sets',
    'auth.mfa_recovery_codes',
    'auth.oauth_authorizations',
    'auth.oauth_client_states',
    'auth.oauth_clients',
    'auth.oauth_consents',
    'auth.one_time_tokens',
    'auth.refresh_tokens',
    'auth.saml_providers',
    'auth.saml_relay_states',
    'auth.schema_migrations',
    'auth.scim_tokens',
    'auth.scim_users',
    'auth.sessions',
    'auth.sso_domains',
    'auth.sso_providers',
    'auth.webauthn_challenges',
    'auth.webauthn_credentials'
)
$excludedOperationalTables = if ($schemaMode -ceq 'recurrence-installed') {
    @('recurrence_private.conversion_controls')
}
else {
    @()
}
$backupRoot = 'D:\Coding - Code Files\+_DATA_BACKUPS\LifeIsTooShort'
$runDirectory = Join-Path $backupRoot ('manual-auth-' + (Get-Date -Format 'yyyyMMdd-HHmmss'))
$linkFile = Join-Path $repoRoot 'supabase\.temp\project-ref'

if ($expectedRef -notmatch '^[a-z0-9]{20}$') { throw 'Project reference is invalid.' }
if (!(Test-Path -LiteralPath $linkFile -PathType Leaf)) { throw 'Repository has no linked project.' }
$linkedRef = (Get-Content -LiteralPath $linkFile -Raw).Trim()
if ($linkedRef -cne $expectedRef) { throw 'Dashboard target and repository link do not match.' }
if ((pnpm --version).Trim() -cne '9.15.9') { throw 'Unexpected pnpm version.' }
if ((pnpm exec supabase --version).Trim() -cne '2.120.0') { throw 'Unexpected Supabase CLI version.' }

New-Item -ItemType Directory -Path $runDirectory -ErrorAction Stop | Out-Null
```

If the installed CLI help does not list `--schema`, `--exclude`, `--use-copy`, `--file`, `--linked`, and `--data-only`, stop. Do not upgrade the CLI to make the command work.

1. Run the existing checked application export while the write freeze remains in place. Use the precise installed migration mode. Before recurrence migrations this is `pre-recurrence`; after the approved 8 predecessor + 15 recurrence migrations, use `recurrence-installed`.

   ```powershell
   pnpm run backup:prod -- -ExpectedProjectRef $expectedRef -ExpectedSchemaMode $schemaMode -BackupRoot $runDirectory
   if ($LASTEXITCODE -ne 0) { throw 'Application-data export failed.' }
   ```

   The script repeats its linked-target check, asks you to type the project reference after verifying the Dashboard, checks migration history before/after, checks the pinned tool versions, and validates the app dump. Locate the single new `app-data-*` directory under `$runDirectory`, then run the local verifier without any hosted connection:

   ```powershell
   $appDirectories = @(Get-ChildItem -LiteralPath $runDirectory -Directory -Filter 'app-data-*')
   if ($appDirectories.Count -ne 1) { throw 'Expected exactly one new app-data directory.' }
   $appBackup = $appDirectories[0].FullName
   powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\backup-prod.ps1 `
       -ExpectedProjectRef $expectedRef `
       -ExpectedSchemaMode $schemaMode `
       -VerifyBackupDirectory $appBackup
   ```

   Expected verifier output:

   ```text
   Backup verification passed: target, source provenance, expected baseline, COPY framing, size, SHA-256, and schema coverage.
   ```

2. Still inside the established credential-helper invocation, create one combined data-only dump. Explicitly name `auth`; the CLI normally excludes managed schemas by default. The selected app schemas and Auth are read by the same database dump operation. The exclusions omit volatile sessions and token/challenge rows; persistent `auth.users` and `auth.identities` remain included. Use `pre-recurrence` schema list if the recurrence migrations are not installed.

   ```powershell
   $combinedDump = Join-Path $runDirectory 'auth-and-app-data.sql'
   $cliArguments = @(
       'exec', 'supabase', 'db', 'dump', '--linked', '--data-only',
       '--schema', $dumpSchemas, '--use-copy', '--file', $combinedDump,
       '--workdir', $repoRoot
   )
   foreach ($table in $excludedAuthTables) {
       $cliArguments += @('--exclude', $table)
   }
   foreach ($table in $excludedOperationalTables) {
       $cliArguments += @('--exclude', $table)
   }
   $savedErrorActionPreference = $ErrorActionPreference
   try {
       $ErrorActionPreference = 'Continue'
       & pnpm @cliArguments 2>$null | Out-Null
       $dumpExitCode = $LASTEXITCODE
   }
   finally {
       $ErrorActionPreference = $savedErrorActionPreference
   }
   if ($dumpExitCode -ne 0) { throw 'Combined Auth/application export failed.' }
   $linkedAfter = (Get-Content -LiteralPath $linkFile -Raw).Trim()
   if ($linkedAfter -cne $expectedRef) { throw 'Repository link changed during export.' }
   ```

   Immediately check that the link still matches `$expectedRef`; do not publish the CLI's target output or SQL. Locally verify file size, required table headers, and hash without displaying data rows:

   ```powershell
   function Get-CombinedDumpCoverage([string]$Path, [string[]]$ExpectedTables) {
       $found = [System.Collections.Generic.List[string]]::new()
       $completed = $false
       $inCopy = $false
       $dumpHeaderSeen = $false
       $supabasePreambleSeen = $false
       $reader = [System.IO.StreamReader]::new($Path)
       $headerPattern = '^COPY\s+(?:"(?<schemaQuoted>[A-Za-z0-9_]+)"|(?<schemaPlain>[A-Za-z0-9_]+))\.(?:"(?<tableQuoted>[A-Za-z0-9_]+)"|(?<tablePlain>[A-Za-z0-9_]+))\s*\(\s*.+\s*\)\s+FROM\s+stdin;$'
       $footer = '-- PostgreSQL database dump complete'

       try {
           while (($line = $reader.ReadLine()) -ne $null) {
               if (!$dumpHeaderSeen) {
                   if ([string]::IsNullOrWhiteSpace($line)) { continue }
                   if (!$supabasePreambleSeen) {
                       if ($line -ceq '-- PostgreSQL database dump') {
                           $dumpHeaderSeen = $true
                           continue
                       }
                       if ($line -ceq 'SET session_replication_role = replica;') {
                           $supabasePreambleSeen = $true
                           continue
                       }
                       throw 'Unsupported dump format before the PostgreSQL header.'
                   }
                   if ($line -ceq '--') { continue }
                   if ($line -ceq '-- PostgreSQL database dump') {
                       $dumpHeaderSeen = $true
                       continue
                   }
                   throw 'Unsupported Supabase preamble before the PostgreSQL header.'
               }

               # COPY payload is data, not SQL framing. Ignore every row until its exact terminator.
               if ($inCopy) {
                   if ($line -ceq '\.') { $inCopy = $false }
                   continue
               }

               if ($completed) {
                   if ($line -ceq $footer) { throw 'Duplicate PostgreSQL completion marker.' }
                   if ([string]::IsNullOrWhiteSpace($line) -or $line -ceq 'RESET ALL;' -or
                       $line -cmatch '^\s*--' -or $line -cmatch '^\\unrestrict\s+\S+$') { continue }
                   throw 'Unsupported content follows the PostgreSQL completion marker.'
               }

               if ($line -match '^\s*COPY\b') {
                   if ($line -cnotmatch $headerPattern) {
                       throw 'Malformed COPY header; expected COPY schema.table(columns) FROM stdin;.'
                   }
                   $schema = if ($Matches.schemaQuoted) { $Matches.schemaQuoted } else { $Matches.schemaPlain }
                   $table = if ($Matches.tableQuoted) { $Matches.tableQuoted } else { $Matches.tablePlain }
                   $tableName = "$schema.$table"
                   if ($tableName -notin $ExpectedTables) { throw 'Unexpected COPY table; do not restore this dump.' }
                   if ($tableName -in $found) { throw 'Duplicate COPY table section.' }
                   $found.Add($tableName)
                   $inCopy = $true
                   continue
               }

               if ($line -ceq $footer) {
                   $missingAtFooter = @($ExpectedTables | Where-Object { $_ -notin $found })
                   if ($missingAtFooter.Count -gt 0) { throw 'Completion marker occurs before every required table section.' }
                   $completed = $true
               }
           }
       }
       finally { $reader.Dispose() }

       if (!$dumpHeaderSeen) { throw 'PostgreSQL dump header is missing.' }
       if ($inCopy) { throw 'Dump ends inside an unterminated COPY section.' }
       if (!$completed) { throw 'PostgreSQL completion marker is missing.' }
       $missing = @($ExpectedTables | Where-Object { $_ -notin $found })
       if ($missing.Count -gt 0 -or $found.Count -ne $ExpectedTables.Count) {
           throw 'Dump does not contain exactly one COPY section for every required table.'
       }

       [pscustomobject]@{
           observedTables = @($found | Sort-Object)
           copySectionCount = $found.Count
           completionMarkerAfterAllExpectedData = $true
       }
   }

   ```

   Then define the expected tables for the selected schema mode and validate the dump:

   ```powershell

   if (!(Test-Path -LiteralPath $combinedDump -PathType Leaf)) { throw 'Combined dump is missing.' }
   $requiredTables = @(
       'auth.users', 'auth.identities', 'public.projects', 'public.tasks',
       'project_hierarchy_private.account_guards'
   )
   if ($schemaMode -ceq 'recurrence-installed') {
       $requiredTables += @(
           'public.recurring_series', 'public.recurring_rule_versions',
           'recurrence_private.action_receipts', 'recurrence_private.completion_restart_origins',
           'recurrence_private.generation_progress', 'recurrence_private.reconciliation_budgets',
           'recurrence_private.reconciliation_turns'
       )
   }
   $coverage = Get-CombinedDumpCoverage -Path $combinedDump -ExpectedTables $requiredTables
   $copyRefs = @($coverage.observedTables)
   $fileInfo = Get-Item -LiteralPath $combinedDump
   if ($fileInfo.Length -le 0) { throw 'Combined dump is empty.' }
   $sha256 = (Get-FileHash -LiteralPath $combinedDump -Algorithm SHA256).Hash.ToLowerInvariant()
   $combinedManifest = [ordered]@{
       schemaMode = $schemaMode
       supabaseCliVersion = '2.120.0'
       capturedUtc = [datetime]::UtcNow.ToString('o')
       bytes = $fileInfo.Length
       sha256 = $sha256
       copyTables = @($copyRefs | Sort-Object -Unique)
   }
   $manifestPath = Join-Path $runDirectory 'auth-and-app-data.manifest.json'
   [System.IO.File]::WriteAllText(
       $manifestPath,
       ($combinedManifest | ConvertTo-Json -Depth 4),
       [System.Text.UTF8Encoding]::new($false)
   )
   "Combined export local checks passed: schema=$schemaMode; COPY tables=$($copyRefs.Count); bytes=$($fileInfo.Length); private SHA-256 manifest saved."
   ```

   This streaming validator follows the accepted `Get-DataDumpCoverage` framing contract: it validates the initial dump header and supported Supabase preamble, only parses valid COPY headers outside data sections, ignores COPY rows until the exact `\.` terminator, and enforces one section per expected table, no unexpected/duplicate sections, and one completion marker after all expected tables. After the marker it accepts only whitespace, `RESET ALL;`, SQL comments, and PostgreSQL `\unrestrict <token>` directives. Do not restore a dump with incomplete framing or any other trailing command.

   The documented validator was exercised under Windows PowerShell 5.1 with three synthetic positive fixtures (plain and quoted COPY headers, COPY payload lines resembling SQL framing, and supported trailing directives) and seven negative fixtures covering unterminated/malformed COPY sections, unexpected/duplicate/missing tables, duplicate completion markers, and unsupported trailing SQL. All expected accepts and rejections passed; no production dump was read.

3. Keep the app-only `app-data-*` directory, manifest, combined SQL dump, byte count, hash, project reference, schema mode, capture time, CLI/pnpm versions, and the private recovery notes together on the protected volume. Do not paste table rows, passwords, hashes, project credentials, or full diagnostic output into a report. If you paused writes to align the two artifacts, reopen writes only after both exports and checks succeed. If either export fails or the target/version/mode is uncertain, stop, preserve partial evidence privately, and do not call it a recovery point.

4. For a replacement-project restore, first provision a compatible Supabase project, let Supabase initialize its managed Auth schema, and apply only the approved application migration chain (8 predecessors plus 15 recurrence migrations when applicable; exclude Broadcast). The official CLI restore guide requires a PostgreSQL 17 `psql` client and documents a single-transaction import with `ON_ERROR_STOP`. From PowerShell, adapt the host/port/user from Dashboard **Connect** (use its session pooler if direct IPv6 is unavailable), omit the database password from the connection arguments, and let `psql -W` prompt:

   ```powershell
   $restoreManifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
   $restoreBytes = (Get-Item -LiteralPath $combinedDump).Length
   $restoreHash = (Get-FileHash -LiteralPath $combinedDump -Algorithm SHA256).Hash.ToLowerInvariant()
   if ($restoreManifest.schemaMode -cne $schemaMode -or
       $restoreManifest.bytes -ne $restoreBytes -or
       $restoreManifest.sha256 -cne $restoreHash) {
       throw 'The protected export changed since verification; restore stopped.'
   }
   $restoreArguments = @(
       '--no-psqlrc', '--single-transaction', '--variable', 'ON_ERROR_STOP=1',
       '--command', 'SET session_replication_role = replica',
       '--file', $combinedDump,
       '--dbname', 'host=<new-project-host> port=5432 dbname=postgres user=postgres sslmode=require',
       '--password'
   )
   $restoreExitCode = $null
   $savedErrorActionPreference = $ErrorActionPreference
   try {
       # Windows PowerShell 5.1 can turn native stderr into NativeCommandError records
       # under Stop. Keep strict handling outside this one native process boundary.
       $ErrorActionPreference = 'Continue'
       # Keep stderr visible so psql can prompt for the password; do not capture or share it.
       & psql @restoreArguments | Out-Null
       $restoreExitCode = $LASTEXITCODE
   }
   catch {
       throw 'Could not start the PostgreSQL restore process; the target was not accepted as restored.'
   }
   finally {
       $ErrorActionPreference = $savedErrorActionPreference
   }
   if ($null -eq $restoreExitCode -or $restoreExitCode -ne 0) {
       throw 'The PostgreSQL restore process failed; keep the target closed and inspect it before retrying.'
   }
   ```

   Never import the dump back into the source. The restore role must be permitted to set `session_replication_role`; stop if it is not. Since this suppresses triggers, audit all foreign keys and ownership links after import. Also recheck row counts, UUIDs, RLS/effective grants, recurrence provenance and RPC behavior before reopening access. Recreate Auth settings/providers/API keys separately. Use a new signing key; both users sign in again. Stop on any permission, version, missing-table or row-count error; never disable constraints or triggers ad hoc.

The exact CLI command path has now passed against synthetic Auth-populated source/target stacks for both schema modes using pinned Supabase CLI v2.120.0 and Windows PowerShell 5.1. It proved table allowlisting, repeated exclusions, complete dump framing, hash recheck and transactional restore; it does not establish production's Auth schema/version, credentials, hosted config, or hosted restore. During the documented PowerShell restore, stderr remains visible for the interactive password prompt and diagnostics; treat console output as private and never capture or share it. The [official CLI reference](https://supabase.com/docs/reference/cli/supabase-db-dump) documents these flags, and the [official restore guide](https://supabase.com/docs/guides/platform/migrating-within-supabase/backup-restore) documents `pg_dump`/`psql` migration. The existing app-only `backup:prod` flow still verifies only the application portion; the combined Auth dump and its manifest remain sensitive and must stay on protected local storage.

For this beta, preserve stable user UUIDs and email/password identities, omit sessions and refresh tokens, and require users to sign in again using a new replacement signing key. Recreating accounts would lose passwords and ordinarily create different UUIDs; remapping every owner reference across tasks, projects, recurrence state, receipts and provenance is a larger untested recovery operation. The minimum route for the current Free-plan release is a manual, protected SQL export and replacement-project import. The pinned CLI procedure fails closed on any COPY table outside the exact allowlist and rechecks its recorded hash immediately before restore.

No Supabase Storage usage was found in the application source. If Storage is introduced later, database rows alone do not contain object bytes. Supabase platform backup guidance distinguishes database backups from Storage file objects. Auth configuration, API keys, signing keys, Edge Functions, secrets, project settings, extensions and API resource limits also require separate platform procedures.

Migration history is not included in this data dump. Reconstruct schema from the manifest's migration files and verify target migration history separately; resolve any ledger/source mismatch before importing. Scheduled Cron jobs, their connection-based authentication, timeouts and extension configuration are also managed state. After restore, install the approved worker only through its separately authorized local/hosted procedure, then verify due-series reconciliation. Do not import or start a production Cron job from backup data.

## Minimum viable recurrence recovery versus wider-beta improvements

For the current two-user recurrence release, before activation:

- Create and locally verify a recent application-data backup using the exact installed-schema mode. Before recurrence migration use `pre-recurrence`; before enabling recurrence on the migrated schema use `recurrence-installed`.
- Check the Dashboard organization plan and selected project's **Database → Backups** view for any visible recovery points, retention/restore controls, and PITR status. Supabase's Free-plan documentation says no automatic backups/PITR are included; a missing managed recovery point is expected and does not require upgrading for manual CLI export.
- Run the Windows manual combined Auth/application export above on an owner-approved encrypted local volume, along with the existing `backup:prod` application export and its `-VerifyBackupDirectory` check. Keep app writes, Auth changes, migrations, and workers paused across the exports.
- For replacement recovery, use Supabase's documented SQL migration path, preserve original Auth UUIDs and matching application owner IDs, restore into a compatible initialized project, and require fresh sign-in with a new key. The pinned CLI combined export/restore has passed the targeted synthetic test in both schema modes; no hosted export/restore has been rehearsed.
- Accept explicitly that backups remain manual and may be on the same encrypted device. This leaves a device-loss gap by the owner's chosen scope.
- Keep the already documented recurrence security, API/resource, authenticated worker, timeout, browser acceptance, migration/grant manifest and recurrence-aware rollback gates. This recovery scope does not clear those separate release gates.

Deferred wider-beta improvements include automated Auth backups, cloud/off-device backup integration, automated scheduling and retention, comprehensive disaster-recovery automation and preservation of active authentication sessions. Do not approximate these by placing credentials or cleartext dumps in CI.

## Current evidence boundaries

The owner completed substantial read-only hosted inspection and supplied sanitized findings; direct agent-hosted inspection remains blocked. Existing owner-run evidence is summarized in the [hosted preflight report](../verification/recurring-tasks-hosted-preflight.md). Local synthetic CLI/database acceptance now covers Auth and selected application rows in both schema modes, but not hosted Auth configuration or full-platform recovery. Local acceptance and hosted Cron/service acceptance remain distinct evidence categories.
