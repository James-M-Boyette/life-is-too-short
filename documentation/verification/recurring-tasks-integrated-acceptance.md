# Recurring tasks — integrated local acceptance and release readiness

**Status, December 10, 2026:** PR #144 merged to updated `main` at `5adbe6a`; current local release-readiness results are recorded in the [Final Local Release Readiness report](recurring-tasks-final-release-readiness.md). The retained, uniquely named local Supabase stack still runs the approved recurrence manifest, and actual Angular `AuthStore`/`TasksStore` integration remains available. Database-native scheduled-worker acceptance now passes in a separate PostgreSQL 17.11/pg_cron 1.6.4 container on Docker network `none`, with no published ports; see the [worker evidence](recurring-scheduled-worker-local.json) and [harness](../../scripts/test-recurring-scheduled-worker.py). This does not establish full Supabase-stack or hosted Cron acceptance. Hosted Supabase was not accessed, migrated or activated. Production builds explicitly select the API-only, recurrence-off production environment. The retained app stack remains wildcard-bound and unchanged.

## Environment and isolation

[`scripts/recurring-tasks-local-acceptance.mjs`](../../scripts/recurring-tasks-local-acceptance.mjs) owns the disposable project `lits-recurrence-98752a75` at `http://127.0.0.1:58421`. It uses a unique work directory and reserved ports; it does not read `.env`, link a hosted project, adopt the developer's normal Supabase project, or stop that project. The generated Angular local configuration contains only the local API URL and synthetic anonymous key, `production: false`, API-only synchronization, and recurrence enabled. It uses the real application routes, components, AuthStore and TasksStore. Temporary RPC grants exist only in this disposable database. The exact migration manifest is checked against file names and SHA-256 before installation; `20261109060000_add_private_task_broadcast.sql` is explicitly excluded. Docker inspection in the final readiness assignment found the retained API, database and Inbucket ports wildcard-bound (empty Docker `HostIp`, equivalent to `0.0.0.0`); the local URL is loopback, but host-firewall isolation was not verified. Do not treat this existing stack as loopback-isolated.

The manifest contains, in order:

1. `20261008000000_baseline.sql`
2. `20261008015654_add_delete_project_function.sql`
3. `20261024000602_add_task_dates.sql`
4. `20261029010526_add_task_ordering.sql`
5. `20261109020000_enforce_project_hierarchy_integrity.sql`
6. `20261109040000_restrict_application_privileges.sql`
7. `20261109050000_remove_raw_task_publication.sql`
8. `20261202000000_add_task_completed_at.sql`
9. `20261203000000_add_recurring_task_schema.sql`
10. `20261203010000_add_recurring_task_conversion.sql`
11. `20261203020000_add_recurring_task_outcomes.sql`
12. `20261203030000_add_recurring_task_rescheduling.sql`
13. `20261203040000_add_recurring_task_reconciliation.sql`
14. `20261203050000_add_recurring_series_state.sql`
15. `20261203060000_add_fixed_recurring_rule_revision.sql`
16. `20261203070000_reconcile_closed_recurring_windows.sql`
17. `20261203080000_add_fixed_recurring_series_resume.sql`
18. `20261203090000_add_completion_recurring_rule_revision.sql`
19. `20261207000000_add_completion_recurring_series_resume.sql`
20. `20261207010000_add_recurring_working_set_read.sql`
21. `20261208000000_add_exact_recurring_occurrence_materialization.sql`

The harness verifies the installed migration ledger and loopback API before granting local client RPC execution. Local startup creates one synthetic owner login; credentials are generated and stored only in ignored `tmp/recurring-local-acceptance.json` and printed by `start` or `status`. The two integration-test accounts and their task data are deleted after each test run. The owner's acceptance account/data remain until explicit teardown.

### PowerShell commands

Run from the repository root. The first command starts or reports only the owned stack. It prints the synthetic login. Use it as the actual application on port 4202:

```powershell
& 'C:\Users\james\AppData\Local\Author Software\nvm\installs\v24.22.3\node.exe' scripts/recurring-tasks-local-acceptance.mjs start
& 'C:\Users\james\AppData\Local\Author Software\nvm\installs\v24.22.3\node.exe' node_modules/@angular/cli/bin/ng.js serve --configuration local-recurrence --host 127.0.0.1 --port 4202
```

Open [http://127.0.0.1:4202/login](http://127.0.0.1:4202/login), sign in with the credentials printed by the first command, and use the normal app. Synthetic persisted rows survive browser refresh and sign-out/sign-in while the stack remains running. The existing mocked preview remains separate on port 4201:

```powershell
& 'C:\Users\james\AppData\Local\Author Software\nvm\installs\v24.22.3\node.exe' node_modules/@angular/cli/bin/ng.js serve --configuration ui-preview --host 127.0.0.1 --port 4201
```

Run the real store/database integration test against the owned stack with:

```powershell
& 'C:\Users\james\AppData\Local\Author Software\nvm\installs\v24.22.3\node.exe' scripts/recurring-tasks-local-acceptance.mjs test
```

After closing the Angular process, teardown removes only this uniquely named stack, its disposable data, local credentials and generated environment:

```powershell
& 'C:\Users\james\AppData\Local\Author Software\nvm\installs\v24.22.3\node.exe' scripts/recurring-tasks-local-acceptance.mjs stop
```

Do not run `pnpm supabaseStop` for this environment: the manager validates and addresses the exact owned project. No production or standard-development Supabase configuration is changed.

## Actual Angular/Auth/TasksStore/PostgREST acceptance matrix

Evidence below is from `src/app/features/tasks/state/recurring-tasks.integration.local.spec.ts`, run with real `AuthStore`, `TasksStore`, authenticated local clients, and the installed selected schema. It is not a browser end-to-end test.

| Scenario | Status | Evidence / boundary |
| --- | --- | --- |
| Ordinary create, content and due-date edit, complete, restore, delete with recurrence enabled | **Passed** | Real TasksStore CRUD and task-table path. |
| Fixed conversion, completion conversion, coherent working-set refresh, fixed projections and exact-slot materialization | **Passed** | Authenticated RPCs and store projection. Duplicate store materialization and two independently authenticated API clients racing one slot both resolve to a single canonical task ID. |
| Planned and Due association, multi-weekday/every-other-week schedule, Replace and Keep | **Passed** | Due-only generated occurrences remain Due-only. A fixed Planned source with companion Due date retains that date on conversion; a newly generated Planned occurrence has no inherited Due date. |
| Complete, Skip, Restore, reschedule, explicit Keep confirmation, rule revisions, Pause and End | **Passed** | Existing store methods and database receipts; an explicit Keep confirmation updates the occurrence override. |
| Uncertain committed mutation and explicit retry | **Passed** | Test transport drops the Skip response only after the local server returns; explicit receipt-first retry recovers the original request. |
| Fixed Resume; completion Resume with retained head and legitimate headless restart | **Passed** | Real RPCs and coherent store snapshots. |
| Today/Upcoming projection computation and management without visible occurrences | **Passed (store level)** | Projection state is computed from the coherent read; paused/headless series remain in management metadata. Rendered browser navigation/presentation was **Not Run**. |
| Account isolation, sign-out/session replacement, synthetic-owner isolation | **Passed** | Second account sees no first-account task rows through RLS and receives an empty store snapshot; anonymous working-set RPC execution is denied. Reauthentication restores only the original account's data. |
| Projection budget and management pagination | **Passed** | The current view evaluates only today through day two: 51 daily series remain `ready` with one visible projection each. The separate 90-day evaluator safeguard still rejects a true result count above 500. Management reports a 50-row page plus cursor, then page two. See the [final readiness measurements](recurring-tasks-final-release-readiness.md). |
| API-only synchronization | **Passed** | Runtime test asserts API-only config and that no Realtime connection is active. |
| Browser desktop/mobile, keyboard/focus, dialogs, visible navigation, refresh flicker and recovery feedback | **Not Run** | No browser was launched. Use the manual checklist below; this report does not equate TestBed/store acceptance with browser acceptance. |

### Initial local baseline (December 9; superseded for current resource/worker results)

- The installed `read_recurring_task_working_set` catalog entry reports `statement_timeout=25s`. A temporary local authenticated RPC probe with a 100 ms per-function timeout cancelled `pg_sleep` with SQLSTATE `57014` in 130 ms; the temporary function was dropped and verified absent. This validates PostgreSQL per-function timeout enforcement, not a worst-case 25-second working-set execution.
- Authenticated complete working-set measurements from the local API were: 100 tasks, 87,504 response bytes, 4.43 ms; 1,000 tasks, 871,505 bytes, 22.35 ms; 5,000 tasks, 4,357,505 bytes, 136.50 ms. These are one Windows/loopback synthetic run, not production-network estimates or a query-plan analysis.
- A 4-series/8-rule/36-slot response with 29 archived skipped slots was 29,142 bytes and 2.87 ms. A 51-series, 50-row management page was 59,182 bytes; its one-row next page was 1,267 bytes; two-page total elapsed time was 28.90 ms. Timing varies across runs.
- One bounded no-JWT reconciliation batch ran as the migration-defined `recurrence_reconciler` owner with an in-transaction local `SET` membership. It found no due series and made no task changes. The temporary membership was revoked in the same transaction and verified absent. That application-integration run did not install a scheduler. Subsequent database-native scheduled execution passed in the isolated no-port test documented in the [Final Local Release Readiness report](recurring-tasks-final-release-readiness.md); full Supabase-stack and hosted Cron acceptance remain Not Run.
- The function advertises a 32 MiB response ceiling, 90-day horizon, 100-series management page maximum, and a complete working-set task limit of `NULL`; exceeding the response ceiling is an error rather than a partial response. This run did not measure the 32 MiB boundary, a saturated worst-case rule/history payload, or `EXPLAIN (ANALYZE, BUFFERS)` plans. Those remain workload acceptance gates.
- Projection evaluation enforces its existing local budget and returns an explicit unavailable/limit state for the 51-series test; it does not silently truncate projections.

## Verification run

- Opt-in local Auth/TasksStore/PostgREST suite: **1 passed** against the retained stack. Final output: 4 series, 8 rules, 36 slots, 29 archived skips; working-set and management measurements above. The runner deletes its two test accounts and their data after completion.
- Full no-watch Angular suite: **861 passed, 3 skipped** (43 passing files, 3 skipped files). The skips are opt-in local integration tests; the recurrence integration was run separately as above.
- Prettier check across `src/**/*.{ts,html,scss,css}` and changed implementation/spec/report documents: **passed**. `git diff --check`: **passed**.
- Production build: **passed**. Existing style warnings remain at AppSidebar 4.31 kB and TaskRow 7.36 kB against the 4 kB warning threshold; no budget changed.
- `ui-preview` build and `local-recurrence` actual-app build: **passed**.
- No dependency installation or lockfile change was needed; the checked-in dependency tree and pinned Node 24.22.3 executables were used. Hosted Supabase and a browser were not used.

## Corrections retained from owner review

1. The Edit repetition first-occurrence helper is placed under the date-picker control column on desktop and spans the stacked mobile control area ([Repeat Editor styles](../../src/app/features/tasks/components/repeat-editor/repeat-editor.component.scss#L32)). A newly materialized Planned occurrence does not inherit the source task's companion Due date; synthetic preview and real database acceptance assert this. Conversion of an existing task preserves its companion date per the accepted database contract.
2. The materialized fallback task row supports scheduling outside its original date group. Visibility follows the rendered Today Focus versus Planning groups and the fallback row has a stable scheduler context ([TasksPage](../../src/app/features/tasks/pages/tasks.page.ts#L1603), [scheduler context](../../src/app/features/tasks/pages/tasks.page.ts#L1896)). Focused TasksPage tests cover its scheduling workflow.

## Owner-feedback UI refinement

The follow-up on `codex/recurring-tasks-owner-feedback` keeps the same feature components, recurrence evaluator, bounded management metadata, lifecycle operations, local API-only gate, and retained disposable database. It makes fixed weekly recurrence easier to find from the default daily editor, uses the existing fixed-slot evaluator to keep the initial weekly occurrence synchronized with a stable start boundary, and moves series management to `/tasks/recurring`. The sidebar and collapsed navigation rail expose this route only when recurrence reads are enabled with API-only synchronization; a direct route with recurrence disabled shows an unavailable status and no management controls. The recurring view reuses the existing cursor-paginated Active/Paused series page, including headless series. Task pages no longer fetch or render this management page, and an ended occurrence menu with no available series action has no empty Repetition heading or separator.

The Repeat editor now labels its summary, presents it on a restrained neutral surface, centers the task title as a semantic heading, describes fixed weekly dropdown options, and provides the owner-approved weekday shortcut. Initial conversion preserves a stable boundary distinct from the calculated first selected weekday: changing selected days or a multi-week interval recalculates from that boundary, manually changing the start date establishes a new boundary and adds its weekday, and switching back from a non-weekly frequency restores the boundary. Existing rule editing and Resume retain their established anchors and first-occurrence behavior. Completion-based recurrence does not show weekday controls or advertise that option.

The reusable acceptance environment remains at `http://127.0.0.1:4202`, with its existing synthetic account and task rows preserved. The running Angular process (PID 240792) and disposable Supabase stack were left in place. Read-only HTTP requests to `/` and `/tasks/recurring` returned 200 after the changes. This UI refinement makes no database, grant, migration, hosted, production, worker, or activation changes.

### Initial owner-feedback verification (before review corrections)

- Focused repeat-editor and TasksPage tests: **120 passed** across two files. Focused AppShell, sidebar, and TaskRow coverage also passed earlier (62 tests); all five affected areas are included in the full suite below.
- Full no-watch Angular suite: **870 passed, 3 skipped** across 43 passing files and 3 skipped files. The skips are the existing opt-in local integration tests; this assignment did not run them or mutate the retained synthetic data.
- Prettier check for `src/**/*.{ts,html,scss,css}` and the updated verification/roadmap/status documents: **passed**. `git diff --check`: **passed**. The repository's existing `AGENTS.md` fails Prettier when checked at the base commit too; its added section follows the document's existing Markdown style, and unrelated formatting was not applied.
- Production, `ui-preview`, and `local-recurrence` Angular builds: **passed**. No configured budgets were changed. Production reports the existing 4.31 kB AppSidebar and 7.36 kB TaskRow style warnings, plus 4.66 kB for the updated Repeat Editor and 4.04 kB for the TasksPage; all remain below the configured 8 kB error ceiling. The new page selector adds a small warning-budget overage; there is no build error.
- The isolated application is still serving on port 4202 from the original process. No browser session was opened, and the successful local HTTP checks do not count as visual, keyboard, mobile, or physical-device acceptance.

### Owner-feedback review corrections (December 10)

- The concurrency regression that failed GitHub Actions on December 10 used Dec 8 and Dec 9 slots while the read contract validates a current, horizon-bounded projection. It now derives consecutive fixture dates from `getLocalDateString()` and `addLocalDays()`, with matching task and slot provenance. The regression passed with process timezone `UTC` (Dec 10 fixture date) and `America/New_York` (Dec 9 fixture date); production snapshot validation is unchanged. The adjacent recurrence store, TasksPage and Repeat Editor specs were also run in both timezones.
- TasksPage now uses structural `@if (view() !== 'recurring')` around ordinary task groups, so `app-task-list` is never instantiated on Recurring Tasks. Shared task and series recovery, task-load errors, refresh controls, scheduling feedback and confirmation dialogs remain outside that conditional. A missing management snapshot shows a loading, unavailable, or retryable error state; a failed later page keeps the last successful page identified as Page 1 and displays the page-load error and retry.
- The fixed-weekday shortcut resets the interval to one. The ordinary frequency dropdown still preserves a manually selected multi-week interval.
- Initial conversion now restores the stable user-selected start boundary when switching to Completion date mode. Weekday selections remain an editable draft, are omitted from completion-based conversion requests, and fixed weekly mode recalculates its first eligible occurrence from the retained boundary. Rule revision and Resume behavior are unchanged.
- Verification: focused store, TasksPage and Repeat Editor suites passed in both timezones (**361 tests each run**). Full no-watch Angular suite passed (**874 passed, 3 skipped; 43 passing files, 3 skipped files**). Formatting, production, `ui-preview`, and `local-recurrence` builds passed. Production retained the 7.36 kB TaskRow, 4.31 kB AppSidebar and 4.66 kB Repeat Editor style warnings; no budget changed. The removed TasksPage selector no longer produces a style warning in this build.
- The existing process is still listening on `127.0.0.1:4202` (PID 240792); read-only requests to `/` and `/tasks/recurring` returned HTTP 200, and the served TasksPage JavaScript bundle contains the new recurring-view fallback. The retained disposable database and synthetic data were not accessed or modified during this correction. No browser was opened.

## Browser/manual acceptance still needed

Use only the isolated application at `127.0.0.1:4202` and the synthetic login above. Keep the mocked preview on 4201 separate. Do not use the owner's existing Chrome profile.

- Create a task, use its menu to convert it to a recurring task, then visit Today and Upcoming and verify the fixed projection, planned/due association and occurrence action menus.
- Materialize a projected slot, edit it, reschedule it and complete/skip it; verify one row per slot after refresh.
- Exercise Pause, Resume, End, management pagination and recovery feedback, including a series with no visible occurrence.
- Test start/end date-picker typing and calendar selection, keyboard order, focus containment/restoration, Escape/cancel, network failure messages, responsive layout and horizontal overflow.
- Sign out/in and reload to verify the synthetic persisted state remains. Stop the Angular process before using the teardown command if finished.
- Physical iPhone/Safari, VoiceOver and touch acceptance remains separate.

## Remaining release gates and limitations

- No hosted endpoint, credentials, schema, grants, worker or deployment were accessed. Exact hosted migration-history preflight is still required through separately authorized read-only access; deliberately exclude the deferred Broadcast migration. The current read-only preparation is in the [Final Local Release Readiness report](recurring-tasks-final-release-readiness.md) and [hosted preflight queries](hosted-deployment-preflight-queries.md).
- The temporary local client grants are not production grants. Before release, independently review final hosted effective privileges, function ownership, RLS/owner denial, direct-write restrictions, and migration-role behavior. Obtain and test backup/recovery before DDL or grant changes.
- The 25-second function timeout and 32 MiB error ceiling remain the contracts. Current 30k/40k response, query-plan, and local Cron scheduling evidence is in the [Final Local Release Readiness report](recurring-tasks-final-release-readiness.md); hosted gateway/timeout, performance and scheduler installation remain unverified.
- A temporary `pg_cron` job was installed and removed only inside the disposable stack to verify a real due-series worker run. No permanent local or hosted job remains. Hosted scheduler identity/cadence still requires review.
- PostgreSQL/browser timezone parity, actual desktop/mobile browser behavior, physical device/accessibility review, old cached clients/multiple tabs, monitoring and rollback rehearsal remain outstanding.
- Recurrence stays disabled by default and in production; production activation, hosted grants, migrations and worker setup need separately authorized review.

## Future Quality-of-Life candidates (not implemented)

- Apply the three-level assistance standard (inline guidance, concise tooltips, and contextual help) proportionately to recurrence; contextual help may define terms and give practical examples without leaving the current workflow.
- Consider a Repeat entry point from the existing date scheduler.
- Evaluate Planned/Due controls in Add Task while preserving quick capture.
- Evaluate projected and persisted task-card visual consistency.
- Further refine recurring-task management layout and user-facing terminology.
- Simplify rule-anchor and future-occurrence date inputs.
- Consider optional handling of outstanding tasks when ending a repetition.
- Consider monthly ordinal weekdays, such as the first Tuesday or last Friday.
- Rename management dialog headings and buttons in user-facing language.
- Reconsider presenting Rule anchor as a primary input versus deriving it internally.
- Visually distinguish recurrence menu group headings from disabled actions.
- Replace internal recurrence terminology with clear user explanations.
- Persistent relative series ordering; occurrence-specific ordering overrides; optional time-of-day groups; pinning and exact scheduled times; Pause until a date; automatic server-side resumption; and early resumption or pause extension. Automatic resumption requires separate design/database review.

## Status synchronization

This report records the integrated-acceptance baseline, now superseded for release readiness by the [Final Local Release Readiness report](recurring-tasks-final-release-readiness.md). PRs #143, #144 and #145 are merged to main at `479c995`. Hosted preflight follow-up is on `codex/recurring-tasks-hosted-preflight`; its report records that hosted inspection stopped before connection pending a verified owner-approved read-only access method and Dashboard target confirmation. Hosted activation, host-firewall isolation for the retained local stack, browser/device review and monitoring/rollback rehearsal remain open. The [Phase 8C report](recurring-tasks-projections-phase-8c.md) and earlier backend/lifecycle reports remain authoritative for feature and migration verification history.
