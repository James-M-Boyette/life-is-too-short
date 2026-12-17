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

The pinned Supabase CLI v2.120.0 was exercised against synthetic PostgreSQL/GoTrue/PostgREST stacks through the repository's Windows PowerShell 5.1 native-process boundary. The CLI exported and transactionally restored both `pre-recurrence` and `recurrence-installed` schema modes using a synthetic `--db-url` and the owned internal Docker network; it did not use the production link. The test confirmed the exact COPY table allowlist, repeated `--exclude` behavior, COPY terminators and dump footer, then rechecked the SHA-256 immediately before restore. Both mode-specific row-image comparisons, original password sign-ins and UUIDs, owner RLS, foreign-key audits, disabled public registration, omitted sessions/refresh tokens, old-token rejection, and absent worker state passed. Sanitized detail is in the [machine-readable acceptance](auth-recovery-local.json).

The pinned GoTrue image exposed 27 Auth tables: `audit_log_entries`, `custom_oauth_providers`, `flow_state`, `identities`, `instances`, `mfa_amr_claims`, `mfa_challenges`, `mfa_factors`, `mfa_recovery_code_sets`, `mfa_recovery_codes`, `oauth_authorizations`, `oauth_client_states`, `oauth_clients`, `oauth_consents`, `one_time_tokens`, `refresh_tokens`, `saml_providers`, `saml_relay_states`, `schema_migrations`, `scim_tokens`, `scim_users`, `sessions`, `sso_domains`, `sso_providers`, `users`, `webauthn_challenges`, and `webauthn_credentials`. The recovery command explicitly excluded the 25 tables other than `auth.users` and `auth.identities`; the CLI also applies its own platform migration exclusions. The fixture verified that initialized Auth state, audit/MFA/SSO/OAuth/SCIM/WebAuthn tables, sessions, and token records did not enter the export, avoiding conflicts with the replacement project's initialized managed Auth state and avoiding extra credential/configuration data.

The backup runbook now requires an exact allowlist comparison of every observed COPY table against the persistent Auth pair and the approved application tables. Unexpected non-empty table coverage stops the recovery before restore. The authenticated production Auth schema may differ from the pinned local GoTrue version; confirm the existing email/password-only assumptions in Dashboard and stop if another provider, MFA, SSO, SCIM, passkeys, or custom Auth hook is enabled. Any new table with data will be rejected until explicitly reviewed. The production application backup tool remains unchanged and continues to omit Auth.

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

### Ordered two-user deployment checklist

| Order / gate | Existing evidence | Remaining action and acceptance | Responsible party | Production access / separate authorization |
| --- | --- | --- | --- | --- |
| 1. Verify target and recovery assumptions | Owner-supplied hosted preflight records Free plan and substantial read-only findings; synthetic Auth acceptance covers email/password only. | Privately confirm Dashboard project reference, exact 8-predecessor migration history, plan/Backups/PITR display, email/password-only Auth configuration, and no unreviewed MFA/SSO/provider/hook. Stop on any mismatch or extra Auth feature. | Owner | Dashboard access; no database mutation. |
| 2. Pre-migration recovery point | Existing production app-only pre-recurrence backup was owner-created and locally verified; synthetic pinned-CLI pre-recurrence Auth/app export/restore passed. | Before recurrence DDL, pause task/Auth writes and workers; create the validated app-only pre-recurrence export and the manual combined Auth/app pre-recurrence export. Enforce exact COPY allowlist, record private size/hash, and recheck hash before any restore. Retain on approved encrypted local storage. | Owner | Hosted export access and explicit owner authorization; no agent access. |
| 3. Apply recurrence migrations | Exact reviewed source list is 8 predecessor + 13 recurrence migrations; Broadcast is deliberately excluded. Disposable migration/recovery rehearsal passed. | Apply only the reviewed 13 recurrence migrations to the verified project using the separately approved deployment procedure; require exact resulting 21-ID history and no Broadcast ID. Stop on partial/extra history. | Owner / database operator | Production DDL; separate explicit authorization required. |
| 4. Validate migrated schema and save a post-migration recovery point | Synthetic restore tested recurrence-installed mode; hosted preflight SQL is prepared. | Read-only confirm schema/functions/RLS/effective privileges and exact 21-ID history. Under a write/worker freeze, create a recurrence-installed app export and combined Auth/app export; exact table allowlist, completion framing and private hash must pass before writes resume. | Owner / authorized reviewer | Read-only hosted query plus hosted exports; explicit authorization for each production operation. |
| 5. Close effective authorization and resource gates | Local migrations revoke RPC execution by default; source-level allowlist and local privilege evidence exist. Resource/timeout limits were measured locally. | Run the prepared read-only hosted catalog checks. Approve only the documented authenticated RPC allowlist; preserve anon/service-role denials and direct lifecycle-write protections. Verify effective API/PostgREST deadlines, response ceiling, representative performance, migration compatibility, and API-only synchronization against actual hosted configuration. | Owner / database reviewer | Read-only inspection; any grant change, canary, or setting change requires separate authorization. |
| 6. Establish closed-app worker | Database-native scheduled-worker test passed in an isolated no-network PostgreSQL/pg_cron container; it is not hosted Cron evidence. | Read-only verify target scheduler support/configuration first. Separately rehearse the LOGIN-capable non-superuser scheduler, narrow NOLOGIN runner role, bounded timeouts/cadence, actual scheduled reconciliation and interruption behavior. Keep the job absent until that rehearsal passes. | Owner / database operator | Read-only extension/job inspection; role/job installation requires separate authorization. |
| 7. Prepare compatible client and rollback | Production build is API-only and recurrence-disabled by default; no private user cohort exists in static Pages. The final readiness report records the missing post-conversion rollback boundary. | Before activation, prepare and rehearse a recurrence-compatible bundle and narrow conversion/unsafe-operation disable control. It must preserve coherent reads, management, safe operations, retry recovery and history after persisted recurrence data exists. Verify cache/open-tab compatibility and no raw Broadcast route. | Application owner / release reviewer | Build review; public deployment and activation separately authorized. |
| 8. Controlled activation and monitoring | Synthetic end-to-end, resource and worker evidence is recorded; no hosted activation was done. | Activate only after gates 1–7, with exact grants, API-only clients, worker, observability and stop criteria. Watch response sizes/timeouts, RLS/RPC denials, mutation/materialization conflicts, reconciliation failures, auth/API limits and old-client behavior. Before conversion only, previous compatible task-only client may be restored. After conversion, never revert to task-only; use the rehearsed narrow controls while retaining all recurrence data/history. | Owner / release operator | Production grant/job/client operations; explicit authorization required. |

**Recovery workstream status:** the pinned-CLI synthetic export/restore gap is closed for the tested images and email/password model. No hosted Auth export/restore was run. The owner still performs gates 1–4 in order before/during migration, then gates 5–8 before activation. A Free-plan managed backup is not assumed or required; the owner must accept manual same-device recovery limits.

### Explicitly deferred wider-beta work

- Automated Auth backups; off-device/cloud copies; scheduling and retention; comprehensive disaster-recovery automation; formal RPO/RTO objectives; active-session preservation.
- Wider Auth providers/MFA/SSO/SCIM/passkeys unless separately designed and verified.
- Automatic recurrence Pause/resumption, Broadcast, and unrelated product work.

### Tooling state for the owner-run procedure

The installed Node `v24.22.3` binary is present under the existing Author Software nvm installation and worked when invoked directly. The nvm shim had no active version and its activation attempts were denied by this managed sandbox. The pinned Supabase CLI binary was independently verified as `2.120.0` through Windows PowerShell 5.1; the acceptance harness used that exact binary and did not require pnpm to launch it. The local pnpm shim could not start without an active Node selection, and an isolated Corepack attempt to fetch `pnpm@9.15.9` failed because `registry.npmjs.org` could not resolve. No global Node configuration, dependencies, or lockfile were changed.

If pnpm is not already active in the owner's regular PowerShell session, run these minimal commands before the owner-operated export and stop unless the reported versions match:

```powershell
nvm use 24.22.3
node --version
pnpm --version
pnpm exec supabase --version
```

Expected versions are Node `v24.22.3`, pnpm `9.15.9`, Supabase CLI `2.120.0`. Corepack may need registry access to obtain the pinned pnpm package manager, but no application dependency or lockfile update is required. The prior `supabase start` baseline probe remains failed and was not retried; this focused CLI test uses an existing internal-network PostgreSQL/Auth harness and does not require the full CLI-managed stack.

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
| Export persistent Auth + app/recurrence rows from one snapshot | **Passed** | Native `pg_dump`, exact 12-table selection, 7,918-byte output in the latest run; synthetic dump held in memory. |
| Restore with original UUIDs, email identities and password authentication | **Passed** | Row-image digests matched for each selected table; both original synthetic passwords authenticated. |
| Replacement owner isolation and foreign keys | **Passed** | PostgREST RLS remained owner-scoped; dynamic FK row audit plus owner/series relationships passed. |
| Old source token/session behavior | **Passed** | Source access token received HTTP 401 from replacement PostgREST; source refresh token could not be exchanged; no session/refresh rows were imported. |
| Signup disabled and recurrence worker absent | **Passed** | GoTrue reported `disable_signup=true`; public signup did not create a row; no `cron.job` catalog exists in the test DB. |
| Selected migration manifest | **Passed** | 21 approved migrations; Broadcast migration excluded. Manifest SHA-256 is recorded in the JSON evidence. |
| Pinned CLI Auth/application export, pre-recurrence | **Passed** | Actual Supabase CLI 2.120.0 through Windows PowerShell 5.1; five exact COPY sections (`auth.users`, `auth.identities`, and three predecessor app tables), 4,788 bytes in the latest run; 25 other Auth tables excluded. |
| Pinned CLI Auth/application export, recurrence-installed | **Passed** | Same actual CLI and process boundary; twelve exact COPY sections (Auth pair plus ten approved app/recurrence tables), 8,608 bytes in the latest run; all nonpersistent/managed Auth tables excluded. |
| Transactional restore from pinned CLI dumps in both modes | **Passed** | Rechecked dump size/hash immediately before a single-transaction restore. Source/target row images matched; original synthetic passwords and UUIDs worked; RLS, foreign keys and ownership held; source tokens failed, public registration stayed disabled, and worker state was absent. |
| Auth table inventory and unexpected coverage rejection | **Passed** | GoTrue v2.197.0 exposed 27 Auth relations; the command excluded all 25 beyond users/identities, and the harness required exact COPY set equality. A non-allowlisted relation makes the test fail before restore. |
| Full `supabase start` CLI-managed stack | **Failed probe; full stack not accepted** | A separate temporary v2.120 startup probe stopped during baseline application because `projects_id_user_id_unique` was already present. The test-owned resources were cleaned. The passing harness exercised the actual Supabase Postgres, GoTrue and PostgREST containers directly; it did not exercise Kong, Studio, Supabase CLI orchestration, Storage, Realtime, or managed hosted configuration. |
| Angular AuthStore/TasksStore recovery workflow | **Not Run** | The test covers real Auth and PostgREST service APIs and SQL persistence, not browser/client recovery or actual application startup against a replacement. |
| Hosted Auth export, actual hosted restore, Storage, config, signing keys, or full disaster recovery | **Not Run by design** | No hosted credentials, Auth records, or production backup contents were accessed. |

The exact sanitized outcomes are in [machine-readable evidence](auth-recovery-local.json). They establish behavior for PostgreSQL 17.11.0.004, GoTrue v2.197.0, PostgREST v14.5 and the email/password test configuration, not every hosted platform version or Auth feature. The harness tested both the previous native exact-table method and the pinned CLI's schema-based export with explicit exclusions and strict table coverage. No production Auth backup, hosted migration, role/grant change, Cron configuration, recurrence activation, or application code change was made.

The ordered table above is the consolidated deployment checklist. The recovery-specific synthetic verification is complete; production remains gated on owner-operated Dashboard and backup steps before migrations, the exact approved migration application, post-migration owner verification, and the separate hosted authorization/resource/worker/client/rollback gates before recurrence activation. The owner must accept manual, same-device recovery limits. Broader disaster-recovery automation remains deferred.
