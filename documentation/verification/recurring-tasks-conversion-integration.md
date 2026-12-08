# Recurring task conversion — Phase 7C.3A

December 8, 2026. Branch `codex/recurring-tasks-conversion-integration`, based on updated main `41d65ba` after Phase 7C.2A merged in PR #130. Source-level frontend integration only. No migration, grant, hosted Supabase configuration, UI/editor, activation, job, or Broadcast change was made.

## Store contract

`TasksStore.convertTaskToRecurring(taskId, rule)` converts an existing task using the current owner-scoped coherent snapshot. The store requires recurrence read opt-in and API-only synchronization, then checks the authoritative row is an ordinary, active, incomplete task in one of the database-eligible statuses. PostgreSQL repeats ownership, completion, status and expected-token checks while locking the task; client checks are early feedback, not the authorization boundary.

The adapter in [recurrence-conversion.model.ts](../../src/app/features/tasks/recurrence/recurrence-conversion.model.ts) and [recurrence-conversion.queries.ts](../../src/app/features/tasks/recurrence/recurrence-conversion.queries.ts) sends the existing `convert_task_to_recurring` arguments: task UUID, stable request UUID, exact authoritative `updated_at` string and rule JSON. It never parses/re-serializes the timestamp token. Rule types cover fixed and after-completion recurrence, frequency, interval, optional selected weekdays, anchor/end dates, Planned/Due field, timezone and fixed-mode unfinished policy. Canonicalization validates the client contract, sorts and freezes weekday values, and stores the same immutable parameter copy used for an explicit retry. Server eligibility, timezone and calendar/expiry rules remain authoritative.

The conversion receipt has no `operation` or affected-task array. It identifies the same task UUID plus database-allocated series and rule UUIDs, applied revision 1, current task/series revisions, current task `updated_at`, and `refresh_required=true`. The validator checks those fields and treats malformed receipts as uncertain. The store does not manufacture recurrence metadata or optimistic rows: it protects the original task during the request, acknowledges the receipt, marks that task stale, and publishes conversion metadata only from a complete coherent snapshot. Content, project, ordering, Due/Planned companion value and the existing task identity therefore remain database-read results.

`retryRecurringTaskConversion(taskId)` explicitly replays the original UUID, timestamp token and frozen rule, even if a later snapshot shows the task is recurring or has changed. A visible conversion is not evidence that this request committed. Definitive database rejection clears the pending request; uncertain results retain it. New conversion intentions cannot substitute for an unresolved request, and conversion shares the existing per-task in-flight/mutation coordination with outcome and reschedule actions. Once a receipt reveals a series identity, the existing series guard covers the conversion's coherent publication window.

## Shared execution consolidation

The first implementation commit, `0aa316b` (`refactor shared recurrence mutation execution`), precedes conversion in this branch. It factors only recurrence-specific behavior genuinely shared by outcome, reschedule and conversion: coherent owner/session/API-only preflight inside the per-task queue; request registration after each operation's guard/eligibility checks; receipt acknowledgement; affected-task stale-response protection; post-receipt refresh; acknowledged/uncertain failure recovery. TasksStore remains the owner of application task state.

Eligibility, canonical request parameters, operation-specific retry entry points, RPC error classification, response validation and state reconciliation remain separate. Outcomes retain their multi-task receipt handling and series-revision semantics; rescheduling retains its unchanged-series-revision and Keep contract; conversion retains its original timestamp and newly allocated series/rule identities. No general command, repository or lifecycle framework was introduced.

## Changed files and store size

- [TasksStore](../../src/app/features/tasks/state/tasks.store.ts) and [TasksStore tests](../../src/app/features/tasks/state/tasks.store.spec.ts)
- New [conversion models](../../src/app/features/tasks/recurrence/recurrence-conversion.model.ts), [RPC adapter](../../src/app/features/tasks/recurrence/recurrence-conversion.queries.ts), and [adapter tests](../../src/app/features/tasks/recurrence/recurrence-conversion.queries.spec.ts)
- [Current status](../project-context/Current_status.md), [product roadmap](../project-context/product_roadmap.md), and [implementation plan](../features/recurring-tasks-implementation-plan.md)

TasksStore is **2,229 lines** at the updated-main baseline and **2,556 lines** with the shared recurrence execution and conversion integration. Conversion and helper extraction account for the increase; no broad store rewrite was performed.

## Verification

The focused adapter and store suites passed: **186 tests** (170 TasksStore tests and 16 conversion-adapter tests). New coverage includes fixed/completion-based payloads, exact microsecond token preservation, immutable rule retries, task identity and companion-field retention, conversion receipt and read identity matching, active/ineligible tasks, duplicate submissions, uncertain retry after another device converts or changes the task, lifecycle-operation coordination, pending unrelated edits, failed/superseded reads, session changes, and default-off/API-only configuration.

The shared execution refactor separately passed **171 focused outcome, reschedule, and adapter tests** before the conversion implementation was added.

## Phase 7C.3A.1 reconciliation correction

The coherent working-set SQL returns series and rule metadata selected for eligible tasks, archived slots in the projection bounds, applicable projection windows, and a separately paginated management slice. Its main `series` and `rule_versions` arrays are not lifetime catalogs. Conversion reconciliation now treats an absent converted task, materialized slot, series, or originating rule as permitted when that metadata is outside the current read's relevance boundaries. When a row is present, conflicting task provenance, slot identity, rule-to-series identity, or series ownership still rejects reconciliation. The conversion receipt remains authoritative evidence that the request committed; the client does not request lifetime metadata to validate it.

Acknowledged request retirement now occurs after that operation's own coherent read and any operation-specific validation. Generic `refreshTasks()` publication no longer retires requests. Retirement is limited to the matching owner-scoped request key, so an unrelated refresh cannot clear an unresolved conversion retry or another concurrently acknowledged operation. Conversion, outcome and rescheduling use this same reconciliation boundary. Session generation and owner checks run after the asynchronous read and before validation/retirement, including same-account reauthentication.

Regression coverage accepts a receipt when the archived task and all associated bounded metadata are absent; rejects contradictory identities that are present; verifies an unrelated refresh cannot retire the retry identity after a mismatch; and prevents an old reconciliation from publishing after same-account reauthentication. Existing uncertain receipt replay and outcome/rescheduling suites also pass.

Focused adapter and TasksStore verification now passes: **188 tests** (172 TasksStore and 16 conversion-adapter tests). Full Angular verification passed: **648 passed, 2 skipped** across 36 files. The skipped tests are the existing opt-in local synchronization tests. Prettier passed for the modified source files. The production build passed with the existing TaskRow (7.25 kB) and AppSidebar (4.31 kB) component-style warnings against the unchanged 4 kB warning budget. `git diff --check` passed. No new build-budget adjustment was made.

Commands used for this correction (Node 24.22.3 invoked directly because the local NVM shim has no active Node selection):

```powershell
$node = 'C:/Users/james/AppData/Local/Author Software/nvm/installs/v24.22.3/node.exe'
& $node node_modules/@angular/cli/bin/ng.js test --watch=false --include src/app/features/tasks/recurrence/recurrence-conversion.queries.spec.ts --include src/app/features/tasks/state/tasks.store.spec.ts
& $node node_modules/@angular/cli/bin/ng.js test --watch=false
& $node node_modules/prettier/bin/prettier.cjs --check src/app/features/tasks/state/tasks.store.ts src/app/features/tasks/state/tasks.store.spec.ts documentation/verification/recurring-tasks-conversion-integration.md
& $node node_modules/@angular/cli/bin/ng.js build --configuration production
git diff --check
```

The original Phase 7C.3A verification commands and results were:

```powershell
& $node node_modules/@angular/cli/bin/ng.js test --watch=false --include src/app/features/tasks/recurrence/recurrence-conversion.queries.spec.ts --include src/app/features/tasks/state/tasks.store.spec.ts
& $node node_modules/@angular/cli/bin/ng.js test --watch=false
& $node node_modules/prettier/bin/prettier.cjs --check 'src/**/*.{ts,html,scss,css}' documentation/verification/recurring-tasks-conversion-integration.md documentation/project-context/Current_status.md documentation/project-context/product_roadmap.md documentation/features/recurring-tasks-implementation-plan.md
& $node node_modules/@angular/cli/bin/ng.js build --configuration production
git diff --check
```

The database contract and local PostgreSQL/Supabase evidence are reused from the existing [Phase 3 conversion verification](recurring-tasks-conversion.md). This client-only phase did not rerun the migration matrix, connect to hosted Supabase, or enable the RPC.

## Remaining gates and limitations

- The existing conversion migration grants no API EXECUTE. Keep recurrence disabled by default and in production; any grant or rollout requires separate deployment/security review and hosted verification.
- No conversion editor, preview/confirmation flow or Repeat controls are included. The existing Add Task workflow is unchanged.
- Recurring cross-date drag placement remains a pre-release integration item; its eventual database operation and UI must preserve date and order intentions atomically.
- Projection enumeration, exact-slot materialization, series lifecycle routing, worker installation and Broadcast remain out of scope.
- Existing effective server timeout, response/resource budgets, authenticated performance measurements and management-pagination transfer-cost gates still apply.
- No browser, hosted, staging, or production acceptance was performed.
