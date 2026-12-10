# Recurring Tasks — Hosted Supabase Read-Only Preflight

**Status, December 10, 2026:** This report was prepared on `codex/recurring-tasks-hosted-preflight`, based on updated `main` at merge commit `479c995832bae0bcb911cee2045f1cd7dc44a96e` after PR #145 merged. The hosted inspection is **Blocked before connection**. No hosted project was queried, and no credentials or hosted data were accessed.

## Outcome and access boundary

The production source configuration identifies the Supabase project reference `xvrcqlecgxmttrixvpln`. This is a source-level comparison value only; it does not prove which project is currently deployed or verify the Dashboard project name and organization.

No Supabase inspection connector is available in this session. The repository includes a Supabase CLI shim, but the local help invocation was blocked by the sandbox when the CLI attempted to write its telemetry file outside the workspace. No hosted CLI command was run. I did not inspect CLI credentials, use a signed-in browser profile, request elevated filesystem access, or attempt another connection method. There is no verified read-only session or confirmed Dashboard target available to this review, so inspection stopped before connecting as required.

The approved inspection blocks are prepared in [hosted deployment preflight queries](hosted-deployment-preflight-queries.md). They are query preparation, not evidence of hosted state. No database SQL, API request, Dashboard query, migration, mutation probe, grant change, job operation, configuration change, or deployment was performed.

## Check matrix

| Check | Status | Evidence / limitation |
| --- | --- | --- |
| PR #145 merged and updated-main starting point | **Passed** | GitHub reports PR #145 merged. The branch starts at merge commit `479c995832bae0bcb911cee2045f1cd7dc44a96e`. |
| Production source project reference | **Passed, source only** | `environment.prod.ts` contains the project reference above. Dashboard organization, project name, and currently deployed artifact were not verified. |
| Authorized read-only hosted access and target confirmation | **Blocked** | No approved authenticated SQL/Dashboard session or Supabase connector is available in this environment. Inspection stopped before connecting. |
| Database version, role, effective read-only enforcement, and inspection privileges | **Not Run** | Requires a verified target and approved read-only session. |
| Migration ledger versus ordered 21-file manifest; required predecessors and Broadcast exclusion | **Not Run** | The local manifest is recorded in the [integrated acceptance report](recurring-tasks-integrated-acceptance.md). Hosted history and live definitions were not checked. `20261109060000_add_private_task_broadcast.sql` remains deliberately excluded from the reviewed manifest. |
| Schema definitions, ownership, constraints, indexes, triggers, and drift | **Not Run** | No hosted catalog queries were executed. |
| RLS, effective table/column/function privileges, executor roles and memberships | **Not Run** | No hosted security catalog queries or mutation probes were executed. |
| Aggregate ownership, hierarchy integrity, task/account sizing | **Not Run** | No hosted rows or account aggregates were read. |
| Realtime publications, API exposure, service versions, and synchronization compatibility | **Not Run** | No Dashboard or hosted platform inspection was available. |
| Plan, spend controls, usage, quotas, service timeouts, response/egress limits | **Not Run** | Requires owner-authorized Dashboard/support evidence as well as database inspection. |
| Backups, PITR, recovery points, restore options, and restore rehearsal | **Not Run** | No backup configuration or recovery target was inspected. |
| pg_cron availability/settings/jobs and worker identity | **Not Run** | Local PostgreSQL/pg_cron evidence is documented in the [scheduled-worker report](recurring-scheduled-worker-local.json); hosted scheduler state was not inspected. |
| Production Pages artifact, runtime synchronization, recurrence gate, cached clients | **Not Run** | Source configuration is API-only with recurrence disabled, but deployed artifact and active clients were not checked. |
| Hosted migrations, grants, activation, or deployment | **Not Run by design** | These actions are outside this read-only assignment. |

## Owner-run inspection procedure

1. In the owner-controlled Supabase Dashboard, select the intended organization and project. Confirm the project reference is exactly `xvrcqlecgxmttrixvpln`, matching the production source configuration. Record the Dashboard organization/project names privately. Stop if the reference differs or the target cannot be confirmed.
2. Use an already-authorized inspection session whose effective privileges are suitable for read-only inspection. Do not create a role or share credentials, API keys, connection strings, emails, task content, or raw sensitive catalog output. If no appropriate existing read-only path is available, leave the checks blocked and request a separately approved access arrangement.
3. Open [hosted deployment preflight queries](hosted-deployment-preflight-queries.md). Submit the complete transaction wrapper and **one** approved numbered query block together in the same database session. The wrapper sets `BEGIN READ ONLY`, a 1-second lock timeout, a 15-second statement timeout, and `search_path=pg_catalog`, then ends with `ROLLBACK`. Do not split the wrapper across separate Dashboard submissions; if same-session transaction behavior cannot be established, stop.
4. Run the identity/version/privilege block first. Confirm the intended database and role, a compatible PostgreSQL version, `transaction_read_only=on`, and the expected 1-second lock / 15-second statement deadlines and `pg_catalog` search path. Stop on unexpected identity, ineffective read-only mode, insufficient visibility, a timeout, missing prerequisite, or any query error. A restricted or empty result is not proof of security.
5. Continue through the prepared blocks in order, obeying each conditional instruction (for example, only query migration columns or scheduler relations if the preceding existence check confirms them). Read the sizing output and low-load warning before running the recursive hierarchy check; stop if it is not suitable or times out. Compare hosted migration history to the exact ordered 21-file manifest in the integrated acceptance report and compare runtime object definitions; a ledger version alone does not prove source equivalence. Keep the Broadcast migration absent. Do not repair history or schema drift.
6. Obtain separate redacted Dashboard/support evidence for plan and spend limits, API/egress/compute usage, managed service versions, backups/PITR/restore capability, Pages artifact/client versions, and external API exposure settings. SQL cannot establish these platform facts.
7. Provide sanitized pass/fail/blocker summaries and only the minimum redacted evidence needed for review. Keep full catalog/function output private. The report can be completed after this evidence is available.

The SQL blocks are intentionally SELECT-only and are not an instruction to run application RPCs, write probes, DDL, migration commands, `supabase db push`, or hosted scheduler operations. Do not use a read-only query session to repair or work around denied access.

## Remaining activation blockers

No hosted release gate is cleared by this report. Before any separately authorized deployment or activation, the owner still needs verified migration/schema compatibility; least-privilege RLS and exact RPC allowlists; API gateway and timeout/response-budget evidence; production usage and workload assessment; backup/PITR and separate-target restore rehearsal; pg_cron role/job/cadence readiness; API-only and cached-client compatibility; browser/device acceptance; and the recurrence-compatible rollback bundle plus a narrowly scoped conversion/operation kill switch. Preserve the production recurrence-off state and additive history. Do not enable recurrence or apply migrations as part of resolving this blocked preflight.

## Source references

- [Final local release readiness](recurring-tasks-final-release-readiness.md)
- [Integrated acceptance and exact migration manifest](recurring-tasks-integrated-acceptance.md)
- [Prepared hosted inspection blocks](hosted-deployment-preflight-queries.md)
- [Database-native scheduled-worker evidence](recurring-scheduled-worker-local.json)
- Production source configuration: `src/environments/environment.prod.ts`
