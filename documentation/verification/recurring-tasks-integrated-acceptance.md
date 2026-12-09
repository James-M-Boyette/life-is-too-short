# Recurring tasks — integrated local acceptance and release readiness

**Status, December 9, 2026:** acceptance work is on `codex/recurring-tasks-integrated-acceptance`, based on updated main `3237725` (Phase 8C merged in PR #141). The two owner-reported corrections below are implemented and locally verified. This report is deliberately a release-readiness record: the native database checks and synthetic Angular preview do not establish full browser-to-TasksStore-to-database acceptance. Hosted Supabase was not accessed, migrated, or activated.

## Corrections from owner review

1. The Edit repetition first-occurrence helper and guidance now live inside the calendar control wrapper. The wrapper occupies the control column on desktop and the full stacked column at the mobile breakpoint in [RepeatEditor styles](../../src/app/features/tasks/components/repeat-editor/repeat-editor.component.scss#L32). The editor test protects that grouping. The preview continues to show a source task with Planned December 8 and companion Due December 11, but a newly materialized Planned December 10 task clears both date fields before assigning the selected recurrence date ([preview materializer](../../src/app/dev-preview/recurring-tasks-preview.component.ts#L283)). The synthetic test asserts both sides. The native materialization harness now seeds the source task with a companion Due date and asserts that the real PostgREST-created task has `due_date = null` ([native acceptance harness](../../scripts/test-recurring-conversion-supabase.mjs#L356)). This applies to generated occurrences; conversion preserves the existing task's companion date as required by the database contract.
2. The out-of-group fallback task row now remains a valid scheduling location. Visibility checks use the actual rendered Today Focus versus Planning groups, and the fallback row receives its own stable scheduling context ([TasksPage visibility and location](../../src/app/features/tasks/pages/tasks.page.ts#L1603), [scheduler context](../../src/app/features/tasks/pages/tasks.page.ts#L1896)). A focused test opens scheduling for an overdue materialized occurrence from Today Focus, then verifies it returns to the ordinary Planning group.

## Test matrix

| Area | Status | Evidence and limit |
| --- | --- | --- |
| Repeat editor helper layout structure and local preview conversion | **Passed** | Focused editor, preview, and TasksPage suites: 122 tests passed. CSS is covered by source/DOM structure; no browser geometry check was performed. |
| Planned recurrence materialization clears companion Due date | **Passed** | Synthetic source task has `due_date = 2026-12-11`; preview creates the planned December 10 occurrence with `due_date = null`. Native disposable Supabase harness passes the same assertion through authenticated PostgREST. |
| Fallback Edit/Reschedule task remains actionable outside its visible date group | **Passed** | TasksPage test exercises the fallback row's scheduler while in Today Focus and its return to the rendered Planning group. Existing preview test covers Edit/Reschedule handoff. |
| Existing recurrence migration/API contracts | **Passed (prior native evidence plus focused rerun)** | Existing isolated `--materialization` harness completed its selected migration and native Auth/PostgREST acceptance checks, including lifecycle grants remaining closed outside temporary disposable grants, owner isolation, anonymous denial, idempotency, and exact slot materialization. Existing reports remain the detailed evidence for individual lifecycle operations. |
| Full Angular-to-Supabase Auth/TasksStore recurrence lifecycle matrix | **Not Run** | No opt-in recurrence-enabled TasksStore test suite currently exercises the full UI/store/RPC flow against this disposable stack. Direct native RPC acceptance and mocked TasksStore tests are separate evidence and are not represented as integrated acceptance. |
| Duplicate/concurrent materialization and concurrent lifecycle mutations through TasksStore | **Not Run in browser/store** | Database concurrency evidence remains in the lifecycle/materialization reports; no integrated Angular concurrency run was performed in this acceptance correction. |
| Management cursor preservation across component recreation and failed/superseded reads | **Passed at source/test level** | The cursor is exposed from the accepted store snapshot; page navigation resets on route change, mismatched page metadata is hidden, and an unapplied read surfaces a retryable error. Existing bounded-pagination TasksPage test passes. Browser recreation/error interaction was not exercised. |
| Actual timeout/resource/working-set and management-page transfer measurements | **Not Run** | Requires authenticated representative workloads and effective server timeout verification. Do not activate based on the client abort deadline alone. |
| Browser desktop/mobile, keyboard/focus containment, projection flicker, network recovery | **Not Run** | `ui-preview` remains mocked and isolated. No browser was launched. Use the owner manual checklist below; physical iPhone/Safari remains separate. |
| Hosted schema, grants, deployment, worker, Broadcast or activation | **Not Run / not authorized** | No hosted credential, URL, database object, job, or deployment was accessed or changed. |

## Verification run

- Focused Repeat Editor, TasksPage and UI preview coverage: **122 passed**; full Angular suite after the final template/CSS correction: **861 passed, 2 skipped** across 43 passing and 2 skipped files. The skips are existing opt-in local integration tests.
- Prettier source check: passed. `git diff --check`: passed.
- Production build: passed. Existing component-style warnings remain for TaskRow (7.36 kB) and AppSidebar (4.31 kB); RepeatEditor is below the 4 kB warning budget after this correction. No budget changed.
- `ui-preview` build: passed.
- Native local Supabase `--materialization` harness: passed on its isolated PostgreSQL 17.11 stack, including the companion Due-date assertion, owner isolation, anonymous denial, receipt replay, and owned-stack teardown.
- Node `v24.22.3` and repository-installed Angular/Prettier binaries were used directly because the global Node shim has no active version configured. No dependency or lockfile changed.

## Reproducible local checks

Use the repository's pinned dependencies and Node 24.22.3 when installed. These commands never read `.env` or the ignored personal development environment.

Run the focused isolated native migration/API acceptance (the script creates a unique project on its reserved 583xx ports and stops/removes only that project in its `finally` cleanup):

```powershell
& 'C:\Users\james\AppData\Local\Author Software\nvm\installs\v24.22.3\node.exe' scripts/test-recurring-conversion-supabase.mjs --materialization
```

Run the synthetic UI preview separately on loopback. It uses the real Angular components and styles with local in-memory/mock persistence. Do not sign in; no hosted endpoint is configured in its environment. The route is `/__ui-preview/recurring-tasks`.

```powershell
& 'C:\Users\james\AppData\Local\Author Software\nvm\installs\v24.22.3\node.exe' node_modules/@angular/cli/bin/ng.js serve --configuration ui-preview --host 127.0.0.1 --port 4201
```

Open `http://127.0.0.1:4201/__ui-preview/recurring-tasks`. Stop the Angular process with Ctrl+C. The native harness is ephemeral and self-cleans; it is not a persistent owner-test database. The existing ordinary-task `test-tasks-sync-local.mjs` harness is not a substitute: its full-chain mode includes the deferred Broadcast migration and is not used for this recurrence acceptance run.

## Manual browser acceptance remaining

Using only the isolated synthetic preview on `127.0.0.1`, review desktop and a representative narrow viewport:

- Open Repeat from the task menu; edit frequency, weekdays, start/end dates, date field and unfinished policy. Confirm helper text aligns under the controls on desktop and stacks above/with controls on mobile; verify no horizontal overflow and touch targets remain usable.
- Materialize the Planned December 10 projection from the source task with Due December 11. Confirm the persisted preview occurrence displays Planned December 10 and no inherited Due date; perform the same check against the disposable native acceptance output when needed.
- Exercise projected and persisted task menus, Edit/Reschedule handoffs, Pause/Resume/End dialogs, management Previous/Next and retry after a simulated error.
- Tab through menus/dialogs/date pickers, verify focus containment/restoration and Escape/cancel behavior, then inspect projection refresh transitions and recovery descriptions.

This is not physical iPhone/Safari acceptance and the mocked preview cannot establish network/database behavior.

## Current release gates

- Reconcile the exact production migration manifest against hosted state through an authorized read-only preflight. Include required predecessors and recurrence migrations; deliberately exclude `20261109060000_add_private_task_broadcast.sql`. Do not use general `supabase db push`.
- Obtain a backup and tested recovery plan before separately authorized DDL/grants. Preserve recurrence rows, immutable rules, receipts, original-slot identities, and history on rollback; rollback disables new writes/worker work and keeps a compatible read/management client.
- Independently review ownership/RLS, SECURITY INVOKER read semantics, lifecycle RPC grants, direct-write restrictions, role memberships, and authenticated/anonymous/cross-owner denial. Keep grants revoked until client and backend are accepted together.
- Verify effective PostgreSQL statement timeout and response/resource bounds under representative authenticated working sets and management metadata sizes. Measure request payloads, execution plans and latency. The 30-second client abort is not a server resource limit.
- Complete actual application/store/Auth/PostgREST recurrence workflows and concurrent session/materialization cases with an exact-manifest disposable stack before activation.
- Roll out the approved API-only synchronization configuration deliberately. Keep recurrence default-off/production-off until schema and grants are installed and verified. Address old cached clients and multiple tabs; never let raw Postgres Changes bypass coherent recurrence reads.
- Review worker/job installation and closed-app reconciliation under a separately approved local/hosted worker mechanism. Broadcast is deliberately deferred. Define monitoring, error thresholds, and a rollback sequence that preserves recurrence history before activation.
- Compare PostgreSQL and browser timezone evaluation against the recurrence golden cases. Server timezone/expiry decisions remain authoritative; browser behavior has not been fully acceptance-tested here.
- Obtain physical iPhone/Safari and accessibility acceptance separately.

## Future Quality-of-Life candidates (not part of this correction)

- Rename management dialog headings and buttons in user-facing language.
- Reconsider presenting Rule anchor as a primary input versus deriving it internally.
- Visually distinguish recurrence menu group headings from disabled actions.
- Replace internal recurrence terminology with clear user explanations.
- Preserve owner-approved candidates from earlier phases: persistent relative series ordering, occurrence ordering overrides, optional time-of-day groups, pinning/exact scheduled times, and scheduled Pause/resumption controls. Automatic resumption needs separate product, security, and database review.

## Status synchronization

This acceptance report and the updated project status/roadmap supersede older “Phase 8C awaiting review” statements. Phase 8C is treated as merged in PR #141. No recurrence activation, grant change, worker installation, Broadcast change, or hosted operation is implied. The Phase 8C report remains the source for feature implementation/test detail; the backend acceptance, lifecycle and migration reports remain authoritative for their respective database evidence.
