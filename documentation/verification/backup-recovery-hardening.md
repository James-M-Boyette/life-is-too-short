# Backup and Recovery Hardening — Phase 1

**Branch:** `codex/backup-recovery-hardening`
**Base:** updated `main` after PR #146, `7af76508348913802b4c8daf11fa563dce44045a`
**Scope:** repository backup workflow and disposable synthetic PostgreSQL verification. No hosted project, credentials, prior backup file, retained owner-test database, or application code was accessed or changed.

## Summary

The existing owner-operated PowerShell backup command now has a closed target check, one coherent three-schema data export, explicit table-coverage validation, non-overwriting staging, a versioned hash manifest, and clear distinction between completed and partial exports. The original backup directory and external DPAPI credential helper were not opened. The credential wrapper can continue to wrap the same `pnpm run backup:prod` command; DPAPI protects credentials, not the exported SQL.

The new recovery runbook defines data coverage, safe target invocation, restore checks, Auth/platform boundaries, retention/RPO/RTO recommendations requiring owner approval, and pre-activation recovery gates. The synthetic test applied the exact approved 21-migration manifest to a disposable PostgreSQL 17.11 database, exported the 10 selected application tables, restored their schema and rows into a separate database, verified all row images and references, and ran recurrence reconciliation after restore without generating another occurrence.

This is logical application-data and migration-schema acceptance. It is not an actual Supabase CLI remote-target run, a GoTrue/Auth continuity test, a full Supabase platform recovery, or a hosted Cron rehearsal.

## Persistent object inventory

The selected backup schemas contain ten application tables:

| Object | Classification | Recovery treatment |
| --- | --- | --- |
| `public.projects` | Persistent user data | Back up all rows and original IDs, owners, hierarchy, and timestamps. |
| `public.tasks` | Persistent user data and history | Back up every column, including original `completed_at` values, dates, ordering, recurrence provenance and outcomes. |
| `public.recurring_series` | Persistent lifecycle state | Back up state, current rule, generation revision/cursors, head, dates and template. |
| `public.recurring_rule_versions` | Immutable persistent history | Back up every version and generation boundary; do not reconstruct history from only the current rule. |
| `recurrence_private.action_receipts` | Durable idempotency and retry state | Back up request identities, requests, revisions and affected task IDs. Never clear as routine restore cleanup. |
| `recurrence_private.completion_restart_origins` | Durable lineage certificate | Back up; it survives receipt pruning and identifies resumed completion-series roots. |
| `recurrence_private.generation_progress` | Durable generation cursor | Back up to prevent duplicate or skipped slots after recovery. |
| `recurrence_private.reconciliation_turns` | Persisted worker coordination | Back up last-attempt and blocked-boundary state so restore does not erase retry/throttle history. |
| `project_hierarchy_private.account_guards` | Persisted concurrency coordination | Back up even though guard rows can sometimes be recreated from project owners; preserve the revision state rather than assuming that private means disposable. |
| `recurrence_private.reconciliation_budgets` | Bounded transient execution accounting | Included in the dump and table allowlist. Migration comments state that old transaction counters contain no account/task data and are pruned in bounded batches, so stale counters may eventually be regenerated; no restore-time truncation is performed. |

The current migration chain defines the tables' schema, constraints, indexes, functions, triggers, RLS policies, roles, grants and default privileges. Those definitions are reproduced from version-controlled SQL rather than copied from the data dump. The selected source list is the eight application predecessors plus thirteen recurrence migrations:

```text
20261008000000_baseline.sql
20261008015654_add_delete_project_function.sql
20261024000602_add_task_dates.sql
20261029010526_add_task_ordering.sql
20261109020000_enforce_project_hierarchy_integrity.sql
20261109040000_restrict_application_privileges.sql
20261109050000_remove_raw_task_publication.sql
20261202000000_add_task_completed_at.sql
20261203000000_add_recurring_task_schema.sql
20261203010000_add_recurring_task_conversion.sql
20261203020000_add_recurring_task_outcomes.sql
20261203030000_add_recurring_task_rescheduling.sql
20261203040000_add_recurring_task_reconciliation.sql
20261203050000_add_recurring_series_state.sql
20261203060000_add_fixed_recurring_rule_revision.sql
20261203070000_reconcile_closed_recurring_windows.sql
20261203080000_add_fixed_recurring_series_resume.sql
20261203090000_add_completion_recurring_rule_revision.sql
20261207000000_add_completion_recurring_series_resume.sql
20261207010000_add_recurring_working_set_read.sql
20261208000000_add_exact_recurring_occurrence_materialization.sql
```

`20261109060000_add_private_task_broadcast.sql` remains deliberately excluded. PostgreSQL system catalogs, built-in roles, and server configuration are not application row data. The Supabase migration ledger and platform objects must be separately inspected/reconstructed; this script does not export `auth`, `storage`, or extension-managed schemas.

## Backup contract

The updated `scripts/backup-prod.ps1` preserves the existing command and external backup destination. Its operator invocation is:

```powershell
pnpm run backup:prod -- -ExpectedProjectRef '<project-ref>'
```

Before invoking the CLI, it requires the repository's linked project reference to match the expected reference and requires the operator to type that exact reference after checking the Dashboard. It rechecks the link immediately before and after export. It verifies the locked Supabase CLI version, invokes one `db dump` for `public,project_hierarchy_private,recurrence_private`, and checks required `COPY` table headers, PostgreSQL completion marker, recurrence all-or-none coverage, and an explicit table allowlist. `COPY` headers prove an empty table was included even when it contains no row lines. An unrecognized table fails until the allowlist is reviewed.

The dump first resides in a unique `.partial-*` directory. Only an export with successful validation receives `status: complete_validated` and is moved to a unique `app-data-*` directory. Any failure after staging leaves a `failed_or_partial` manifest; it is not restorable. Random unique directory names prevent timestamp collisions from overwriting earlier backups. The manifest includes its version, UTC timestamp, target reference and confirmation results, source commit, each selected migration filename/hash, a canonical migration-manifest hash, CLI version, schema mode/table list, dump byte size, SHA-256, completion marker and validation status. It explicitly marks Auth/Storage/platform state excluded.

Only the focused CLI flag behaviors were checked against the [official CLI reference](https://supabase.com/docs/reference/cli/supabase-config): `--schema` accepts a comma-separated schema list, `--use-copy` selects COPY form, and managed schemas including Auth/Storage are excluded. One `db dump` delegates to a single logical database dump, so application schemas share a consistent PostgreSQL snapshot ([PostgreSQL 17 `pg_dump`](https://www.postgresql.org/docs/17/app-pgdump.html)). The pinned CLI package resolves to 2.120.0 in the lockfile, but it could not be invoked locally in this environment because the configured Node manager reports no active Node.js version. No network or project target was supplied; the exporter itself has therefore not been invoked. The local test validates PostgreSQL dump semantics and the script's table-contract validator without impersonating a remote CLI execution.

## Synthetic verification

Command: `python -B scripts/test-backup-recovery.py`

Command: `powershell -NoProfile -ExecutionPolicy Bypass -File scripts/test-backup-validation.ps1`

| Check | Result | Evidence |
| --- | --- | --- |
| PostgreSQL container safety before migrations | **Passed** | PostgreSQL 17.11; network `none`; empty Docker port bindings; unique `litsbackup-*` name and assignment label; cleanup checks exact ownership label. |
| Exact selected migration manifest | **Passed** | 21 ordered migration files; deferred Broadcast migration excluded. Applied once to synthetic source; reconstructed target schema came from that installed source. |
| Representative synthetic fixture | **Passed** | Two Auth-FK account IDs; nested and separate-owner projects; ordinary completed task with non-null time and legacy completed NULL; fixed skipped occurrence; completion-based completed predecessor and generated pending successor; paused headless and ended series; two rule versions; action receipts, progress, reconciliation turns, budget row and restart lineage certificate. |
| Single data-only dump coverage | **Passed** | One PostgreSQL `pg_dump` selected `public`, `project_hierarchy_private`, and `recurrence_private`; ten `COPY` table headers; 11,519 bytes. The latest synthetic SHA-256 is recorded in the machine-readable report. Values are synthetic only. |
| Empty-table compatibility | **Passed** | Every selected table has a COPY section, including empty sections. The PowerShell validator also accepts empty pre-recurrence and recurrence table sections. |
| Pre-recurrence schema support | **Passed** | Native PostgreSQL dump accepted the optional missing-schema selector while returning the required public and hierarchy tables; the validator classifies only the required tables as the pre-recurrence mode. |
| Restore fidelity | **Passed** | Selected schema was reconstructed in a separate database; every row image in all ten selected tables matched exactly after data import. The migration/schema dump retained owners, constraints, RLS policies and grants. |
| Durable recurrence state coverage | **Passed** | Restored 5 series, 7 immutable rule versions, 3 receipts, 1 completion restart origin, 3 generation cursors, 1 budget row and 1 reconciliation turn. Fixture included 3 active series, a paused headless series and an ended series. |
| Restore integrity | **Passed** | Explicit owner FKs, project-parent ownership, hierarchy cycle, task/project/series/rule/predecessor relations, series head, receipts, restart origins, generation progress, and reconciliation-turn links had zero invalid references. |
| Completion timestamp trigger behavior | **Passed** | The import session used replica mode as in the previously inspected Supabase data dump. A new session reported `origin`; the trigger remained enabled; a positive-control completed-task INSERT replaced a supplied synthetic year-2000 timestamp. Historical non-null and legacy-null completion values matched exactly. |
| Client recurrence privileges | **Passed** | The restored migration schema denied anon recurrence reads, authenticated direct series writes and private receipt reads, and authenticated exact-slot RPC execution. |
| RLS account isolation and function owners | **Passed** | `authenticated` saw only its assigned owner rows (8 including the synthetic trigger positive control; the second owner saw 0 tasks). The tested protected tables retained RLS, `ensure_recurring_occurrence` remained owned by `recurrence_materializer`, and the hierarchy guard function remained owned by `project_hierarchy_checker`. |
| Reconciliation after restore | **Passed** | Existing worker batch completed under its migration-authorized reconciliation role; recurring task count stayed unchanged, with no duplicate occurrence generated. |
| Validator malformed-input cases | **Passed** | Seven PowerShell dump/target cases cover empty pre-recurrence, empty recurrence, partial recurrence tables, missing required table, unexpected table, missing completion marker and a mismatched linked ref that stops before `pnpm` invocation. |
| Manifest verification and checksum handling | **Passed** | Three additional PowerShell cases accept a valid synthetic manifest, reject a post-export checksum mismatch and reject a failed/partial manifest. The verifier also checks declared bytes, table allowlist/mode and completion marker. |
| Supabase CLI 2.120.0 actual invocation | **Blocked** | Local Node.js manager has no active version; no CLI export or credentials were invoked. GitHub CI does not prove Windows PowerShell behavior or hosted target correctness. |
| GoTrue Auth continuity / real sessions | **Not Run** | Auth in the harness is only a minimal synthetic FK fixture; no identities, password hashes, sessions or signing keys were accessed. |
| Hosted target, Cron or full Supabase recovery | **Not Run by design** | Requires separate owner authorization; no hosted mutation was attempted. |

Machine-readable sanitized synthetic evidence is in [backup-recovery-local.json](backup-recovery-local.json). The test uses no host paths mounted into the container and removes only its unique labeled container. It does not inspect or modify the retained port-4202 environment.

## Auth and managed state

The application tables reference stable `auth.users.id` values, but the app-data CLI export deliberately excludes the managed `auth` schema. Supabase documents a supported full backup or SQL migration path for Auth users/identities and password hashes. That can preserve IDs and passwords when the Auth rows are restored compatibly. Existing sessions are valid only if the original signing key remains usable; with a different key users must sign in again. Current asymmetric signing key material may not be exportable. Thus identity/password preservation is distinct from session continuity. If Auth recovery is unavailable, recreating invited users and transactionally remapping all owner references can restore access but changes UUIDs and requires new sign-in/password setup; this fallback needs separate rehearsal and authorization. No actual Auth records or secrets were inspected. See [Supabase Auth migration](https://supabase.com/kb/troubleshooting/migrating-auth-users-between-projects) and [signing keys](https://supabase.com/docs/guides/auth/signing-keys).

No Supabase Storage API use exists in the current application source. If files are added, database metadata does not restore object bytes. Migration history, project settings, invitation policy, API keys/resource limits, connection-based Cron jobs/credentials, Edge Functions/secrets and extension configuration are managed platform state and need separate recovery evidence. The owner has completed substantial read-only hosted inspection; direct agent-hosted inspection remains blocked. See [hosted preflight](recurring-tasks-hosted-preflight.md).

## Encryption and operational recommendations

DPAPI protects the existing CLI credential helper on its authorized Windows installation. It does not encrypt the `.sql` file. The manifest hash detects content change only when compared against a separately trusted manifest; it is neither encryption nor tamper-proof authentication. The SQL contains private task/project content and stable identifiers.

For the two-user beta, recommend an owner-approved encrypted Windows-compatible archive copied to owner-approved off-device storage, with the archive password recoverable from a separate password manager/sealed recovery method that is not on the same computer. Verify a synthetic archive can be decrypted from a replacement device before relying on it. This report selects neither provider nor key-custody arrangement.

Suggested, unapproved initial operating targets: weekly export while low churn and before each recurrence migration/grant/worker change; daily if one week of loss is too much. Weekly exports imply up to a seven-day RPO, daily exports up to a one-day RPO. Retain four weekly and three monthly copies, plus seven daily copies if daily. Target an RTO of one business day for a rehearsed application-data restore, excluding platform/Auth provisioning and support. Owner approval remains required for cadence, retention, RPO/RTO, storage/provider, encryption tool, secret custody, restore authority, egress budget and deletion schedule.

## Remaining gates

Before production recurrence activation, complete an owner-authorized rehearsal of the actual CLI export through the existing DPAPI wrapper, validate the resulting artifact and target, create and decrypt an encrypted off-device copy, and rehearse restore including Auth identity/session policy and post-import checks against a separate compatible Supabase environment. Document platform settings/managed resources and confirm migration ledger, ACLs, function owners, RLS, constraints and grants on the restore target. Preserve outstanding hosted API/resource limits, connection-authenticated Cron and effective timeout, browser/device acceptance, API-only client/cache transition, worker, monitoring, and recurrence-compatible rollback/kill-switch requirements. Do not use a task-only bundle after recurring conversions have been persisted.

The [owner runbook](../operations/backup-and-recovery.md) provides the exact local/future operator command and recovery boundaries. PR review and CI do not authorize a hosted backup, migration, grant, Cron installation, activation, or deployment.
