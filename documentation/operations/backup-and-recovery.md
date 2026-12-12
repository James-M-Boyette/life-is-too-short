# Application Database Backup and Recovery

**Status:** Proposed owner-operated process. The script is not permission to connect to hosted Supabase or to change hosted state. The owner must approve backup cadence, retention, encrypted off-device storage, recovery authority, and each use of the linked hosted target.

Supabase currently recommends that Free-plan projects export database data with the CLI and maintain off-site copies; managed daily backups are documented for paid plans. See [Supabase Database Backups](https://supabase.com/docs/guides/platform/backups). The project plan statement in the hosted preflight remains owner-reported and should be rechecked in Dashboard before activation.

## Coverage

Run `scripts/backup-prod.ps1` from the repository checkout. It creates one data-only logical export with the pinned Supabase CLI, selecting `public`, `project_hierarchy_private`, and `recurrence_private` in a single `db dump` invocation. PostgreSQL logical dump uses one database snapshot for all selected schemas. The dump is validated and a versioned `backup-manifest.json` is written before the uniquely named staging directory is promoted to `app-data-*`.

The expected table inventory is explicit and is selected independently of the dump. The pre-recurrence mode requires `public.projects`, `public.tasks`, and `project_hierarchy_private.account_guards`. Recurrence-installed mode additionally requires all seven recurrence tables: `public.recurring_series`, `public.recurring_rule_versions`, and the five tables in `recurrence_private` (`action_receipts`, `completion_restart_origins`, `generation_progress`, `reconciliation_budgets`, and `reconciliation_turns`). The mode is an operator-supplied expectation about installed schema, not whether recurrence is enabled for application users. Before export, the script compares the supplied mode to an independently observed `supabase migration list --linked` baseline: exactly the eight predecessor migrations or all 21 approved migrations. Partial, intermediate, unknown, and Broadcast-installed states fail pending review. It repeats the linked target and migration-history checks after export; migration history must not change during a backup. These separate observations do not prove one atomic snapshot with `pg_dump`, so concurrent schema changes are operationally prohibited. A partial recurrence schema or an unexpected table fails closed. The bounded COPY validator requires one complete section for every expected table, including empty tables, followed by the PostgreSQL completion marker; finding task/project INSERT statements is not proof of completeness.

The migration-list parser accepts the pinned CLI's three-column `Local | Remote | Time (UTC)` text table, including its newer backtick-wrapped identifiers, empty cells, and timestamps. It validates every nonblank row, timestamp, identifier, duplicate, exact local inventory, and exact remote baseline; malformed rows are not skipped. The complete owner-supplied diagnostic passes strict parsing and establishes 22 local migration IDs, eight installed remote migrations, thirteen pending approved recurrence migrations, and one deferred Broadcast migration. The initially reported missing migration was a transcription error in the test fixture, not an owner repository or hosted-history discrepancy. Details and regression evidence are in the [migration-list compatibility report](../verification/backup-migration-list-parser.md).

Although pinned CLI help advertises global `--output-format json`, an actual migration-list JSON response has not been verified against a connected synthetic ledger. The backup continues using and strictly validating the captured text format; do not switch formats based on help output alone. The actual pinned CLI database dump has been exercised through Windows PowerShell 5.1 against a disposable internal-network PostgreSQL target, while the separate host-to-container migration-list connection could not be tested because Docker Desktop did not activate the requested loopback port binding.

The schema is reconstructed from the exact version-controlled migration files recorded with names and SHA-256 digests in the manifest. Migration source hashes use canonical UTF-8 content with LF line endings so the same Git source verifies on Windows and Unix. The default manifest includes the eight application predecessor migrations and thirteen recurrence migrations; it deliberately excludes `20261109060000_add_private_task_broadcast.sql`. Do not edit this allowlist to skip a migration or application table without a separately reviewed recovery decision.

The export includes app data and selected project-hierarchy coordination rows. It does not include schema definitions, migration-ledger rows, roles, ACLs, Auth, Storage object bytes, Cron jobs, Edge Function deployment/secrets, project settings, or other managed service state. The public/private tables are from one coherent database snapshot, but a database snapshot does not make those external platform components atomic with it.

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

## Protect and retain backups

The dump contains private task descriptions, project names, account UUID references and recurrence history. Do not commit it, attach it to an issue/PR, or send it to an unapproved service. Windows BitLocker protects only the local device while its volume is locked; it does not protect a file copied to an unencrypted drive or provide off-device recovery.

For this two-user beta, a practical recommendation is an encrypted archive (for example, an already available Windows-compatible AES-256 archive tool) copied to owner-approved off-device storage. Keep the decryption secret in an independently recoverable password manager or sealed recovery record, not beside the ciphertext, in this repository, or only on the same PC. Test decrypting a synthetic archive and confirm the recovery secret is accessible from a replacement device before relying on the process. No storage provider or key-custody arrangement is selected by this report; the owner must choose and test one before activation.

Suggested initial operating targets, for owner approval:

- **Frequency:** weekly while the two-user beta is low-churn; immediately before any production recurrence migration, grant change, worker change, or other risky database operation. Increase to daily if losing one week of user changes is unacceptable.
- **RPO:** seven days with weekly copies, or one day with daily copies. These are maximum data-loss windows, not platform guarantees.
- **Retention:** four weekly and three monthly encrypted off-device recovery points, plus the newest seven daily copies if daily backup is selected.
- **RTO:** one business day for a rehearsed application-data restore into a replacement database, excluding Supabase support, Auth recovery, user communications, and platform provisioning time.

The owner should approve retention, RPO/RTO, storage provider, encryption tool, recovery-secret custody, restore authority and deletion schedule. Confirm available egress and storage quotas before increasing backup frequency; a full logical export transfers the selected tables each time.

## Restore safely

There is no automated production restore command. A restore is a controlled recovery operation, not a test to run against the current project.

1. Confirm incident authority, freeze or account for writes, select a **new isolated target**, confirm the target reference, and verify the manifest status and SQL hash. Never restore over the source project to test a backup.
2. Provision the compatible Supabase/PostgreSQL version and required managed Auth schema/role prerequisites. Reconstruct the schema matching the manifest's **installed baseline**: for `pre-recurrence`, apply the eight predecessor migrations only; for `recurrence-installed`, apply all eight predecessors and thirteen approved recurrence migrations. The manifest's available-source list is not evidence that every listed migration was installed in the export target. Apply any later schema upgrade only as a separately authorized and reviewed operation after data restore. Do not apply the deferred Broadcast migration as part of this release manifest.
3. Review target default privileges, migration role, owners, RLS, constraints and RPC grants before importing user data. A Supabase CLI data-only dump is not a schema/ACL/role backup; target defaults must not silently broaden client access.
4. Restore the one SQL file as a single transaction where the target supports it. The pinned Supabase CLI 2.120.0 output exercised for this workflow begins with `SET session_replication_role = replica;` and ends with `RESET ALL;`; during COPY import, this suppresses ordinary triggers, including foreign-key triggers, while leaving their catalog definitions enabled. The import process then ends, and the independent follow-up connection reports `session_replication_role = origin`. Verify the exact dump first; after import, explicitly audit all foreign keys, same-owner project/task relationships, hierarchy acyclicity, recurrence provenance, unique slots and receipt/origin relationships. Do not remove or edit the completion timestamp trigger to make a restore pass.
5. Compare synthetic or authorized aggregate counts and immutable field hashes against the manifest/reference. Preserve original task/project IDs, all task columns, series/rule/outcome history, cursor/progress, receipt and restart-origin state. Verify empty tables remain empty and present. Test an ordinary completed-task insert in a rolled-back transaction to prove normal `completed_at` trigger execution, and verify the normal trigger catalog state.
6. Run the local/native integration and recurrence acceptance suites against the restored target, including duplicate request replay and reconciliation idempotency. Keep writes frozen until the application points to the target and all post-restore checks pass.

The Phase 1 synthetic restore rehearsal reconstructed the exact approved schema chain in a separately initialized disposable PostgreSQL container, then restored the three-schema application data. The harness validated all 23 selected-schema foreign keys, compared row images and schema/security catalogs, replayed an actual Skip receipt, generated one due occurrence after restore, and confirmed a second worker run was idempotent. A positive-control insert confirmed ordinary trigger behavior after import. That rehearsal alone is not Auth continuity or full Supabase disaster recovery. A separate [synthetic Auth/PostgREST acceptance](../verification/auth-recovery-design.md) now demonstrates persistent account/identity restoration and reauthentication on compatible local Supabase service images, but does not prove a hosted export or restore.

## Auth and managed platform recovery

The current production application-data workflow selects only `public`, `project_hierarchy_private`, and `recurrence_private`; it does not select `auth` and does not recover user identities. Do not use placeholder Auth users as proof of account recovery. Current Supabase CLI documentation describes excluding managed schemas such as `auth` by default. A v2.120.0 local dry-run in the Auth recovery report generated a default `pg_dump` plan whose exclusion list did not name `auth`, and an explicit `--schema auth` plan selected it. That dry-run did not connect or export data and conflicts with the current general documentation. Until the pinned version is exercised against an Auth-populated disposable project, rely on the current backup's explicit schema allowlist: Auth is absent.

Supabase documents supported Auth-user migration paths. The synthetic acceptance in [Auth recovery design](../verification/auth-recovery-design.md) demonstrated retaining two synthetic user UUIDs, email identities and password authentication by restoring selected persistent Auth rows into a matching local GoTrue schema alongside app data. It used actual local GoTrue and PostgREST services; it was not an Auth export from a hosted project, an Angular AuthStore recovery, or a full Supabase disaster-recovery rehearsal. No production Auth data or backup contents were accessed.

For this beta, the recommended design is to preserve stable user UUIDs and email/password identities, omit sessions and refresh tokens, and require users to sign in again using a new replacement signing key. Recreating accounts would lose passwords and ordinarily create different UUIDs; remapping every owner reference across tasks, projects, recurrence state, receipts and provenance is a larger untested recovery operation. Neither approach is approved for production until the exact encrypted backup/export and hosted replacement procedure is separately rehearsed.

No Supabase Storage usage was found in the application source. If Storage is introduced later, database rows alone do not contain object bytes. Supabase platform backup guidance distinguishes database backups from Storage file objects. Auth configuration, API keys, signing keys, Edge Functions, secrets, project settings, extensions and API resource limits also require separate platform procedures.

Migration history is not included in this data dump. Reconstruct schema from the manifest's migration files and verify target migration history separately; resolve any ledger/source mismatch before importing. Scheduled Cron jobs, their connection-based authentication, timeouts and extension configuration are also managed state. After restore, install the approved worker only through its separately authorized local/hosted procedure, then verify due-series reconciliation. Do not import or start a production Cron job from backup data.

## Pre-activation versus disaster-recovery work

Required before recurrence activation:

- Owner-approved and rehearsed backup covering all listed application schemas and current recurrence data.
- Independent encrypted off-device copy and recoverable decryption-secret custody.
- An isolated restore rehearsal with Auth/UUID strategy, FK/hierarchy checks, exact migration/ACL review and recurrence receipt/progress idempotency.
- Owner-approved backup frequency, RPO/RTO and restore authority.
- Hosted API/resource limits, connection-authenticated Cron and timeout acceptance, browser/device acceptance, and a recurrence-compatible rollback/kill-switch plan.

Longer-term disaster-recovery improvements include a repeatable scheduled export workflow, routine restore drills, a platform/Auth configuration inventory, and automated retention/deletion with audit evidence. They must not be approximated by placing credentials or cleartext dumps in CI.

## Current evidence boundaries

The owner completed substantial read-only hosted inspection and supplied sanitized findings; direct agent-hosted inspection remains blocked. Existing owner-run evidence is summarized in the [hosted preflight report](../verification/recurring-tasks-hosted-preflight.md). The synthetic restore covered selected application rows and database schema/security state, but was not an Auth or full-platform recovery. Local synthetic CLI/database acceptance, actual GoTrue/Auth integration, and hosted Cron/service acceptance are distinct evidence categories.
