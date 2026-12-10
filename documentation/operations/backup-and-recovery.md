# Application Database Backup and Recovery

**Status:** Proposed owner-operated process. The script is not permission to connect to hosted Supabase or to change hosted state. The owner must approve backup cadence, retention, encrypted off-device storage, recovery authority, and each use of the linked hosted target.

Supabase currently recommends that Free-plan projects export database data with the CLI and maintain off-site copies; managed daily backups are documented for paid plans. See [Supabase Database Backups](https://supabase.com/docs/guides/platform/backups). The project plan statement in the hosted preflight remains owner-reported and should be rechecked in Dashboard before activation.

## Coverage

Run `scripts/backup-prod.ps1` from the repository checkout. It creates one data-only logical export with the pinned Supabase CLI, selecting `public`, `project_hierarchy_private`, and `recurrence_private` in a single `db dump` invocation. PostgreSQL logical dump uses one database snapshot for all selected schemas. The dump is validated and a versioned `backup-manifest.json` is written before the uniquely named staging directory is promoted to `app-data-*`.

The accepted table inventory is explicit in the script. The pre-recurrence mode requires `public.projects`, `public.tasks`, and `project_hierarchy_private.account_guards`. Recurrence mode additionally requires all seven recurrence tables: `public.recurring_series`, `public.recurring_rule_versions`, and the five tables in `recurrence_private` (`action_receipts`, `completion_restart_origins`, `generation_progress`, `reconciliation_budgets`, and `reconciliation_turns`). A partial recurrence schema or an unexpected table fails closed. Table `COPY` headers are checked, including empty tables; finding task/project INSERT statements is not considered proof of completeness.

The schema is reconstructed from the exact version-controlled migration files recorded with names and SHA-256 digests in the manifest. The default manifest includes the eight application predecessor migrations and thirteen recurrence migrations; it deliberately excludes `20261109060000_add_private_task_broadcast.sql`. Do not edit this allowlist to skip a migration or application table without a separately reviewed recovery decision.

The export includes app data and selected project-hierarchy coordination rows. It does not include schema definitions, migration-ledger rows, roles, ACLs, Auth, Storage object bytes, Cron jobs, Edge Function deployment/secrets, project settings, or other managed service state. The public/private tables are from one coherent database snapshot, but a database snapshot does not make those external platform components atomic with it.

`project_hierarchy_private.account_guards` is included even though its current rows can often be reconstructed from project owners: it participates in concurrency protection, and the backup must preserve private coordination state until a reviewed recovery procedure demonstrates safe regeneration. Recurrence receipts, completion restart origins, generation progress and reconciliation turns are durable correctness state and must not be discarded. The reconciliation budget table is included too; its counters are bounded/prunable runtime state, but retaining it avoids treating internal state as disposable without evidence. On restore, expired transaction budget records may be pruned only through the existing bounded worker/maintenance behavior.

## Create a backup

1. In Supabase Dashboard, confirm the organization and exact project reference for the intended project. Confirm that the repository's `supabase/.temp/project-ref` agrees.
2. From the repository root, invoke the normal command with the expected 20-character project reference:

   ```powershell
   pnpm run backup:prod -- -ExpectedProjectRef '<project-ref>'
   ```

3. The script compares that value with the local link, then asks for the same value interactively. It exits before calling the CLI on a missing/mismatched link or an incorrect confirmation. It verifies that the locked CLI is version `2.120.0`, runs a single `supabase db dump --linked --data-only --schema public,project_hierarchy_private,recurrence_private --use-copy`, validates table coverage and the PostgreSQL completion marker, and records byte size and SHA-256.
4. Treat only an `app-data-*` directory with a `backup-manifest.json` whose `status` is `complete_validated` as a completed export. A `.partial-*` directory or a `failed_or_partial` manifest is **not restorable**. Preserve failed evidence for investigation, but do not mistake it for a valid backup. The script uses a timestamp plus a random identifier and never overwrites a previous directory.
5. Keep the original export and manifest together. Verify the dump hash later with:

   ```powershell
   powershell -NoProfile -File .\scripts\backup-prod.ps1 `
       -VerifyBackupDirectory '<backup-directory>'
   ```

   This verifies the manifest status/version, file size, SHA-256, complete table allowlist and completion marker. A checksum or schema mismatch invalidates the artifact.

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
2. Provision the compatible Supabase/PostgreSQL version. Recreate the required managed Auth schema/role prerequisites, then apply the exact predecessor plus recurrence migration manifest recorded in the backup. Do not apply the deferred Broadcast migration as part of this recurrence release manifest.
3. Review target default privileges, migration role, owners, RLS, constraints and RPC grants before importing user data. A Supabase CLI data-only dump is not a schema/ACL/role backup; target defaults must not silently broaden client access.
4. Restore the one SQL file as a single transaction where the target supports it. Supabase-generated data dumps may set `session_replication_role = replica` to preserve historical row values while suppressing triggers. This also suppresses foreign-key triggers. Verify the exact dump first; after import, explicitly audit all foreign keys, same-owner project/task relationships, hierarchy acyclicity, recurrence provenance, unique slots and receipt/origin relationships. Confirm the restore session is back in ordinary trigger mode (`origin`) before any later write. Do not remove or edit the completion timestamp trigger to make a restore pass.
5. Compare synthetic or authorized aggregate counts and immutable field hashes against the manifest/reference. Preserve original task/project IDs, all task columns, series/rule/outcome history, cursor/progress, receipt and restart-origin state. Verify empty tables remain empty and present. Test an ordinary completed-task insert in a rolled-back transaction to prove normal `completed_at` trigger execution, and verify the normal trigger catalog state.
6. Run the local/native integration and recurrence acceptance suites against the restored target, including duplicate request replay and reconciliation idempotency. Keep writes frozen until the application points to the target and all post-restore checks pass.

The Phase 1 synthetic restore harness passed for the three-schema application-data flow against the selected migration stack. The earlier rehearsal independently established that the predecessor application data and all thirteen recurrence migrations restore in sequence. Neither result tests Auth/GoTrue continuity or full Supabase disaster recovery.

## Auth and managed platform recovery

The application data references stable UUIDs in `auth.users`, but `supabase db dump` excludes Supabase-managed schemas including `auth`; this backup workflow does not recover those identities. Do not use placeholder Auth users as proof of account recovery.

Supabase documents that Auth tables, user identities and password hashes can be migrated using supported full backup or SQL export/import procedures. If the `auth.users` rows and signing configuration are restored compatibly, stable user UUIDs and password continuity can be preserved. Existing sessions remain valid only when the signing key is also the same; otherwise existing access tokens fail and users sign in again. Current asymmetric signing-key material may not be exportable, so session continuity must not be promised. Auth configuration, OAuth provider secrets and invitation-only settings require separate Dashboard/platform recovery and owner-controlled secret handling. See [Supabase Auth user migration](https://supabase.com/kb/troubleshooting/migrating-auth-users-between-projects) and [JWT signing keys](https://supabase.com/docs/guides/auth/signing-keys).

If supported Auth restoration is unavailable, a deliberate fallback is to recreate the small set of invited accounts, map each old stable owner UUID to the new authenticated UUID, and transactionally remap every owner-scoped public/private row and foreign-key relation. That changes stable identities, does not preserve passwords, invalidates sessions, and requires users to accept invitations and set credentials again. Do not perform this remapping without a separately tested migration plan and owner authorization. The choice between identity-preserving Auth recovery and account recreation remains a recovery decision; no Auth data was accessed for this assignment.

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

The owner completed substantial read-only hosted inspection and supplied sanitized findings; direct agent-hosted inspection remains blocked. Existing owner-run evidence is summarized in the [hosted preflight report](../verification/recurring-tasks-hosted-preflight.md). The Phase 1 synthetic restore covered application rows in the public and private schemas and was not an Auth or full-platform recovery. This report distinguishes local source/data-only acceptance from actual GoTrue/Auth integration and hosted Cron/service acceptance.
