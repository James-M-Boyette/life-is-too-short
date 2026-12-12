# Authentication Recovery Design and Isolated Acceptance

*Prepared December 11, 2026 from main `2495e53`; work is on `codex/auth-recovery-design`. No hosted Auth records, credentials, or backup contents were accessed.*

## Recommendation

For the current two-user beta, preserve the existing Auth user UUIDs, email identities, and password hashes, then require users to sign in again on the replacement project. This is the smallest recovery path that keeps the existing `user_id` ownership graph intact and was demonstrated with synthetic GoTrue and PostgREST services. Do not restore sessions or refresh tokens, and use a new replacement signing key so source access tokens are rejected.

This is a design and local acceptance result, not an approved production Auth export or recovery procedure. The backup workflow and production configuration have not been changed. Before using this strategy, implement and review an encrypted, single-snapshot export of the exact approved tables and rehearse it against a compatible hosted-created replacement project.

## Owner-operated production application-data backup acceptance

The owner reports that on December 11, 2026 they ran the production application-data export from main commit `2495e53` in `pre-recurrence` schema mode. The created directory was `app-data-20261211-231418-71dff853eae8414c9b4d5fbec2271269`, and the SQL file was 53,389 bytes. Backup creation succeeded. A subsequent local `-VerifyBackupDirectory` run returned:

> Backup verification passed: target, source provenance, expected baseline, COPY framing, size, SHA-256, and schema coverage.

This is owner-operated production export and local verification acceptance. The report author did not open or inspect the backup, did not independently restore it, and does not claim that the file contains Auth data. Its declared `pre-recurrence` mode is not evidence of a recurrence-installed recovery point.

## Official guidance and pinned-CLI findings

Supabase documents migration of Auth tables, including users and hashed passwords, using a full dashboard backup or SQL export/import. It warns that a different signing key invalidates existing tokens and requires users to sign in again; only reusable signing-key configurations can preserve token validity. The general CLI restore guide separately calls out Auth settings/API keys and other project configuration that must be reconfigured. See [Supabase Auth migration guidance](https://supabase.com/kb/troubleshooting/migrating-auth-users-between-projects), [backup and restore](https://supabase.com/docs/guides/platform/migrating-within-supabase/backup-restore), [database backups](https://supabase.com/docs/guides/platform/backups), [CLI `db dump` reference](https://supabase.com/docs/reference/cli/supabase-db-dump), and [Auth signing keys](https://supabase.com/docs/guides/auth/signing-keys).

The pinned Supabase CLI is v2.120.0. A local `db dump --dry-run` using a synthetic unreachable URL made no connection. Its default data-only plan generated `pg_dump --schema "*"` with a platform-schema exclusion list; the list did not contain `auth`. An explicit `--schema auth` plan generated `pg_dump --exclude-schema "" --schema=auth`. These are command-plan observations only, not a completed CLI export. Current CLI documentation describes default exclusions for managed `auth` and `storage` schemas, so this version-specific behavior needs a real pinned-CLI synthetic export test before relying on it. Most importantly, the existing application backup explicitly selects only `public`, `project_hierarchy_private`, and `recurrence_private`; it currently omits Auth regardless of the CLI's default behavior.

The local acceptance used `pg_dump` with exact `--table` selections in one database snapshot. That mechanism demonstrated that a combined Auth/application export is practical without exporting sessions. The production backup tool has not yet implemented this selection, encryption, retention, or restore gate.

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

## Implementation and release gates

Do not expand production backup scope until these are separately approved and tested:

- Prove with the exact pinned CLI and a disposable Auth-populated Supabase project which dump flags actually include/exclude managed Auth tables; do not rely on documentation text or dry-run command construction alone.
- Implement a single-snapshot, exact-table export for persistent user/identity rows and all approved application/recurrence tables. Exclude sessions/refresh tokens for the accepted reauthentication strategy.
- Stream to encrypted staging or otherwise ensure plaintext Auth SQL is not left in ordinary temp storage; establish encrypted off-device retention and separately recoverable key custody.
- Confirm Auth/PostgreSQL schema-version compatibility and behavior in a CLI-managed local project, including account deletion and identity/password policies.
- Verify hosted registration closure, Auth providers, redirects, email confirmation, rate limits, API keys, signing-key strategy, backup scheduling/RPO/RTO, restore authority, and user reauthentication communications through separately authorized read-only/operator procedures.
- Keep the exact migration manifest, Broadcast exclusion, Auth/database grants, no-worker state, and post-restore RLS/FK/concurrency checks under independent review before a production recovery or feature activation.

No production Auth backup, hosted migration, role/grant change, Cron configuration, recurrence activation, or application code change was made.
