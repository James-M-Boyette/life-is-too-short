# Recurring tasks — Phase 7B.2 TasksStore snapshot integration

December 7, 2026. Source implementation on `codex/recurring-tasks-store-snapshot`, based on updated `main` at `d9e0d34` after Phase 7B.1 merged. This branch is unmerged and pending independent review. No hosted database access, grants, deployment, lifecycle RPC activation, jobs, Broadcast changes, projections, or UI work occurred.

## Acceptance summary

`TasksStore` now has an opt-in read path through Phase 7B.1's `read_recurring_task_working_set` v1 RPC. A single complete server response is runtime-validated before task reconciliation or recurrence snapshot publication. RPC failures and invalid/oversized responses fail the refresh without falling back to the task-only reader or replacing the last accepted state.

The gate is `TaskSyncConfig.recurrenceReadEnabled` in [task-sync.config.ts](../../src/app/features/tasks/state/task-sync.config.ts#L7). Its environment-backed default requires both a non-production build and an explicit `recurrenceReadEnabled: true`; the checked-in development, test, and production environments set it to `false`. Production's existing task-only path remains unchanged. The ignored local `environment.development.ts` was not modified. No lifecycle mutations route through recurrence RPCs.

## State architecture and preserved guarantees

- `tasks` remains the established mutable TasksStore signal consumed by existing application code. It represents reconciled visible tasks and can contain newer optimistic local edits or creations. `recurrenceServerSnapshot` is a separate read-only signal containing the last complete, validated server response; it is not patched with optimistic overlays. See [snapshot signals](../../src/app/features/tasks/state/tasks.store.ts#L35).
- The recurrence snapshot becomes `null` on account changes/logout and after a successful task-only refresh. Session reset is adjacent to clearing task state in [the constructor effect](../../src/app/features/tasks/state/tasks.store.ts#L168).
- The existing per-task revision/tombstone merge reconciles RPC tasks with local changes. The RPC result is accepted as a whole before that merge; invalid, failed, timed-out, superseded, or old-session results do not publish recurrence state. The path is in [refreshSnapshot](../../src/app/features/tasks/state/tasks.store.ts#L488).
- The existing 30-second abortable whole-refresh deadline remains at [withSnapshotDeadline](../../src/app/features/tasks/state/tasks.store.ts#L473), along with latest-request ownership, session generation, pending mutation queues/creations, optimistic rollback and stale-response behavior.

## Response validation

The [reader and response validator](../../src/app/features/tasks/recurrence/recurrence-read.queries.ts#L434) require contract version 1, `complete: true`, the expected owner, exact task/series/rule/slot counts, the exact inclusive requested horizon, and the supported response/resource contract. It rejects foreign-owner rows, Missed/Skipped bodies in the ordinary working set, duplicate identities, malformed recurrence dates/instants, missing task-to-series/rule/slot links, mismatched rule/mode relationships, invalid completion/archived states, broken management-page cursors, and missing current-rule metadata. The [RPC invocation](../../src/app/features/tasks/recurrence/recurrence-read.queries.ts#L678) sends one request with the refresh abort signal. Server authorization still derives from database `auth.uid()` ([migration](../../supabase/migrations/20261207010000_add_recurring_working_set_read.sql#L18)); the client owner comparison is response validation, not an authorization mechanism.

Completed occurrences remain in the working set. Archived Missed/Skipped task bodies remain available only through deliberate bounded history pagination; their original slot identities are returned only within the RPC's projection horizon. Paused/headless series remain discoverable through the separate management page. Fixed projections and projected-slot deduplication are not implemented here.

## Implemented read-operation inventory

| Read operation | Status in this branch |
| --- | --- |
| Complete task-only working-set pagination | Retained as the compatibility path when recurrence is disabled. |
| Coherent recurrence-aware snapshot | Calls the single Phase 7B.1 RPC when explicitly opted in; validates and reconciles it as one response. |
| Series/rule metadata | Mapped from the RPC's relevant metadata and bounded management page. |
| Materialized slot identities | Mapped and checked against task provenance; archived slots must be Missed/Skipped and horizon-bounded. |
| Archived Missed/Skipped bodies | Retained as a separate bounded keyset-page read; a short nonempty response continues from its cursor. |
| Recurring lifecycle writes/projections | Not added; remains unavailable pending later slices. |

## Findings and remaining gates

### P1 — blocks production recurrence activation

1. **No client execute grant or hosted compatibility is established.** Phase 7B.1 intentionally revoked API-role execution. Keep the environment gate off until the migration is installed/reviewed in the target environment, an explicit least-privilege grant is separately approved, and hosted schema/RLS compatibility is independently verified. Production remains on its existing task-only path.
2. **Server resource behavior needs effective verification.** The SQL contract advertises a 25-second statement timeout, a complete-response cap of 32 MiB, a 90-day horizon and no task-count cap. The local read harness measured synthetic complete responses of about 96 KB / 7 ms for 100 tasks, 984 KB / 25 ms for 1,000, and 5.17 MB / 130 ms for 5,000; a much larger fixture failed explicitly at the response cap. Those results do not prove the timeout is effective through the deployed PostgREST/RPC path or predict authenticated account latency. Verify server-side timeout behavior and representative authenticated performance before activation; do not cap or omit tasks to hide an over-budget response. [Phase 7B.1 measurements and limits](recurring-tasks-coherent-read.md#verification-evidence)
3. **Management metadata transfer cost remains unmeasured for the client path.** Each working-set response currently includes a separate first page of up to 50 series and current rules. The contract returns a keyset cursor for further reads, but this branch does not fetch additional management pages. Measure authenticated transfer/response cost for large paused/headless series histories and decide whether management discovery needs its own deliberate refresh flow before exposing management UI.

### P2 — later feature slices, not defects in this scope

- Fixed-occurrence projection enumeration, merge/deduplication into the task presentation, and exact-slot idempotent materialization are still absent.
- Complete/skip/restore/reschedule/revise/pause/end writes remain unavailable in the client. Do not expose recurring mutation controls through the ordinary task write path.
- Archived history retrieval remains separate from ordinary task grouping; no archive UI or lifecycle action is introduced.
- The management page's `hasMore`/cursor is validated and surfaced but not followed by a client management-pagination flow.

## Superseded Phase 7A code

The independent multi-request recurrence working-set orchestration and its per-table collection helpers were removed after the coherent replacement passed focused tests. They could not establish one cross-table PostgreSQL snapshot. Reusable recurrence models and response validation remain, as does `readArchivedRecurrenceHistoryPage` and its short-server-page cursor behavior. The normal production task-only pagination implementation was not removed or rewritten.

## Changed-file inventory

- Read contracts and state integration: `src/app/features/tasks/recurrence/recurrence-read.model.ts`, `recurrence-read.queries.ts`, `recurrence-read.queries.spec.ts`, `src/app/features/tasks/state/task-sync.config.ts`, `tasks.store.ts`, and `tasks.store.spec.ts`.
- Explicit default-off environment flag and provider compatibility: `src/environments/environment.ts`, `environment.prod.ts`, `environment.testing.ts`, `environment.test.spec.ts`, plus the existing `TASK_SYNC_CONFIG` test providers in `tasks-broadcast-sync.spec.ts`, `tasks-sync.local.spec.ts`, and `tasks-sync-e2e.local.spec.ts`.
- Status synchronization: `documentation/project-context/Current_status.md`, `product_roadmap.md`, `documentation/features/recurring-tasks-implementation-plan.md`, and the Phase 7A, Phase 7B.1, and backend-acceptance follow-up sections.

## Verification

Using the repository's installed Node `v24.22.3` runtime and local pinned packages (the default `pnpm` shim had no active Node version configured):

- Targeted recurrence reader and TasksStore suites: **129 passed** across 2 files.
- Full Angular suite: **561 passed, 2 existing opt-in local Supabase tests skipped** (31 passed / 2 skipped files), via `node node_modules/@angular/cli/bin/ng.js test --watch=false`.
- Formatting: `node node_modules/prettier/bin/prettier.cjs --check "src/**/*.{ts,html,scss,css}"` passed.
- Production build: `node node_modules/@angular/cli/bin/ng.js build --configuration production` passed. It emitted the existing AppSidebar 4.31 kB and TaskRow 7.25 kB component-style warnings against the 4 kB warning threshold; no budgets were changed.
- Pages-specific build and hosted/database checks were not requested for this source-only integration and were not run.

The two opt-in local Supabase integration tests remain opt-in and were not run. The integration relies on the previously documented Phase 7B.1 disposable PostgreSQL/native Supabase evidence; it does not re-run the migration or grant the RPC.

## Next implementation slices and acceptance criteria

1. **Bounded projection/read presentation:** enumerate fixed occurrences only inside the accepted horizon; deduplicate by `(series_id, rule_id, recurrence_index)` using persisted and horizon-bounded archived keys; keep projections distinct from task UUIDs; preserve Planned/Due semantics; test duplicate suppression, date boundaries and pending/complete coexistence.
2. **Exact-slot ensure and mutation routing:** add a reviewed owner-authorized idempotent ensure operation, then route linked-task lifecycle actions to their typed RPCs with request IDs/revisions; prove retries and concurrent actions do not duplicate slots or overwrite immutable provenance.
3. **Management/history integration:** define deliberate pagination/refresh behavior for all management pages and archived history; measure transfer costs and verify account isolation and no silent truncation.
4. **Activation review:** verify effective server-side timeout, full-response failure behavior, response/resource budgets, representative authenticated performance and management-page transfer costs; review migration grants/security and hosted compatibility. Only after those checks should a separate release change activate the recurrence read path.

## Status documents synchronized

The current-status page, product roadmap and implementation plan now describe Phase 7B.2 as implemented on an unmerged branch, not as completed on main. The historical Phase 7A, Phase 7B.1 and backend-acceptance reports point to this report while retaining their dated evidence and baselines.
