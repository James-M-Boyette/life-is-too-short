# Task Priorities — Phase 2 customization verification

**Status:** Phase 2 implementation and owner acceptance are complete on `codex/task-priority-customization`; PR #159 is ready for final review. The additive migration has not been applied to hosted Supabase.

**Review correction:** Future-user catalog provisioning now avoids `ON CONFLICT` against the deferrable catalog constraint, and the customization RPC schema-qualifies its deferred constraints. `read_task_priority_settings` publishes the catalog, preference and revision from one database snapshot. The editor submits the revision it captured when opened; stale drafts receive reload guidance and cannot silently use a newer revision. Failed automatic-assignment saves restore the last confirmed checkbox state. The synthetic database harness checks future-account provisioning, successful name/order swaps, one-call coherent reads, and stale-revision rejection. Concurrent saves send exactly the seven editable fields and require one HTTP 200, one HTTP 409 with code `PT409`, one revision increment, and persisted catalog state matching the winner. The deliberate stale-request check also requires HTTP 409/`PT409`. The migration no longer uses application-raised `40001`; genuine PostgreSQL serialization failures remain unmodified. The owner has now completed the focused database acceptance for the revised migration.

HTTP transport diagnostics from `http()` are limited to process exit code (or `unavailable` if the wrapper timed out), elapsed seconds, an HTTP status when curl emitted one, and a `timeout` / `transport_error` classification. They omit arguments, credentials, headers, request bodies, and raw response or stderr contents. During the priority-settings concurrency test, a separate local PostgreSQL connection samples only PostgREST backend states, wait-event names, blocking PIDs and transaction ages. After both curl processes terminate, the harness waits briefly for backend transactions to settle and reads only the synthetic catalog/revision state for in-memory comparison. If a write times out before an HTTP response, two harmless GET requests use the same Docker/curl route to help distinguish transport trouble from an RPC/database stall. No state-changing request is retried. The owner-observed diagnostics showed one committed revision, matching persisted catalog, no observed blockers, two successful concurrent GETs, and a timeout on the competing save. Supabase documents that application-raised SQLSTATE `40001` can trigger an infinite retry loop in PostgREST 14; the unreleased migration now uses `PT409`/HTTP 409 for stale application revisions. The acceptance harness requires this exact status/code pair. The `--cli-schema-mode priority-customized` option runs only the pinned-CLI priority-customized export/restore mode.

## Scope and implementation

Phase 2 adds an owner-scoped Settings page for the existing priority definitions, with name/color/icon customization, live preview, an advisory WCAG AA contrast warning, default selection, drag and button-based reordering, and a durable automatic-assignment preference. The visual icon picker uses only the existing curated Tabler icon set and a no-icon choice. Catalog IDs remain stable. The `save_task_priority_settings` RPC updates the complete active catalog and preference atomically under an owner preference-row lock and optimistic revision check. It enforces hexadecimal color syntax but permits well-formed low-contrast combinations. Direct catalog writes remain unavailable to API clients. Ordinary task creation omits `priority_id` from the client payload; the database applies its current default only while the owner preference is enabled. Recurring inserts continue to take their template priority, including NULL. Existing task assignments, templates, and overrides are not rewritten by settings changes.

Persisted task priority badges now open a contextual ordered picker. Saving still uses the existing task priority mutation path, so a materialized occurrence remains occurrence-local. Projected occurrences and series-level priority editing remain unsupported.

The isolated preview uses the actual Settings and task-list components with a synthetic TasksStore override. It exposes no Supabase persistence and uses a loopback-only placeholder environment. Start it with `pnpm start:ui-preview`, then open [http://127.0.0.1:4201/__ui-preview/task-priorities](http://127.0.0.1:4201/__ui-preview/task-priorities). The preview has Settings and Task card views; edits are held in page-local synthetic signals.

## Verification matrix

| Check | Status | Evidence |
| --- | --- | --- |
| Focused priority query, Settings, and contrast utility tests | **Passed** | 23 tests across 3 suites; low-contrast save/read/receipt, advisory warning and icon-picker selection/preview are covered. |
| Full Angular unit suite | **Passed** | 921 passed; 3 existing opt-in local integration tests skipped. |
| Formatting | **Passed** | Repository-wide Prettier check using the installed Node 24.22.3 runtime and local package. |
| Production build | **Passed** | Production Angular build; the Settings component emitted no new component-style budget warning. Existing unrelated warnings remain below the 8 kB error threshold; budgets were not changed. |
| Synthetic UI preview build | **Passed** | `ng build --configuration ui-preview`. |
| Local recurrence build | **Blocked** | `ng build --configuration local-recurrence` requires the intentionally generated, ignored `src/environments/environment.local-acceptance.generated.ts`; that file is absent in this checkout. No personal or hosted configuration was created. |
| Production-mode regression checks | **Passed** | 5 deployment-mode checks. |
| Windows backup validation/orchestration | **Passed** | `pwsh -NoProfile -File scripts/test-backup-validation.ps1`: 70 checks, including updated migration hash coverage. |
| Auth/DB recovery harness syntax | **Passed** | Python AST parse and `--help`; focused mode checks low-contrast save, coherent read, malformed-hex rejection, and restored row persistence. |
| Owner-run four-mode synthetic database acceptance | **Passed at commit `5e187f8`** | Preserved owner-generated [full acceptance evidence](task-priorities-phase-2-local.json); all four schema modes passed against the migration revision at that commit. |
| Revised migration acceptance | **Passed — owner-run at commit `2af8358`** | Preserved [focused synthetic acceptance evidence](task-priorities-priority-customized-local.json). Pinned CLI export and transactional restore passed in `priority-customized`; low-contrast colors were saved, read, and restored. |
| Hosted database, migration, or deployment actions | **Not run** | Explicitly outside assignment scope. |
| Phase 2 UI owner acceptance | **Passed — owner-reported** | Owner accepted the settings editor and visual icon picker. The reusable synthetic preview remains available at the loopback URL above. |

The Windows backup suite also reports successful checks for the current synthetic migration inventory: 25 local migrations, 8 installed predecessor migrations, 14 pending recurrence migrations, 2 pending priority migrations, and the deferred Broadcast migration. This is synthetic parser/orchestration evidence, not a claim about hosted migration history.

The owner-generated full acceptance evidence is retained unchanged at [the full report](task-priorities-phase-2-local.json) and records all **four** schema modes passing at commit `5e187f8`. It remains evidence for that exact revision. The owner separately reran the focused `priority-customized` mode against commit `2af8358`; its [sanitized report](task-priorities-priority-customized-local.json) records successful transactional restoration and `low_contrast_colors_restored: passed`. The focused run does not replace the earlier four-mode report.

### PostgREST stale-revision correction

The owner-run diagnostic showed one committed settings revision, persisted catalog definitions matching that successful request, no observed database blockers, two successful concurrent GET requests, and a timeout on the conflicting save. Supabase's [PostgREST 14 retry-loop advisory](https://supabase.com/kb/troubleshooting/high-cpu-and-infinite-transaction-retries-when-using-custom-error-codes-in-rpc-functions-77326b) explains that application-raised `40001` is treated as transient and retried. Both explicit stale-revision raises in the unreleased customization migration now use `PT409`, which maps to HTTP 409 Conflict. Genuine PostgreSQL serialization errors are not rewritten. The Angular query reports `PT409` with reload guidance, while a genuine `40001` retains the generic database-error path. The harness now requires exactly one HTTP 200 and one HTTP 409 with code `PT409` for concurrent saves, and HTTP 409/`PT409` for the deliberate stale request.

The migration SHA-256 is recalculated as `2042a0f45cc340f68413a8da1e3bc93de2a3a1ca755e5678596553638b717bf8` and is recorded in `scripts/backup-migration-manifest.json`. The local Node/pnpm shim could not fetch pinned pnpm 9.15.9 because registry DNS is unavailable; Angular and Prettier ran with repository-installed packages and Node 24.22.3. A later verification retry in this session did not start Angular/esbuild because Windows denied reads through existing `node_modules` junctions; dependencies were left unchanged. The owner subsequently completed the focused database acceptance against the revised migration.

## Narrow production release sequence

This sequence documents the remaining owner-operated steps; none were performed by this assignment. Do not proceed outside the separately approved production process.

1. **Verify a `priority-installed` backup.** Confirm the latest owner-approved app-only and combined Auth/application artifacts are validated with the pinned backup workflow, matching private hashes and the `priority-installed` manifest. Stop if target, framing, inventory, or restoration evidence is uncertain.
2. **Confirm exactly one pending migration.** Against the verified target, inspect the migration list and confirm `20261220000000_customize_task_priorities.sql` is the sole pending approved migration, with no unknown local or remote IDs. Stage and verify only that manifest entry. Stop if anything else is pending or the migration hash differs.
3. **Apply the customization migration under its separate authorization.** After successful native exit status, verify the migration ledger has no pending item and now contains the expected 24 migration files (8 predecessors, 14 recurrence, and 2 priority). Check the priority settings tables, owner RLS, constraints, preference defaults, exact RPC grants, and confirm no recurrence-worker or conversion-control state changed.
4. **Deploy the reviewed frontend through the approved main workflow.** Verify production configuration and the deployed artifact SHA. Do not activate any new recurrence server setting as part of this priority release.
5. **Owner smoke test.** Both users confirm Settings loads their catalog; edit and save name/color/icon/order/default and automatic-assignment preference; refresh to confirm persistence; create an ordinary task with auto-assignment on and off; and set/clear an individual task priority. Confirm low contrast shows a warning but saves. Stop and preserve evidence on any ownership, persistence, or task-assignment mismatch.
6. **Create and verify a `priority-customized` backup.** Run the pinned app-only and combined Auth/application exports after smoke testing. Validate the exact 24-migration manifest and COPY coverage, hashes, and isolated transactional restore. Preserve the accepted four-mode and focused pre-release evidence as historical records; this new backup is evidence for the deployed schema/data state.

These are owner/operations actions and require the existing production authorizations. No hosted access, migration, or deployment is authorized by this report.

## Manual preview checks

1. Start the preview with `pnpm start:ui-preview` and open the loopback URL above.
2. In Settings, inspect order/default labels, drag a row, use the up/down buttons, edit a name and colors, choose an icon, and toggle automatic assignment. Confirm the local preview notice remains visible and changes are not presented as database-persisted.
3. Switch to Task card, open the assigned priority badge, choose a different priority, and clear it with No priority. Confirm the card updates while the rest of the task remains unchanged.
4. Repeat at a narrow viewport; check dialog reachability, readable labels, touch targets, keyboard traversal, Escape, and focus restoration.

## Files and release boundary

The new migration is `supabase/migrations/20261220000000_customize_task_priorities.sql`. It is added to the separate priority-customization migration manifest and backup mode. Historical migrations are unchanged. The recurrence-installed and Phase 1 priority-installed modes remain distinct from `priority-customized`.

The implementation has not been deployed or enabled in hosted Supabase. Owner acceptance of the revised migration is recorded above; final independent review, GitHub CI, and the ordered production actions above remain. No hosted access was used.
