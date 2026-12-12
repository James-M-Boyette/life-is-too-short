# Authentication Recovery Design and Isolated Acceptance

*Scope updated December 12, 2026 on `codex/auth-recovery-design` after main `2495e53`. PR #150 is open for independent review. No hosted Auth records, credentials, or backup contents were accessed.*

## Recommendation

Original Auth user UUIDs, ownership relationships, and email/password authentication are reasonably recoverable using Supabase's documented Auth migration path: migrate the Auth database tables (including user records and password hashes) with a full Dashboard `.backup` or SQL export/import into a compatible Supabase project. Restoring the original user rows preserves their UUIDs; restoring application rows with those same owner UUIDs preserves ownership. The synthetic GoTrue/PostgREST rehearsal demonstrated this behavior. Use a new replacement signing key and require both users to sign in again; preserving sessions is deferred.

For this two-user recurrence release, a practical minimum is an owner-run Dashboard database recovery point before schema/activation changes, plus the existing application-data backup and restore procedure. Confirm in the owner's Dashboard that a suitable recovery point is available and that its restore path can return the project to a working state; this preserves Auth in the project rather than requiring a separate account reconstruction. If recovery requires a replacement project, use the documented Auth migration method and restore app data containing the same UUIDs from a matching recovery boundary. This report does not claim that either Dashboard operation was performed or rehearsed against hosted data.

The existing application backup script remains unchanged and does not include `auth`. No automated Auth backup, cloud/off-device integration, schedule/retention automation, comprehensive disaster-recovery system, or session-preservation work is required by this scope. An owner may retain a one-time manually created Dashboard recovery file on an already encrypted local device if available; that does not establish off-device recovery and the owner must accept that limitation explicitly.

## Owner-operated production application-data backup acceptance

The owner reports that on December 11, 2026 they ran the production application-data export from main commit `2495e53` in `pre-recurrence` schema mode. The created directory was `app-data-20261211-231418-71dff853eae8414c9b4d5fbec2271269`, and the SQL file was 53,389 bytes. Backup creation succeeded. A subsequent local `-VerifyBackupDirectory` run returned:

> Backup verification passed: target, source provenance, expected baseline, COPY framing, size, SHA-256, and schema coverage.

This is owner-operated production export and local verification acceptance. The report author did not open or inspect the backup, did not independently restore it, and does not claim that the file contains Auth data. Its declared `pre-recurrence` mode is not evidence of a recurrence-installed recovery point.

## Official guidance and pinned-CLI findings

Supabase documents migration of Auth tables, including users and hashed passwords, using a full dashboard backup or SQL export/import. It warns that a different signing key invalidates existing tokens and requires users to sign in again; only reusable signing-key configurations can preserve token validity. The general CLI restore guide separately calls out Auth settings/API keys and other project configuration that must be reconfigured. See [Supabase Auth migration guidance](https://supabase.com/kb/troubleshooting/migrating-auth-users-between-projects), [backup and restore](https://supabase.com/docs/guides/platform/migrating-within-supabase/backup-restore), [database backups](https://supabase.com/docs/guides/platform/backups), [CLI `db dump` reference](https://supabase.com/docs/reference/cli/supabase-db-dump), and [Auth signing keys](https://supabase.com/docs/guides/auth/signing-keys).

The pinned Supabase CLI is v2.120.0. A local `db dump --dry-run` using a synthetic unreachable URL made no connection. Its default data-only plan generated `pg_dump --schema "*"` with a platform-schema exclusion list; the list did not contain `auth`. An explicit `--schema auth` plan generated `pg_dump --exclude-schema "" --schema=auth`. These are command-plan observations only, not a completed CLI export. Current CLI documentation describes default exclusions for managed `auth` and `storage` schemas, so this version-specific behavior needs a real pinned-CLI synthetic export test before relying on it. Most importantly, the existing application backup explicitly selects only `public`, `project_hierarchy_private`, and `recurrence_private`; it currently omits Auth regardless of the CLI's default behavior.

The local acceptance used `pg_dump` with exact `--table` selections in one database snapshot. That synthetic test demonstrates UUID and password continuity when persistent Auth and app rows are restored together. It does not validate the pinned CLI's managed-schema export behavior or replace the documented Dashboard/SQL Auth migration procedure. The production application backup tool has not been changed and continues to omit Auth.

## Recovery design

### Data to preserve

The MVP acceptance preserved the persistent email/password account and ownership data:

- `auth.users`: stable user UUID, email, password hash, confirmation and account metadata.
- `auth.identities`: email-provider identity linked to its original user UUID.
- Application tables currently covered by the approved recovery manifest: `public.projects`, `public.tasks`, `public.recurring_series`, `public.recurring_rule_versions`, `project_hierarchy_private.account_guards`, and the five `recurrence_private` tables: `action_receipts`, `completion_restart_origins`, `generation_progress`, `reconciliation_budgets`, and `reconciliation_turns`.

This list matches the synthetic test's selected data tables. It is not a blanket direction to copy every table in `auth`. OAuth tokens/identities, MFA factors and secrets, passkeys, recovery material, custom Auth triggers, or future Auth features require an explicit inventory and separate acceptance before expanding coverage. The tracked local config currently has email auth enabled and third-party providers/MFA disabled; local config does not establish the hosted project's actual settings.

Do not copy `auth.sessions`, `auth.refresh_tokens`, one-time tokens, flow state, or other transient authentication records for this recovery strategy. The destination uses a new signing key and users reauthenticate. The test confirmed source access tokens fail signature validation on the replacement and source refresh tokens cannot be exchanged there when session state is not restored.

### Restore order

1. Provision a replacement Supabase project with a compatible PostgreSQL major and GoTrue/Auth schema version. Do not copy managed Auth DDL or run arbitrary Auth migrations from the source over the replacement. Let the replacement platform initialize its managed schema.
2. Keep public registration disabled. Reconstruct email confirmation, site/redirect allowlists, allowed providers, password/rate-limit policy, SMTP configuration, templates, OAuth settings, MFA policy, custom claims, and Auth hooks from separately protected configuration records. The existing local `enable_signup` setting is not proof of hosted policy.
3. Apply only the reviewed application migration manifest required by the backup mode: eight predecessor migrations for `pre-recurrence`, or the eight predecessors plus thirteen approved recurrence migrations for `recurrence-installed`. Keep `20261109060000_add_private_task_broadcast.sql` excluded unless separately approved.
4. Restore `auth.users`, `auth.identities`, and the selected application tables from one PostgreSQL snapshot and one controlled transaction. Import users/identities before dependent application rows when the restore format requires ordering. The local rehearsal used `session_replication_role=replica` to import without ordinary triggers, then confirmed `origin` on a fresh connection and audited every selected-schema foreign key and ownership link.
5. Recheck row counts and immutable field digests, auth identity links, all foreign keys, task/project ownership, recurrence provenance, unique occurrence keys, receipts, restart origins, RLS, effective grants, and API behavior. Use synthetic accounts for post-restore API probes. Do not infer correct RLS from successful SQL import alone.
6. Keep worker scheduling absent and recurrence writes closed until the separate worker, grant, timeout, resource, client-compatibility, and activation gates are passed. Give the replacement a new signing key and API keys, update client configuration only through its approved release process, and verify that users can sign in with their existing passwords.

### Sensitive material and consistency

Auth export material contains email addresses, stable user IDs, user metadata, identity data and password hashes. Password hashes are still credential material. Store any resulting archive encrypted at rest and off-device, restrict it to named recovery operators, separate decryption-key custody from the archive, audit access, define retention/deletion, and test key recovery independently. Do not place plaintext SQL, hashes, access tokens, service keys, or decryption secrets in Git, CI artifacts, issue/PR comments, or ordinary logs. The current local application backup's plaintext staging behavior must be reviewed before adding Auth tables; this report does not authorize that change.

Auth and application data should come from the same `pg_dump` snapshot. Separate Auth and app exports can race with signup, account deletion, or task writes and can produce orphaned ownership rows or unused accounts. If the backup product cannot create one atomic combined snapshot, define a short controlled write/auth-change freeze and record its boundary; do not call independently timed files a coherent backup.

With a replacement signing key, access tokens issued by the source are invalid. Omitting refresh-token/session state also forces fresh sign-in. Reusing a legacy shared secret or supported shared signing key could preserve some token validity, but is not recommended for this beta and increases key-custody risk. The owner has accepted reauthentication; no production signing key should be copied for this design.

### Account recreation alternative

Recreating accounts is a possible fallback if compatible Auth row restore is unavailable. Ordinary recreation does not preserve the original password or, absent a separately verified UUID-assignment mechanism, the original user UUID. Recovery would require invitations/password resets plus a transactionally verified mapping of every owner reference across projects, tasks, recurrence series/rules, receipts, progress, restart origins and other future user-owned tables. It would alter provenance and create additional failure modes. This is disproportionate for the current two-user beta and less safe than preserving compatible Auth user/identity rows. No UUID-remapping procedure was implemented or tested.

## Minimum viable recovery and release gates

### Essential for the two-user recurrence release

1. Before applying recurrence migrations or changing grants/worker state, create and locally verify the existing app-data backup against the actual installed migration mode. Retain the exact migration manifest and keep the deferred Broadcast migration excluded.
2. Confirm the project has an owner-accessible Supabase Dashboard recovery method/recovery point. The owner should identify who can initiate it and how to restore the project; do not infer availability from local evidence or a plan label.
3. Keep the current project/Auth records as the primary recovery path where possible. For a recovery point restore into the same project, restore database state coherently so Auth rows and application ownership rows return together.
4. If replacement-project recovery is needed, use Supabase's documented full Dashboard backup or SQL Auth export/import mechanism alongside application data from the same recovery boundary. Import into a compatible initialized Supabase project; preserve `auth.users.id` and the linked email identity rows. Do not copy managed Auth schema definitions over the target's platform-managed DDL.
5. Reconstruct the approved application migration chain for the backup mode, preserve the Broadcast exclusion, and verify UUID ownership links, foreign keys, RLS, RPC grants, recurrence provenance and post-restore API behavior before reopening writes.
6. Expect fresh sign-in if the replacement uses a new signing key. Do not restore sessions or refresh-token rows. Confirm both users can authenticate using their existing credentials if the selected supported export/import path preserves password hashes; otherwise stop and use the documented account recovery/password-reset process rather than inventing UUID mappings.

These are manual, event-driven steps. The immediate scope does not require scheduled Auth exports or off-device integration. The owner must accept the resulting recovery-point and single-device-loss risks for this small beta. If the Dashboard cannot provide a usable recovery point or a replacement-project path cannot preserve Auth UUIDs, that is a recurrence activation blocker and requires a separately approved recovery choice.

### Deferred wider-beta operational improvements

- Automated Auth backups and combined Auth/application backup tooling.
- Cloud or other off-device backup integration, automated schedules, retention and deletion.
- Comprehensive disaster-recovery automation, repeated full-stack restore drills and formal RPO/RTO service objectives.
- Preservation of active authentication sessions across project replacement.
- Full Supabase CLI-managed stack acceptance and hosted Auth export/restore rehearsal.

The local isolated acceptance is complete and passing; no additional Docker troubleshooting is planned for this assignment. The prior CLI-managed `supabase start` probe remains a failed baseline probe, not a blocker for the manual supported recovery path above. It should be revisited only if a later scope specifically requires full CLI-managed local-stack coverage.

## Synthetic integrated acceptance

Run with:

```powershell
python scripts/test-auth-recovery.py --report documentation/verification/auth-recovery-local.json
```

The harness creates two independently initialized source/replacement stacks using Supabase PostgreSQL `17.11.0.004`, GoTrue `v2.197.0`, and PostgREST `v14.5`. Each stack uses a unique Docker-internal network, no published ports, no host networking, and no mounted paths. It creates random synthetic users/passwords and destroys only its labeled containers/networks in `finally`. It checks actual network and port bindings before applying the application migrations or creating account/task records. Temporary service credentials and SQL dump bytes remain in process memory; only sanitized result counts, image tags, manifest digest, statuses and byte count are written.

| Check | Result | Evidence / limit |
| --- | --- | --- |
| Two synthetic users sign in through GoTrue with email/password | **Passed** | Admin-created synthetic accounts; no production identity data. |
| Owners create distinct projects/tasks through authenticated PostgREST | **Passed** | Actual PostgREST HTTP API and user JWTs. |
| Recurring row and ownership created through production conversion RPC | **Passed** | One local-only `EXECUTE` grant was applied only in the source test database; no checked-in grant or hosted change. |
| Source RLS hides other owner's projects/tasks | **Passed** | Two-user API reads returned only each authenticated owner’s rows. |
| Export persistent Auth + app/recurrence rows from one snapshot | **Passed** | Native `pg_dump`, exact 12-table selection, 7,925-byte synthetic output; dump held in memory. |
| Restore with original UUIDs, email identities and password authentication | **Passed** | Row-image digests matched for each selected table; both original synthetic passwords authenticated. |
| Replacement owner isolation and foreign keys | **Passed** | PostgREST RLS remained owner-scoped; dynamic FK row audit plus owner/series relationships passed. |
| Old source token/session behavior | **Passed** | Source access token received HTTP 401 from replacement PostgREST; source refresh token could not be exchanged; no session/refresh rows were imported. |
| Signup disabled and recurrence worker absent | **Passed** | GoTrue reported `disable_signup=true`; public signup did not create a row; no `cron.job` catalog exists in the test DB. |
| Selected migration manifest | **Passed** | 21 approved migrations; Broadcast migration excluded. Manifest SHA-256 is recorded in the JSON evidence. |
| Full `supabase start` CLI-managed stack | **Failed probe; full stack not accepted** | A separate temporary v2.120 startup probe stopped during baseline application because `projects_id_user_id_unique` was already present. The test-owned resources were cleaned. The passing harness exercised the actual Supabase Postgres, GoTrue and PostgREST containers directly; it did not exercise Kong, Studio, Supabase CLI orchestration, Storage, Realtime, or managed hosted configuration. |
| Angular AuthStore/TasksStore recovery workflow | **Not Run** | The test covers real Auth and PostgREST service APIs and SQL persistence, not browser/client recovery or actual application startup against a replacement. |
| Hosted Auth export, actual hosted restore, Storage, config, signing keys, or full disaster recovery | **Not Run by design** | No hosted credentials, Auth records, or production backup contents were accessed. |

The exact sanitized run is [machine-readable evidence](auth-recovery-local.json). It establishes behavior for these local image tags and the tested email/password configuration, not every hosted platform version or Auth feature.

No production Auth backup, hosted migration, role/grant change, Cron configuration, recurrence activation, or application code change was made. The owner still needs to confirm the available Dashboard recovery point and accept the manual recovery limits before activation; all broader improvements above remain deferred.
