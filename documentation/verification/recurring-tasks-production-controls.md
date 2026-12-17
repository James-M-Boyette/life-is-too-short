# Recurring Tasks — Production Opt-in and Conversion Stop

**Status, December 16, 2026:** Local implementation and focused verification are complete on `codex/recurring-tasks-production-controls`. Nothing in this work connected to hosted Supabase, changed hosted objects, deployed a client, enabled recurrence, or altered the retained local owner-test stack. The checked-in Pages mode remains `task-only`.

## Change summary

- Production recurrence reads now require the explicit `production,production-recurring` Angular configuration. Normal production remains API-only with recurrence disabled. The recurrence build is opt-in at build selection time and is not a production activation.
- `deployment/production-mode.json` is the durable Pages selection. Verify compiles both production variants. The deployment workflow resolves the committed mode against `main` and its mode history; it rejects a task-only downgrade after recurrence-aware mode has reached `main` or the current history. Pull-request runs only verify/build; they do not deploy.
- Migration `20261216000000_add_recurring_conversion_emergency_stop.sql` adds a private, empty-by-default conversion control and a `BEFORE INSERT` guard on `public.recurring_series`. No control row means new conversion fails closed. Only trusted database operators can change the control; API roles cannot read or write it. The conversion RPC's existing receipt-first path is unchanged, so a matching already-committed request can replay while new conversions are stopped. The guard does not disable existing read, management, occurrence, or recovery operations.
- The reviewed approved migration set is now 8 predecessor + 14 recurrence migrations (22 approved files); the deferred Broadcast migration remains excluded. The older owner-supplied history is evidence for the earlier 8 + 13 state and predates this additive migration. It must be refreshed read-only before production DDL. The current checked-in local source inventory is 23 IDs: 22 approved plus the one deferred Broadcast file.
- Conversion-stop errors are reported as an actionable user-facing disabled message. A definitive server rejection is not retained as an uncertain conversion retry.

## Verification

| Check | Result | Evidence |
|---|---|---|
| Isolated PostgreSQL emergency-stop acceptance | **Passed** | `python -u -B scripts/test-recurring-conversion-emergency-stop.py`. Disposable PostgreSQL 17.11 container, Docker network `none`, no published ports, synthetic rows only. Confirmed fail-closed default and rollback, API conversion, exact receipt replay with control removed, rejection of a new/stale-client request, preservation of existing occurrence operations and ordinary edit/delete, private control isolation, and explicit re-enable without duplicate history. Existing conversion/outcome/schema compatibility assertions in the reused harness also passed. |
| Angular full unit suite | **Passed** | Direct installed Node 24.22.3 binary invoking `node_modules/@angular/cli/bin/ng.js test --watch=false`: 881 passed, 3 skipped. |
| Backup PowerShell validation/orchestration | **Passed** | Windows PowerShell 5.1, `powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/test-backup-validation.ps1`: 62 checks. The historical owner table is preserved as historical evidence; current-manifest tests use a clearly synthetic row for the newly added migration. |
| Production mode resolver tests | **Passed** | `node --test scripts/resolve-production-mode.test.mjs`: 4 passed. |
| Formatting | **Passed** | Pinned Prettier binary checked all `src/**/*.{ts,html,scss,css}` files. |
| Production build | **Passed** | `ng build --configuration production --base-href /life-is-too-short/` (run before final documentation-only and PowerShell-fixture corrections). |
| Explicit recurrence production build | **Passed** | `ng build --configuration production,production-recurring --base-href /life-is-too-short/` (run before final documentation-only and PowerShell-fixture corrections). |
| Hosted behavior / deployment | **Not run by design** | No hosted access, production migration, grants, conversion-control changes, worker install, or client activation was authorized. |

The two production builds emitted the repository's existing component-style budget warnings; no budget was raised. The initial backup test attempt exposed stale assertions for the new 8 + 14 manifest. Those test fixtures were corrected to expect 14 pending migrations before recurrence installation and 22 installed afterward; the full Windows suite then passed. No production behavior was weakened.

## Operational control and rollback

Keep both production gates off until the separately reviewed activation sequence: Pages selection stays `task-only`, and `recurrence_private.conversion_controls` stays empty. After migration and before grants, verify all recurrence RPC wrappers remain closed to `authenticated`, `anon`, and `service_role`, the conversion control is empty, the guard trigger is enabled, and no worker job exists. After separately authorized grants, only the exact 13-function authenticated allowlist may execute; `anon` and `service_role` remain denied and private reconciliation remains inaccessible to API roles. Enabling the production client and enabling new conversions are distinct controlled steps.

Before any task is converted, an older compatible task-only client can be restored while the additive schema remains installed. Once recurrence rows exist, a task-only bundle is not a safe rollback: preserve recurrence-aware reads, management, safe occurrence operations, retry/recovery and history. Stop new conversions by deleting the singleton control row; receipt replay remains available. Stop faulty worker activity separately. Restore a previous recurrence-aware artifact if needed. Do not reverse migrations or delete recurrence data as a shortcut.

The workflow prevents accidental task-only artifact selection after activation, but operational controls for an intentional client rollback, worker pause, and verification that recovery paths remain available still require review before activation. Any change to those controls requires separate implementation and release review; this assignment did not authorize production changes.

See the [production deployment runbook](../operations/recurring-tasks-production-deployment.md), [hosted read-only preflight queries](hosted-deployment-preflight-queries.md), and [current status](../project-context/Current_status.md). The older [integrated acceptance report](recurring-tasks-integrated-acceptance.md) records historical acceptance before this migration and remains historical evidence, not the current manifest.
