# Authentication Recovery Design and Isolated Acceptance

*Scope updated December 16, 2026 on `codex/auth-recovery-design` after main `2495e53`. PR #150 is open for independent review. No hosted Auth records, credentials, or backup contents were accessed.*

## Recommendation

Original Auth user UUIDs, ownership relationships, and email/password authentication are reasonably recoverable using Supabase's documented Auth migration path: migrate the Auth database tables (including user records and password hashes) with a full Dashboard `.backup` or SQL export/import into a compatible Supabase project. Restoring the original user rows preserves their UUIDs; restoring application rows with those same owner UUIDs preserves ownership. The synthetic GoTrue/PostgREST rehearsal demonstrated this behavior. Use a new replacement signing key and require both users to sign in again; preserving sessions is deferred.

The hosted preflight records the production project as Free, based on owner-supplied inspection. Current Supabase guidance says Free projects do not receive automatic database backups/PITR and can use manual CLI exports. The owner should confirm the displayed organization plan and inspect the project's **Database → Backups** page for any available recovery point, timestamp/retention, restore/download action, and PITR status. For the recorded Free plan, plan on no managed recovery point; the manual SQL procedure in the [backup runbook](../operations/backup-and-recovery.md) does not require a plan upgrade. This report does not claim a live Dashboard check.

For this two-user recurrence release, the practical minimum is a manually captured, protected SQL recovery export that includes Auth and application tables. The proposed combined CLI export reads both in one PostgreSQL snapshot. The existing app-only validated backup is a separate, supplementary artifact that validates the repository's exact schema/migration manifest; if the two exports must represent identical contents, pause app writes, account changes, migrations, and worker execution across both. Treat the combined SQL file as the coherent recovery point if writes cannot be paused. The runbook gives Windows PowerShell commands, target checks, protected destination requirements, file verification and restore steps. If a replacement project is needed, restore into a compatible Supabase project and preserve the same Auth UUIDs and matching application owner UUIDs. A Dashboard recovery point is useful if actually available, but it is not a prerequisite assumed for Free.

The existing application backup script remains unchanged and does not include `auth`. No automated Auth backup, cloud/off-device integration, schedule/retention automation, comprehensive disaster-recovery system, or session-preservation work is required by this scope. An owner may retain a one-time manually created Dashboard recovery file on an already encrypted local device if available; that does not establish off-device recovery and the owner must accept that limitation explicitly.

## Owner-operated production application-data backup acceptance

The owner reports that on December 11, 2026 they ran the production application-data export from main commit `2495e53` in `pre-recurrence` schema mode. The created directory was `app-data-20261211-231418-71dff853eae8414c9b4d5fbec2271269`, and the SQL file was 53,389 bytes. Backup creation succeeded. A subsequent local `-VerifyBackupDirectory` run returned:

> Backup verification passed: target, source provenance, expected baseline, COPY framing, size, SHA-256, and schema coverage.

This is owner-operated production export and local verification acceptance. The report author did not open or inspect the backup, did not independently restore it, and does not claim that the file contains Auth data. Its declared `pre-recurrence` mode is not evidence of a recurrence-installed recovery point.

## Official guidance and pinned-CLI findings

Supabase documents migration of Auth tables, including users and hashed passwords, using a full Dashboard backup or SQL export/import. It warns that a different signing key invalidates existing tokens and requires users to sign in again; only reusable signing-key configurations can preserve token validity. The general CLI restore guide separately calls out Auth settings/API keys and other project configuration that must be reconfigured. See [Supabase Auth migration guidance](https://supabase.com/kb/troubleshooting/migrating-auth-users-between-projects), [Free-plan backup FAQ](https://supabase.com/kb/faqs/platform/free-plan-backups), [backup and restore](https://supabase.com/docs/guides/platform/migrating-within-supabase/backup-restore), [database backups](https://supabase.com/docs/guides/platform/backups), [CLI `db dump` reference](https://supabase.com/docs/reference/cli/supabase-db-dump), and [Auth signing keys](https://supabase.com/docs/guides/auth/signing-keys).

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

Auth export material contains email addresses, stable user IDs, user metadata, identity data and password hashes. Password hashes are still credential material. For this release, store any resulting archive encrypted at rest on the owner-approved protected local volume, restrict access, and keep it out of Git, CI artifacts, issue/PR comments and ordinary logs. The accepted scope defers off-device copies and separate key custody; the owner accepts that device-loss gap. The current local application backup's plaintext staging behavior must be reviewed before adding Auth tables; this report does not authorize changing it.

Auth and application data should come from the same `pg_dump` snapshot. Separate Auth and app exports can race with signup, account deletion, or task writes and can produce orphaned ownership rows or unused accounts. If the backup product cannot create one atomic combined snapshot, define a short controlled write/auth-change freeze and record its boundary; do not call independently timed files a coherent backup.

With a replacement signing key, access tokens issued by the source are invalid. Omitting refresh-token/session state also forces fresh sign-in. Reusing a legacy shared secret or supported shared signing key could preserve some token validity, but is not recommended for this beta and increases key-custody risk. The owner has accepted reauthentication; no production signing key should be copied for this design.

### Account recreation alternative

Recreating accounts is a possible fallback if compatible Auth row restore is unavailable. Ordinary recreation does not preserve the original password or, absent a separately verified UUID-assignment mechanism, the original user UUID. Recovery would require invitations/password resets plus a transactionally verified mapping of every owner reference across projects, tasks, recurrence series/rules, receipts, progress, restart origins and other future user-owned tables. It would alter provenance and create additional failure modes. This is disproportionate for the current two-user beta and less safe than preserving compatible Auth user/identity rows. No UUID-remapping procedure was implemented or tested.

## Minimum viable recovery and release gates

### Essential for the two-user recurrence release

1. Check the owner-controlled Dashboard organization plan and project's **Database → Backups** page. Free plan means no automatic backup/PITR under current Supabase guidance; record any visible capability but do not require an upgrade.
2. Before applying recurrence migrations or changing grants/worker state, create and locally verify the existing app-data backup against the actual installed migration mode. Retain the exact migration manifest and keep the deferred Broadcast migration excluded.
3. Pause app writes, account changes, migrations, and worker execution; then create the combined Auth/application SQL export described in the [backup runbook](../operations/backup-and-recovery.md) on a protected Windows volume. It is a manual event-driven operation, not a scheduled service.
4. Use a compatible initialized Supabase project for replacement recovery, let Supabase own the managed Auth schema, apply the approved application migrations, and import only the data. Preserve `auth.users.id` and linked email identities along with the same application owner UUIDs. Do not copy managed Auth DDL onto the target.
5. Verify row counts, UUID ownership links, foreign keys, RLS, RPC grants, recurrence provenance and post-restore API behavior before reopening writes.
6. Use a new signing key and require fresh sign-in. Do not restore sessions or refresh tokens. If existing password authentication does not work after restore, stop and use documented account recovery/password reset rather than inventing UUID mappings.

These are manual, event-driven steps. A Dashboard recovery point is not assumed on Free and its absence is not itself a blocker. The owner must accept the manual recovery-point and single-device-loss risks for this small beta. The combined Auth CLI export and replacement restore remain documentation-derived until the exact pinned CLI command has passed the narrow synthetic verification below; do not rely on it for production until then.

### Deferred wider-beta operational improvements

- Automated Auth backups and combined Auth/application backup tooling.
- Cloud or other off-device backup integration, automated schedules, retention and deletion.
- Comprehensive disaster-recovery automation, repeated full-stack restore drills and formal RPO/RTO service objectives.
- Preservation of active authentication sessions across project replacement.
- Full Supabase CLI-managed stack acceptance and hosted Auth export/restore rehearsal.

The existing local isolated acceptance is complete and passing; no additional Docker troubleshooting is planned. The prior CLI-managed `supabase start` probe remains a failed baseline probe and is not needed to test the direct CLI export. The smallest remaining verification is to run the exact pinned v2.120.0 combined `db dump` command from the runbook once against the existing kind of synthetic Auth-populated PostgreSQL/Supabase service container, verify required/omitted COPY sections, and import it transactionally into a clean compatible disposable target. No full CLI-managed stack is required.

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

The exact sanitized run is [machine-readable evidence](auth-recovery-local.json). It establishes behavior for these local image tags and the tested email/password configuration, not every hosted platform version or Auth feature. It used native `pg_dump` with exact table selection of `auth.users`, `auth.identities`, and the ten approved app tables in one snapshot; it did not use the pinned Supabase CLI schema-based command or its exclusions.

No production Auth backup, hosted migration, role/grant change, Cron configuration, recurrence activation, or application code change was made. The owner should confirm the Free plan and Dashboard backup/PITR display, then accept the manual, same-device recovery limits before activation. The exact pinned-CLI combined export command still needs its one focused synthetic export/restore check. Broader improvements above remain deferred.

## Recurrence activation checklist

**Completed evidence**

- Synthetic GoTrue/PostgREST acceptance restored persistent Auth and application ownership rows with the original synthetic UUIDs; both synthetic users authenticated again, owner RLS held, and source access/refresh tokens were rejected.
- The approved application migration manifest, Broadcast exclusion, recurrence-aware application-data restore, database-native worker acceptance, CI and prior owner-operated `pre-recurrence` app-data backup verification are recorded in the linked reports. The production backup itself was not opened here.

**Owner-executable checks**

- Confirm the organization plan and inspect the project's **Database → Backups** page for visible recovery points, retention, restore/download controls and PITR status. For the reported Free plan, expect no managed backups/PITR and use manual SQL export; do not upgrade solely for this.
- Confirm the actual Auth providers/MFA/SSO settings and the Dashboard project reference. Use the protected manual combined export and the existing app backup verifier after the approved schema is installed; accept and record the manual same-device limitation privately.

**Outstanding engineering work**

- Run the exact pinned Supabase CLI v2.120.0 combined Auth/schema/exclusion command once against Auth-populated synthetic data and restore it transactionally into a compatible disposable target. This is a focused acceptance gap; the earlier full CLI-managed stack failure does not need renewed troubleshooting.
- Separately complete the remaining recurrence activation gates in the integrated acceptance and final readiness reports: production RPC grants, effective service timeouts/resource limits, hosted worker authentication/timeout, client compatibility, browser/device acceptance, and recurrence-aware rollback controls.

**Deferred wider-beta work**

- Automated Auth backup, cloud/off-device backup integration, automated schedules/retention, comprehensive disaster-recovery automation, formal service recovery objectives, and preservation of active sessions.
