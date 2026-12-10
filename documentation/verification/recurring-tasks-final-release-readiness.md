# Recurring Tasks — Final Local Release Readiness

**Status, December 9, 2026:** This review is on `codex/recurring-tasks-final-release-readiness`, based on updated `main` at `5adbe6a7540cc3d0c7b2dc1bffbf330a4af7d1f2` after PR #144 merged. It corrects one ordinary-use projection-budget defect, measures bounded local working-set/resource behavior, verifies a local scheduled worker, and prepares a read-only hosted preflight. Hosted Supabase, credentials, settings and data were not accessed. No hosted migration, grant, scheduler, activation, deployment or database change was made.

## Acceptance result

The present local source and selected disposable schema are suitable for independent review, but **production activation is not ready**. The current retained local Supabase stack has wildcard Docker published-port bindings; host-firewall isolation was not verified, so it cannot be called loopback-isolated. This environment was kept running on port 4202 as requested. Hosted effective grants/RLS, workload-specific service limits, a backup/restore rehearsal, browser/device acceptance and deployment-specific worker installation/cadence remain release gates.

The concrete projection defect is corrected in [the evaluator](../../src/app/features/tasks/recurrence/recurrence-projection.util.ts) and [TasksStore](../../src/app/features/tasks/state/tasks.store.ts): the coherent database read retains its established 90-day request and archive/materialized-slot metadata, while local projection enumeration stops at the current view's third civil date (today through today+2). The 500-result safeguard still returns an explicit unavailable state if the *evaluated* range truly exceeds it. No Upcoming dates were added, no server limit was raised, and no response was silently truncated.

## Test matrix

| Area | Status | Evidence / limitation |
| --- | --- | --- |
| Ordinary-use projection scale at 10, 20, 50 and 51 daily series | **Passed** | Actual TasksStore on local Auth/PostgREST remains `ready`; 51 visible projections are complete. Focused evaluator tests cover 10/20/50. The 90-day response metadata and archived-slot deduplication contract are unchanged. |
| Genuine evaluator/resource limit | **Passed** | Existing evaluator test still gets `unavailable / projection-limit-exceeded` when a full requested horizon produces more than 500 results. Invalid evaluation windows outside the coherent response are rejected. |
| Full Angular unit suite | **Passed** | 876 passed, 3 skipped across 43 passing files and 3 skipped files. The three skips are the existing opt-in local integration suites; the recurrence local suite was run separately and passed. |
| Complete RPC payloads at 100/1,000/5,000 tasks | **Passed** | Local authenticated PostgREST response bodies: 87,504 B / 4.35 ms; 871,505 B / 26.01 ms; 4,357,005 B / 110.74 ms. |
| Large recurrence metadata/history | **Passed** | One authenticated snapshot contained 31 relevant/management series, 35 rule versions, 38 materialized slots, 29 archived Skipped outcomes; complete response 95,233 B / 5.08 ms. The run also exercised a 25-row archived history cohort. |
| Full response transfer across management pages | **Passed** | 51-series test: complete page-one RPC 187,374 B, page-two RPC 129,461 B, combined 316,835 B / 29.47 ms. These sizes include the complete working-set response on each request, not just `management_page`. |
| Near response ceiling and explicit overflow | **Passed** | One synthetic 30,000-task response measured 25,933,006 B (77.3% of the 33,554,432 B ceiling) / 860.88 ms. A bounded 40,000-task workload returned SQLSTATE `54000`, no data response and no partial success. Both synthetic accounts/rows were removed by the runner. |
| Effective database timeout | **Passed with limitation** | Migration/catalog contract is 25,000 ms; prior disposable verification confirmed PostgreSQL cancels a function with a temporary 100 ms `statement_timeout` override. The 30k local call completed under a second. No 25-second wait was intentionally induced, and a hosted PostgREST/proxy timeout is not established by PostgreSQL catalog state. |
| Working-set and metadata query plans | **Passed with limitation** | `EXPLAIN (ANALYZE, BUFFERS)` of the RPC for the retained small synthetic owner: Function Scan 4.939 ms / 1,757 shared hits. On a transactionally inserted 30,000-row synthetic cohort, the owner-filtered eligible-task query used a Seq Scan plus sort, 30,007 rows, 493 shared hits / 8.056 ms; the read-only plan transaction was rolled back. Small retained-owner archive and management selectors used Seq Scans/sorts at 0 rows and 6 rows respectively (1 shared buffer, under 0.04 ms). These plans do **not** predict multi-tenant hosted cache/IO behavior or worst-case JSON aggregation. |
| Scheduled worker mechanism and actual due work | **Passed locally** | Local Postgres 17.11 had `pg_cron` 1.6.4 available/preloaded. A temporary Cron job used a NOLOGIN role with only private-schema USAGE and worker-entry EXECUTE, settable by `postgres` with SET-only/no inheritance. It invoked the existing worker with a 1-slot/1-series bound; one due ended-series occurrence changed to Missed with no JWT or Angular request. The job, extension, scheduler role/grants and synthetic account/fixture were removed afterward. |
| Worker interruption recovery and bounded backlog | **Passed by existing evidence** | Reused the verified [reconciliation database report](recurring-tasks-reconciliation.md): transaction rollback injection before cursor advance, retry/idempotency, one-to-100 slot / one-to-32 series limits, 100-unit transaction cap, five-second cooperative deadline, and independent-transaction controller cap. Not rerun here. |
| Runner rejects a skipped integration suite | **Passed** | The opt-in runner now requires the named real integration case and `Tests 1 passed (1)` in output; an exit code of zero from a skipped suite is insufficient. The actual local run reported one passing test. |
| Docker binding / network isolation | **Blocked** | Docker inspection showed API/Kong 58421, database 58422 and Inbucket 58424 with empty `HostIp` (Docker wildcard publication, represented as `0.0.0.0`). A loopback API URL alone does not constrain published ports. Host firewall or external-LAN reachability was not checked or changed. The harness now inspects and reports the binding; it does not mislabel this existing stack as loopback-only. |
| Missing generated Angular environment | **Source-corrected; deletion simulation Not Run** | `start` restores a missing/stale generated environment from the owned stack metadata; `status` reports that the local app configuration is missing/stale. The live generated file was retained because the owner's running app uses it. |
| Local stack/data preservation | **Passed** | Existing project `lits-recurrence-98752a75`, API port 58421, and port-4202 Angular process were not stopped/reset. All temporary integration/worker accounts and worker fixtures were verified absent. The owner account/data were not queried for content or modified. |
| Hosted Supabase, grants, backups and production activation | **Not Run by design** | No credentials/endpoints/settings were accessed. See the prepared read-only procedure and activation gates below. |
| Desktop/mobile browser, keyboard, screen reader and physical iPhone/Safari | **Not Run** | No browser was opened. TestBed/store coverage and local HTTP checks are not visual or device acceptance. |
| Periodic bandwidth and hosted performance | **Measured locally; hosted Not Run** | Estimates below use uncompressed local response bytes and the existing two-minute visible/online refresh interval. Network compression, cache behavior, hosted latency, quotas and overlapping-device traffic are unmeasured. |

### Local verification commands and limits

The assigned pinned pnpm commands could not be invoked in this shell: the configured nvm shim reported no active Node version, and Corepack could not fetch pinned pnpm 9.15.9 because registry network access was unavailable. Dependencies were unchanged. I used the installed repository `node_modules` and the available Node 22 runtime to run the equivalent local commands directly:

```powershell
node node_modules/@angular/cli/bin/ng.js test --watch=false
node node_modules/prettier/bin/prettier.cjs --check 'src/**/*.{ts,html,scss,css}'
node node_modules/@angular/cli/bin/ng.js build --configuration production
node node_modules/@angular/cli/bin/ng.js build --configuration ui-preview
node node_modules/@angular/cli/bin/ng.js build --configuration local-recurrence
node scripts/recurring-tasks-local-acceptance.mjs test
```

Results: 876 Angular tests passed and 3 existing opt-in suites were skipped; the authenticated local recurrence acceptance suite passed its single executed test; formatting and all three builds passed. Production emits the same existing style-budget warnings for AppSidebar (4.31 kB), TaskRow (7.36 kB) and Repeat Editor (4.66 kB) against the 4 kB warning budget; no budget was raised. A read-only HTTP check of `http://127.0.0.1:4202/` returned 200 and an Angular app root. The retained generated app configuration points to `127.0.0.1:58421`, enables API-only recurrence locally, and is non-production. No browser was opened. The generated config was not removed to simulate the missing-file case because the preserved running dev server uses it; missing/stale handling was source-reviewed instead.

No PostgreSQL/browser timezone discrepancy was reproduced in the existing golden recurrence-date evidence: UTC and IANA-zone date/DST fixtures are independently covered in the evaluator and database reports. This does not prove timezone-database parity for future political changes or every installed zone. Compare runtime/PostgreSQL tzdata versions and rerun the relevant golden cases during the authorized target preflight/canary.

## Resource measurements and practical limits

The measured complete response ceiling remains 32 MiB (`33,554,432` bytes), with SQLSTATE `54000` on overflow; the RPC's source limit remains a 90-day inclusive projection/metadata horizon, a 100-row management page maximum and a 25-second database statement budget. Eligible task count is deliberately unlimited so a complete working set is never silently truncated. The practical payload ceiling can therefore become a user-visible refresh error for unusually large accounts. A 30k short-title synthetic set consumed 77.3% of the ceiling; verbose Markdown descriptions, additional relevant series/rule JSON and archive metadata reduce the task count that fits.

The 40k overflow test built the full response before returning the explicit failure, as the existing SQL contract specifies. It was one bounded local run, not a stress test. Monitor complete response bytes, server timeouts, database memory/CPU, API gateway limits and error rates on an authorized canary. Do not raise the ceiling or add a task limit without a separately reviewed complete-set contract.

The app performs a visible/online safety refresh approximately every 120 seconds. Using local uncompressed sample bodies as a simple upper-bound estimate, 5,000 tasks at 4.36 MB/read is about 2.18 MB/minute or 131 MB/hour for one continuously visible client; the 30,000-row 25.94 MB sample is about 12.97 MB/minute or 778 MB/hour. The 95 KB 31-series history sample is about 48 KB/minute or 2.9 MB/hour. These estimates assume repeated full responses and no HTTP compression; multiple open clients multiply them. Management navigation adds a complete RPC transfer for each page: the measured two-page 51-series visit transferred 317 KB total. Evaluate actual compressed bytes, active-tab count, API quotas and bandwidth on a staged hosted canary before broad activation.

The 30k EXPLAIN shows a Seq Scan was selected for the small local table where nearly all rows belonged to one user; that is not itself a defect. The working-set RPC top-level plan is a PL/pgSQL Function Scan, so ordinary EXPLAIN does not expose its nested CTE plans. The source indexes and prior 100/1k/5k measurements are useful but do not substitute for a target-scale hosted plan/canary. Use `auto_explain` only with a reviewed, bounded, secret-safe plan capture if deeper nested plans are needed.

## Closed-app worker readiness

Supabase documents Cron as a `pg_cron`-backed Postgres scheduler with a dashboard/job history; it recommends at most eight concurrent jobs and individual jobs under ten minutes ([Cron documentation](https://supabase.com/docs/guides/cron), [installation guide](https://supabase.com/docs/guides/cron/install)). The local stack reported the extension available at 1.6.4, loaded through `shared_preload_libraries`, database `postgres`, `cron.use_background_workers=off`. The local scheduled call succeeded with its SQL command executing as a purpose-built `recurrence_cron_*` NOLOGIN job principal. The initial experiment also confirmed that a raw `postgres` Cron job cannot call the private worker function without an explicit worker-entry grant; the correct local test uses the narrowly scoped job role rather than granting the application/API roles or the core worker role to the scheduler.

The successful test was a real committed scheduled reconciliation, not just a direct function invocation. It ran while there was no Angular client request; the retained Angular dev server was left running and idle to preserve the owner's port-4202 session. Existing database verification covers injected transaction interruption and explicit subsequent retry. The recurring Cron job is **not left installed** in the owner's stack, so manual acceptance data will not change in the background. This proves the local mechanism, not hosted extension availability, hosted Cron role wiring, production cadence or closed-app behavior on a hosted deployment.

For production, the least-privilege shape to review is a NOLOGIN `recurrence_cron_runner` with only `USAGE ON SCHEMA recurrence_private` and `EXECUTE` on `run_reconciliation_batch(integer,integer)`. The trusted scheduler identity receives only `SET TRUE, INHERIT FALSE` membership in that job role; the job command sets the role before calling the function. The migration-defined `recurrence_reconciler` remains the SECURITY DEFINER owner and has no API membership. No service-role key, HTTP request, JWT, or credentials belong in a scheduled command. The role, grant, schedule/cadence, external statement timeout and rollback procedure must be reviewed and explicitly installed after hosted preflight; they are not in the current migration manifest.

## Local acceptance harness corrections

[`scripts/recurring-tasks-local-acceptance.mjs`](../../scripts/recurring-tasks-local-acceptance.mjs) retains its exact 21-file migration list and SHA-256 source checks, its explicit exclusion of `20261109060000_add_private_task_broadcast.sql`, isolated generated Angular configuration, and unique owned project identity. It now inspects Docker's actual published port bindings instead of inferring isolation from `http://127.0.0.1`. The retained stack's ports are wildcard-bound; no firewall changes or stack restart were made. `start` regenerates a missing/stale local Angular environment from its existing ignored metadata; `status` distinguishes stack health from generated-app-config health. The opt-in runner now fails when the named authenticated integration case was skipped.

The runnable commands remain:

```powershell
& 'C:\Users\james\AppData\Local\Author Software\nvm\installs\v24.22.3\node.exe' scripts/recurring-tasks-local-acceptance.mjs status
& 'C:\Users\james\AppData\Local\Author Software\nvm\installs\v24.22.3\node.exe' scripts/recurring-tasks-local-acceptance.mjs test
& 'C:\Users\james\AppData\Local\Author Software\nvm\installs\v24.22.3\node.exe' scripts/recurring-tasks-local-acceptance.mjs worker
```

`worker` installs pg_cron only for its disposable test, creates a temporary synthetic Auth account and due ended-series fixture, waits for a real scheduled execution, then removes the job, role, grants, extension and account. `stop` was not run. The wildcard binding is a local security limitation: until host firewall isolation is separately confirmed or a replacement local stack is explicitly authorized, do not describe the retained stack as network-isolated. Its data is synthetic, but its generated API endpoint/credentials should still be treated as private.

## Read-only hosted preflight and controlled rollout

The detailed query blocks are in [hosted-deployment-preflight-queries.md](hosted-deployment-preflight-queries.md), extended by this assignment. They must be run only after separate owner authorization against an explicitly verified project, read-only role and session. No query in that document was executed here. Review PostgreSQL version, complete migration history, schemas/functions/owners, effective executor/API memberships, RLS/policies, direct-write/column privileges, pg_cron availability/current jobs, relevant gateway settings, publications and active connections. Capture only redacted evidence. A query timeout, hidden rows or missing catalog object is inconclusive.

Before any production DDL or grants, the owner must confirm correct Supabase project and organization, spend/quotas and maintenance window; obtain a current backup/PITR recovery point and rehearse restore into a separate project; and confirm coverage for Auth/configuration/Storage. Database backups do not restore external Storage objects; the [Supabase backup guide](https://supabase.com/docs/guides/platform/backups) describes this boundary. Capture the deployed Pages bundle, API-only/Broadcast mode, feature defaults, service-worker/cache policy, open-tab/client versions and supported PostgreSQL/PostgREST/Auth/Cron versions. Do not expose or copy credentials into this report.

### Exact database manifest

The approved manifest is the existing 21 ordered migrations in the [integrated acceptance report](recurring-tasks-integrated-acceptance.md), from `20261008000000_baseline.sql` through `20261208000000_add_exact_recurring_occurrence_materialization.sql`. It includes the baseline and task date/order/hierarchy/privilege/publication predecessors, completion, schema/conversion/outcome/reschedule/reconciliation/series-state/rule-revision/resume/working-set and materialization migrations. It deliberately excludes the deferred `20261109060000_add_private_task_broadcast.sql`. Compare local source SHA-256 values and hosted ledger versions before considering changes; do not use general `supabase db push` or automatic ledger repair.

### Activation order and rollback

1. Complete read-only project/version/history/role/RLS/gateway preflight. Any mismatch blocks rollout.
2. Verify a recoverable backup and separate-project restore rehearsal. Rehearse the exact migration bytes and grants on a matching disposable environment.
3. Install only the approved ordered manifest, excluding Broadcast. Confirm function owners, empty search paths, row-security/timeout settings, helper-role flags and absence of unintended migration role memberships.
4. Establish the owner-reviewed `recurrence_cron_runner` role and job grants, external statement/lock limits and bounded cadence. Confirm role effective privileges and a successful reconciler run before leaving a job active. Never use `service_role` as the scheduler.
5. Roll out API-only synchronization while recurrence stays disabled. Verify the selected public RPC grants are closed for anon/service_role and enabled only for authenticated clients that require them; direct table writes still cannot change lifecycle state/provenance.
6. Canary the recurrence-enabled bundle with a small owner cohort. Exercise RLS/anonymous/cross-owner/direct-write denial on an isolated fixture, actual working-set size/latency, timeout, full response and paging costs, worker job history, recovery, multi-device refresh and cached old-client compatibility. Old task-only tabs must remain safe; do not enable raw task Broadcast.
7. Monitor API timeouts/SQLSTATE `54000`, response bytes, read bandwidth, read and mutation latency, slot/materialization conflicts, stale snapshots, `catch_up_required`, blocked series, worker run failures/duration, database CPU/storage, Auth/API usage, cache/client versions and user reports. Enforce an explicit stop threshold before expanding the cohort.
8. Roll back by disabling the recurrence feature gate and rolling the client bundle back; keep additive schema, task rows, receipts, rule versions and occurrence history intact. If the worker is faulty, unschedule it and revoke only the scheduler job role membership/entry grant after verifying no run is active. Do not delete recurrence history or run down-migrations as a rollback. Preserve existing task-only behavior and investigate in a restored rehearsal environment.

The feature stays disabled in default and production configuration until every gate is approved. Hosted inspection, migration, role grants, job installation, feature activation and deployment are all outside this assignment.

## Remaining owner acceptance and Quality-of-Life candidates

The actual browser/manual checklist and physical iPhone/Safari review remain in the [integrated acceptance report](recurring-tasks-integrated-acceptance.md). Use only the synthetic app on `127.0.0.1:4202`; do not use a signed-in browser profile for isolated acceptance. This assignment did not open a browser.

Recorded future candidates remain unimplemented: persistent relative recurring-series order; occurrence-specific order overrides; optional time-of-day grouping; pinning/exact scheduled times; indefinite Pause versus Pause-until-date; early Resume or extending Pause; and refining the paused-series management interface. Automatic server-side resumption requires separate product/design/database review.

## Status-document synchronization

This report supersedes the older release-readiness statements in [Current Status](../project-context/Current_status.md), [Product Roadmap](../project-context/product_roadmap.md), [Recurring Tasks implementation plan](../features/recurring-tasks-implementation-plan.md) and [integrated acceptance report](recurring-tasks-integrated-acceptance.md). PR #144 is merged; this assignment is open as [PR #145](https://github.com/James-M-Boyette/life-is-too-short/pull/145) and remains unmerged pending review.
