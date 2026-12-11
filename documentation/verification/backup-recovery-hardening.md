# Backup and Recovery Hardening — Phase 1

**Branch:** `codex/backup-recovery-hardening`
**Base:** updated `main` after PR #146, `7af76508348913802b4c8daf11fa563dce44045a`
**Scope:** repository backup workflow and disposable synthetic PostgreSQL verification. No hosted project, credentials, prior backup file, retained owner-test database, or application code was accessed or changed.

## Summary

### Independent review corrections

The findings A–E are addressed on this branch. `-ExpectedSchemaMode pre-recurrence|recurrence-installed` is required for export, validation and verification; the export itself no longer determines expected table coverage. The mode is independently matched to linked migration history (exactly eight predecessor migrations or all 21 approved migrations), with before/after target and baseline checks. Available approved migration hashes, actually installed IDs/names, pending names, Broadcast exclusion, source commit and relevant cleanliness are distinct manifest fields. Intermediate/unknown states and uncommitted relevant inputs fail closed. Before/after migration observations are not atomic with `pg_dump`; concurrent schema changes are prohibited operationally.

PR CI exposed two Windows-only assumptions in the new orchestration test: the synthetic checkout normalized line endings while the manifest had been generated from working-tree bytes, and GitHub's runner represented the same repository directory with an 8.3 short path. The allowlist now hashes canonical UTF-8/LF migration content, the test constructs a clean CRLF checkout, and a unique root marker verifies CLI working-directory identity without comparing path spellings. This preserves exact committed migration source identity and tests the intended repository root across Windows path representations.

Dump validation is intentionally limited to the supported plain pg_dump COPY framing: exact first-line format, one COPY block per expected table, valid `\\.` terminators, required expected sections including empty tables, completion marker after data, and supported trailing session/footer lines. COPY payload lines are not parsed as SQL. This establishes structure/coverage only, not restore fidelity.

The PowerShell orchestration regression test runs the actual script in a temporary committed checkout against an injected fake `pnpm` command; it tests target confirmation, linked reference and migration list checks, pinned-version gates, command arguments and repository-root cwd, manifest publication, failures, partial artifacts and non-overwrite behavior. Separately, the pinned CLI binary 2.120.0 completed an actual synthetic `db dump` over an internal Docker network with no host-published ports. The repository validator accepted that output, including its observed replica preamble and session-control footer. The disposable restore source and fresh target are separate PostgreSQL containers, both network-none; the target independently applied migrations rather than receiving a schema dump from the source.

Latest commands:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/test-backup-validation.ps1
python -B scripts/test-backup-recovery.py
python -B scripts/test-supabase-cli-backup.py
```

Results: 33 Windows PowerShell cases passed, including manifest-tampering rejection for incorrect COPY counts, omitted empty-table coverage and altered deferred-migration hashes, plus clean CRLF Windows-checkout acceptance; the ten-table restore preserved all row images, validated 23 foreign keys and matched selected schema/security catalogs and role membership; a real Skip receipt replay was unchanged; the post-restore worker generated one due occurrence (task count 1→2, cursor 1→2, series revision 1→2, rule history unchanged) and a second run left the snapshot equal. Machine evidence is in [backup-recovery-local.json](backup-recovery-local.json) and [supabase-cli-backup-local.json](supabase-cli-backup-local.json).

The owner-operated PowerShell backup command now requires an explicit expected schema mode independently checked against linked migration-history evidence, a closed target check, exact migration source hashes, complete COPY framing, non-overwriting staging, and a strict versioned manifest. The original backup directory and external DPAPI credential helper were not opened. The credential wrapper can continue to wrap the same `pnpm run backup:prod` command; DPAPI protects credentials, not the exported SQL.

The runbook now distinguishes available migration sources, installed baseline, pending migrations, and excluded Broadcast migration, and requires restoring the matching schema baseline before any separately authorized upgrade. The synthetic test applied the exact 21-migration manifest to independent disposable PostgreSQL 17.11 source and target containers, restored all ten selected application tables, validated every selected-schema foreign key and the schema/security catalog, replayed a real Skip receipt, denied cross-owner access, generated one due fixed occurrence after restore, and verified repeat-run idempotency.

The pinned Supabase CLI 2.120.0 was also exercised against synthetic PostgreSQL on a Docker internal network with no published host ports. This is not a linked or hosted CLI export, a GoTrue/Auth continuity test, a full Supabase platform recovery, or a hosted Cron rehearsal.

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
pnpm run backup:prod -- -ExpectedProjectRef '<project-ref>' -ExpectedSchemaMode recurrence-installed
```

Before invoking the CLI, it requires the repository's linked project reference to match the expected reference and requires the operator to type that exact reference after checking the Dashboard. The explicit mode is `pre-recurrence` only for the exact eight-migration predecessor baseline, or `recurrence-installed` only for all 21 approved migrations. Installed migration history is independently observed with pinned `supabase migration list --linked` before and after export. It rechecks the link, rejects baseline drift/intermediate states, requires clean relevant source files, and executes the CLI from this same repository root. The before/after observations are not atomic with the data dump; schema changes during backups are prohibited operationally. The bounded dump validator accepts supported plain PostgreSQL COPY output only: one section per expected table (empty sections allowed), each terminated by `\\.`, all expected sections before one completion marker. Unsupported formats, missing/duplicate sections and unexpected tables fail explicitly.

The dump first resides in a unique `.partial-*` directory. Only an export with successful validation receives `status: complete_validated` and is moved to a unique `app-data-*` directory. Any failure after staging leaves a `failed_or_partial` manifest; it is not restorable. Random unique directory names prevent timestamp collisions from overwriting earlier backups. The manifest records expected versus observed schema coverage, target identity/confirmation, source commit and clean relevant working tree, exact available migration source hashes, independently observed installed and pending migrations, excluded Broadcast migration, CLI version, dump bytes/hash and structural validation. SHA-256 is an integrity checksum only, not encryption or authenticated tamper protection.

The pinned CLI executable `2.120.0` was invoked directly from the lockfile-resolved package, without installing or changing global Node. It dumped ten selected application tables from synthetic PostgreSQL 17.11 reachable only over an internal Docker network. The repository PowerShell validator accepted that actual CLI output. This confirms local CLI syntax/format compatibility, not the complete `pnpm`/linked-project export path; the latter was exercised through a controlled fake CLI in the PowerShell orchestration tests. No hosted link, token or credentials were accessed. One `db dump` is one logical database dump/snapshot for selected schemas ([PostgreSQL 17 `pg_dump`](https://www.postgresql.org/docs/17/app-pgdump.html)); independently queried migration history is observed before and after, not within that snapshot.

## Synthetic verification

Command: `python -B scripts/test-backup-recovery.py`

Command: `powershell -NoProfile -ExecutionPolicy Bypass -File scripts/test-backup-validation.ps1`

Command: `python -B scripts/test-supabase-cli-backup.py`

| Check | Result | Evidence |
| --- | --- | --- |
| PostgreSQL container safety before migrations | **Passed** | PostgreSQL 17.11; network `none`; empty Docker port bindings; unique `litsbackup-*` name and assignment label; cleanup checks exact ownership label. |
| Exact selected migration manifest | **Passed** | 21 ordered migration files; deferred Broadcast migration excluded. Applied independently to the synthetic source and separately initialized target. |
| Representative synthetic fixture | **Passed** | Two Auth-FK account IDs; nested and separate-owner projects; ordinary completed task with non-null time and legacy completed NULL; fixed skipped occurrence; completion-based completed predecessor and generated pending successor; paused headless and ended series; two rule versions; action receipts, progress, reconciliation turns, budget row and restart lineage certificate. |
| Single data-only dump coverage | **Passed** | Native PostgreSQL dump selected `public`, `project_hierarchy_private`, and `recurrence_private`; ten COPY sections; 13,442 bytes. SHA-256 is recorded in the machine-readable report. Values are synthetic only. |
| Empty-table compatibility | **Passed** | Every selected table has a COPY section, including empty sections. The PowerShell validator also accepts empty pre-recurrence and recurrence table sections. |
| Pre-recurrence schema support | **Passed** | Native PostgreSQL dump accepted the optional missing-schema selector while returning the required public and hierarchy tables; the validator classifies only the required tables as the pre-recurrence mode. |
| Restore fidelity and schema reconstruction | **Passed** | A separately initialized PostgreSQL 17.11 target applied the exact 21 approved migrations independently of the source, then restored the data-only dump. Every row image in all ten selected tables matched; constraints, indexes, triggers, function owners, effective grants, RLS/policies and required role memberships matched selected catalog snapshots. |
| Durable recurrence state coverage | **Passed** | Restored 6 series, 8 immutable rule versions, 5 receipts, 1 completion restart origin, 3 generation cursors, 1 budget row and 1 reconciliation turn. Fixture included 4 active series, a paused headless series and an ended series. |
| Restore integrity | **Passed** | All 23 selected-schema foreign keys were revalidated on restored data. Explicit owner FKs, project-parent ownership, hierarchy cycle, task/project/series/rule/predecessor relations, series head, receipts, restart origins, generation progress and reconciliation-turn links had zero invalid references. |
| Completion timestamp trigger behavior | **Passed** | The actual pinned CLI output starts with `SET session_replication_role = replica;`. This suppresses ordinary trigger execution during COPY import while leaving the catalog trigger enabled. Restored row images match the untouched source reference, including non-null and legacy NULL completion timestamps. The restore connection then closes; a new session reports `origin`, and a positive-control completed-task INSERT replaces a synthetic year-2000 timestamp. |
| Client recurrence privileges | **Passed** | The restored migration schema denied anon recurrence reads, authenticated direct series writes and private receipt reads, and authenticated exact-slot RPC execution. |
| RLS account isolation and function owners | **Passed** | `authenticated` saw only its assigned owner rows (9 and 1 after the synthetic trigger positive control); cross-owner read and update affected no rows. Protected tables retained RLS, `ensure_recurring_occurrence` remained owned by `recurrence_materializer`, and the hierarchy guard function remained owned by `project_hierarchy_checker`. |
| Reconciliation after restore | **Passed** | Worker batch generated exactly one due fixed occurrence (task count 1→2, cursor 1→2, series revision 1→2); rule history remained unchanged. A second worker run left task count, cursor, revision and history unchanged. |
| Validator malformed-input cases | **Passed** | Fifteen PowerShell parser cases cover expected-mode fail-closed behavior, empty/partial/duplicate/unexpected/malformed/truncated/misplaced COPY/footer sections, payload that resembles SQL, unsupported formats, the actual Supabase replication-role preamble, and observed `RESET ALL;` footer. |
| Manifest verification and checksum handling | **Passed** | Orchestration cases accept a valid synthetic manifest, reject changed dump hashes and failed/partial artifacts, verify expected mode and provenance, reject tampered COPY counts, empty-table coverage and excluded-migration hashes, accept clean Windows CRLF migration checkouts through canonical Git-source hashes, and ensure previous completed backups remain unchanged. |
| Supabase CLI 2.120.0 actual invocation | **Passed, synthetic only** | Direct pinned executable completed `db dump` against synthetic PostgreSQL on an internal Docker network, no published host ports, ten COPY sections; PowerShell validator accepted output. No linked or hosted target was accessed. |
| GoTrue Auth continuity / real sessions | **Not Run** | Auth in the harness is only a minimal synthetic FK fixture; no identities, password hashes, refresh tokens, sessions or signing keys were accessed. |
| Hosted target, Cron or full Supabase recovery | **Not Run by design** | Requires separate owner authorization; no hosted mutation was attempted. |

The `Backup workflow validation` Windows job now runs the PowerShell validator/orchestration suite on pull requests. Production build and Pages deployment wait for that job on main pushes; pull requests still do not run deployment jobs.

Machine-readable sanitized synthetic evidence is in [backup-recovery-local.json](backup-recovery-local.json) and [supabase-cli-backup-local.json](supabase-cli-backup-local.json). The restore test uses no mounted host paths, network-none containers and exact-label cleanup. The actual CLI test uses an internal-only Docker network with no published host ports and exact-label cleanup. Neither inspected or modified the retained port-4202 environment.

## Auth and managed state

The selected app-data export excludes Auth identities, password hashes, refresh tokens, persisted session state and project/client configuration. Retaining a signing key alone does not guarantee session continuity: refresh tokens/session state, signing material, project/client configuration and compatible Auth behavior are all relevant. No actual Auth rows, credentials or signing material were accessed; no GoTrue continuity claim is made. Auth identity/session recovery remains a separately authorized procedure. See [Supabase Auth migration](https://supabase.com/kb/troubleshooting/migrating-auth-users-between-projects) and [signing keys](https://supabase.com/docs/guides/auth/signing-keys).

No Supabase Storage API use exists in the current application source. If files are added, database metadata does not restore object bytes. Migration history, project settings, invitation policy, API keys/resource limits, connection-based Cron jobs/credentials, Edge Functions/secrets and extension configuration are managed platform state and need separate recovery evidence. The owner has completed substantial read-only hosted inspection; direct agent-hosted inspection remains blocked. See [hosted preflight](recurring-tasks-hosted-preflight.md).

## Encryption and operational recommendations

DPAPI protects the existing CLI credential helper on its authorized Windows installation. It does not encrypt the `.sql` file. The manifest hash detects content change only when compared against a separately trusted manifest; it is neither encryption nor tamper-proof authentication. The SQL contains private task/project content and stable identifiers.

For the two-user beta, recommend an owner-approved encrypted Windows-compatible archive copied to owner-approved off-device storage, with the archive password recoverable from a separate password manager/sealed recovery method that is not on the same computer. Verify a synthetic archive can be decrypted from a replacement device before relying on it. This report selects neither provider nor key-custody arrangement.

Suggested, unapproved initial operating targets: weekly export while low churn and before each recurrence migration/grant/worker change; daily if one week of loss is too much. Weekly exports imply up to a seven-day RPO, daily exports up to a one-day RPO. Retain four weekly and three monthly copies, plus seven daily copies if daily. Target an RTO of one business day for a rehearsed application-data restore, excluding platform/Auth provisioning and support. Owner approval remains required for cadence, retention, RPO/RTO, storage/provider, encryption tool, secret custody, restore authority, egress budget and deletion schedule.

## Remaining gates

Before production recurrence activation, complete an owner-authorized rehearsal of the actual CLI export through the existing DPAPI wrapper, validate the resulting artifact and target, create and decrypt an encrypted off-device copy, and rehearse restore including Auth identity/session policy and post-import checks against a separate compatible Supabase environment. Document platform settings/managed resources and confirm migration ledger, ACLs, function owners, RLS, constraints and grants on the restore target. Preserve outstanding hosted API/resource limits, connection-authenticated Cron and effective timeout, browser/device acceptance, API-only client/cache transition, worker, monitoring, and recurrence-compatible rollback/kill-switch requirements. Do not use a task-only bundle after recurring conversions have been persisted.

The [owner runbook](../operations/backup-and-recovery.md) provides the exact local/future operator command and recovery boundaries. PR review and CI do not authorize a hosted backup, migration, grant, Cron installation, activation, or deployment.
