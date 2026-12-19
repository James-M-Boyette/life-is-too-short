# Recurring Tasks — Connection-Based pg_cron Acceptance

**Status, December 19, 2026:** The database-native scheduled-worker gate passed in a uniquely owned disposable PostgreSQL container using the owner-reported hosted execution mode: `cron.host=localhost`, `cron.use_background_workers=off`. The container used Docker network `none`, no host-published ports, synthetic credentials and data, and was removed by the harness. No hosted Supabase, retained owner-test database, Windows firewall, global Docker configuration, production configuration, grants, migrations, scheduler or recurrence activation was accessed or changed.

## Acceptance evidence

Command:

```powershell
python scripts/test-recurring-scheduled-worker.py --report documentation/verification/recurring-scheduled-worker-local.json
```

The harness verified the container's actual network mode and port bindings before installing `pg_cron` or applying the scheduled worker. It applied the current approved 22-file source manifest (8 predecessors plus 14 recurrence migrations), with the deferred Broadcast migration absent. PostgreSQL was 17.11 and pg_cron was 1.6.4.

| Check | Result | Evidence |
| --- | --- | --- |
| Connection-based configuration | **Passed** | `cron.host=localhost`, `cron.use_background_workers=off`, and `listen_addresses=localhost`; Docker network `none`; empty host port bindings and published ports. |
| Authentication and credential handling | **Passed** | SCRAM authentication failed when the synthetic scheduler credential file was absent, without changing recurrence state. With a random synthetic password delivered over container stdin to the PostgreSQL process user's `.pgpass` (mode `0600`, owner `postgres`), scheduled connection authentication succeeded. The secret was absent from job SQL, logs, output and evidence. |
| Effective identity and privilege | **Passed** | The scheduled database session recorded `session_user=recurrence_cron_test`, `current_user=recurrence_test_job`, and a loopback client address. The login scheduler was non-superuser, `NOINHERIT`, `NOBYPASSRLS`, had no direct task or worker-function privileges, and had only `SET` membership in the runner. The narrow runner executed the existing batch entry point, whose owner remained `recurrence_reconciler`. API roles remained unable to invoke the worker. |
| Fixed generation and expired Replace handling | **Passed** | A scheduled call generated today's fixed index-1 task and changed the expired Replace occurrence to `missed`. The initiating synthetic occurrence remained present. |
| Interrupted transaction and retry | **Passed** | The scheduled transaction ran the worker and then hit an intentional SQL error. `cron.job_run_details` recorded failure; complete task/series/generation-progress state matched the pre-run snapshot. A later scheduled run completed the work successfully. |
| Repeat-run idempotency | **Passed** | The complete snapshot was captured after the first successful execution and before scheduling the second. The second committed execution succeeded; the resulting snapshot was identical. Worker runs took 0.278 s and 0.061 s. |
| Statement and lock timeout behavior | **Passed** | A real lock conflict was canceled at the 2 s `lock_timeout` (2.015 s). A scheduled `pg_sleep` positive control was canceled at a test-only 1 s `statement_timeout` (1.015 s). The actual worker session recorded the intended 10 s statement and 2 s lock settings. |
| Job monitoring and cleanup | **Passed** | `cron.job_run_details` recorded successful, failed-authentication, rolled-back, lock-timeout and statement-timeout executions. Successful one-shot jobs disarmed themselves; failed jobs were explicitly unscheduled. The disposable container was removed. |

The worker call remained bounded to the existing `(10,4)` controller arguments, the SQL engine's five-second cooperative deadline and its existing transaction/work limits. The outer test deadline was 150 seconds; total acceptance time was 69.62 seconds. No production worker semantics were changed.

Machine-readable sanitized evidence is in [`recurring-scheduled-worker-local.json`](recurring-scheduled-worker-local.json). The earlier background-worker/no-password test remains historical evidence only; this run is the connection-based acceptance that matches the owner-reported hosted mode.

## Two-user production operating recommendation

After separate authorization and successful target preflight, begin with **one job every minute**. Each invocation should make one bounded transaction calling the existing `recurrence_private.run_reconciliation_batch(10,4)` under a `NOLOGIN`, `NOBYPASSRLS` runner role. Set an external 10-second statement timeout and 2-second lock timeout for that transaction. This keeps work bounded and gives closed-app reconciliation a short initial delay; reassess only from observed two-user backlog and job durations. Do not add retries inside a job command or widen its batch limits as a first response to a failure.

Use a separate `LOGIN`, non-superuser, `NOINHERIT`, `NOBYPASSRLS` scheduler role with only `SET` membership in the runner and narrowly scoped ability to schedule/unschedule its jobs. It must have no task-table or worker-function privilege of its own. Keep the SECURITY DEFINER worker owner separate. Never put passwords, service-role keys, JWTs or HTTP credentials in the cron command. pg_cron connection mode uses a PostgreSQL client connection and therefore requires a supported local authentication path; upstream pg_cron documents localhost authentication and `.pgpass` as the password-file option ([pg_cron documentation](https://github.com/citusdata/pg_cron/blob/main/README.md)). A password file must be readable only by the PostgreSQL process user (Unix mode `0600`); rotate the scheduler password and its approved credential source together. Do not use the project owner/superuser password for this role.

The isolated test proves the `.pgpass` mechanism for this container. It does **not** prove the managed Supabase host exposes an approved way to provision that file or uses a narrow localhost authentication rule. The owner's next read-only preflight must establish the actual authentication method and supported credential-provisioning route. A managed host that offers neither a documented narrow loopback trust path for this identity nor a supported private credential file remains an activation blocker. Do not weaken hosted authentication or place a password in `cron.job` to work around it.

## Installation, pause and recovery procedure

These are prepared steps, not actions performed in this assignment. Each production operation still requires its own authorization:

1. Confirm the target project, installed pg_cron version, `cron.database_name`, `cron.host`, `cron.use_background_workers`, loopback authentication, secure credential provisioning and that no conflicting job exists. Do not inspect existing job command text because it can contain secrets.
2. Create the dedicated scheduler login and the separate no-login runner only through the reviewed owner procedure. Grant the runner only private-schema `USAGE` and `EXECUTE` on `run_reconciliation_batch(integer,integer)`; grant the scheduler only the reviewed `SET` membership and own-job scheduling capabilities. Recheck effective privileges and API-role denial before scheduling.
3. Schedule one named job at `* * * * *` with a single bounded transaction: set local statement/lock timeouts, `SET LOCAL ROLE` to the runner, invoke the existing batch, then commit. Keep all credentials outside the command. Record the job ID, schedule, role and command privately; keep public evidence sanitized.
4. Monitor only the identified job's owner/name/schedule/active state and sanitized run status/timing. Use the Dashboard or bounded catalog queries. Do not publish command text or raw error strings if they might contain credentials. Watch delayed runs and backlog as well as failures.
5. To pause future starts, verify the job ID and use the supported `cron.alter_job(jobid, active := false)` operation; confirm `active=false`. Allow an already running bounded transaction to finish and verify no run remains active before changing the credential, role membership or job command. Do not infer cancellation from a successful pause request.
6. For recovery, retain the failing run's private diagnostics; confirm whether the transaction committed using task/series state and existing operation receipts. Correct only the identified authentication/configuration or transient lock cause. The worker's transaction and idempotent reconciliation permit a bounded retry, but do not blindly repeat a run with an uncertain result. Re-enable the same job only after a successful controlled check; verify the next scheduled run, its status and backlog progress. If recovery is unclear, leave the job paused and preserve recurrence data.

Supabase describes Cron as backed by pg_cron and exposes job/run monitoring through its Dashboard and catalog ([Supabase Cron documentation](https://supabase.com/docs/guides/cron)). The exact managed-host authentication, credential-file operations, job privileges and failure visibility must still be confirmed against the selected hosted project before installation.

## Remaining gates

- **Owner, read-only:** confirm the hosted configuration, pg_cron version, localhost HBA/authentication behavior, scheduler identity requirements and supported private credential provisioning. Do not send secrets or raw job definitions in review artifacts.
- **Owner, separately authorized:** verify the exact grants and roles on the intended target, then authorize scheduler role/job installation, the one-minute cadence and a bounded authenticated production-like run.
- **Owner/engineering, separately authorized:** establish effective hosted statement and lock limits, representative API/resource limits and job monitoring/recovery on the selected service plan.
- **Separate activation decision:** preserve recurrence-aware client behavior after any conversions, keep API-only synchronization, and follow the existing production runbook for grants, conversion enablement and rollback controls. This acceptance does not enable production recurrence.

Full Supabase/Auth/PostgREST integration, hosted Cron behavior, browser/device acceptance, and recurring client activation were **not** part of this database-native scheduled-worker check.
