# TasksStore recurrence coordination extraction — Phase 7C.4A

December 8, 2026. Implemented on `codex/tasks-store-recurrence-coordination`, based on updated `main` at `052c6fc` (Phase 7C.4 architecture assessment, PR #135). This report records a focused coordination extraction and the two accepted Resume follow-ups. It does not authorize recurrence activation, deployment, projections, materialization, UI, or database changes.

## Result

`TasksStore` remains the task state owner, task queue and revision owner, authentication/session boundary, coherent read/publication owner, and public API. Its recurrence request coordination is now delegated to the feature-local, plain TypeScript `RecurringTaskOperations` instance in [recurring-task-operations.ts](../../src/app/features/tasks/state/recurring-task-operations.ts). The coordinator is constructed and owned by TasksStore; it is not an Angular service, a persistence layer, or another state store.

The extracted responsibilities are namespaced request identity and status, duplicate-intention coalescing, explicit retry lookup, per-series guard leases, receipt acknowledgement/recovery/retirement, common series-operation execution, and mutation-indicator notifications at guard boundaries. The narrow [host port](../../src/app/features/tasks/state/recurring-task-operations.ts#L74) grants behavioral access only. It exposes no writable signals, task arrays, or mutable store maps. TasksStore continues to build operation-specific requests, validate eligibility and typed receipts, perform RPCs, protect affected task IDs, publish snapshots, and retain local optimistic task overlays.

Acknowledged requests retire only after an operation-owned coherent refresh returns an applied publication identity for the same owner and session generation, newer than the acknowledgement checkpoint. Independent refreshes cannot retire requests. Guard leases use identity tokens, so late cleanup cannot release another session's guard. Task mutation queues and snapshot merging were not moved.

The two Phase 7C.3D follow-ups recorded by the assessment are also corrected in the separate commit `a322b8d`: fixed Resume receipts expose `cutoverAt`, completion Resume retains `activationAt`, and the headless restart fixture plus overlapping stale-read regression preserve the completed witness and canonical restarted root.

## Scope and source size

| File | Result |
| --- | --- |
| [tasks.store.ts](../../src/app/features/tasks/state/tasks.store.ts) | 2,876 lines, down from the assessment's measured 3,201-line baseline (325 fewer lines). |
| [recurring-task-operations.ts](../../src/app/features/tasks/state/recurring-task-operations.ts) | 451 lines of request coordination, leases, and shared series execution. |
| [tasks.store.spec.ts](../../src/app/features/tasks/state/tasks.store.spec.ts) | 6,764 lines; existing integration coverage remains at the TasksStore public boundary. |
| [recurring-task-operations.spec.ts](../../src/app/features/tasks/state/recurring-task-operations.spec.ts) | 285 lines with focused tests for the newly owned coordinator behavior. |

The net store reduction is not a target for further extraction. Receipt validation and operation-specific eligibility remain local to their typed adapters and TasksStore paths. No broad snapshot, task-queue, synchronization, or public API rewrite was made.

## Verification

- Focused command: `ng test --watch=false --include=src/app/features/tasks/state/recurring-task-operations.spec.ts --include=src/app/features/tasks/state/tasks.store.spec.ts --include=src/app/features/tasks/recurrence/recurrence-series-resume.queries.spec.ts` — **243 passed** across three files (8 coordinator, 219 TasksStore, 16 Resume adapter tests).
- Full command: `ng test --watch=false` — **751 passed, 2 skipped** across 38 passed and 2 skipped files. The skipped tests are the existing opt-in local Supabase integration tests.
- Formatting: pinned Prettier check over `src/**/*.{ts,html,scss,css}` — passed.
- Production build: `ng build --configuration production` — passed. Existing component-style warnings remain: AppSidebar 4.31 kB and TaskRow 7.25 kB against the 4 kB warning budget; no budgets were changed.
- Documentation link targets — passed for the new report and synchronized status/roadmap documents. Final `git diff --check` — passed.

Commands used the repository-installed Angular and Prettier tooling with Node 24.22.3. The shell's `pnpm` shim could not select a Node version in this environment; direct invocation of the installed pinned tools completed the same formatting, test, and production-build checks. No database suite was relevant because this change does not alter SQL, RPC contracts, or authorization.

## Remaining gates and next slice

The coordination boundary is ready for independent review. The next implementation work can be bounded fixed-occurrence projection evaluation and exact-slot materialization, subject to their existing architecture and database contracts. Keep projected identities distinct from persisted task UUIDs, reuse the shared coordinator for materialization retries/series coordination, and leave persisted task state plus coherent snapshot publication with TasksStore.

Production recurrence remains disabled and RPC execution grants remain closed. Existing activation prerequisites remain: verify effective server-side timeout and response/resource budgets, gather authenticated performance measurements, and measure management-pagination transfer costs. Hosted schema/grant review, job installation, Broadcast, and UI work are outside this change. See the [backend acceptance report](recurring-tasks-backend-acceptance.md), [Phase 7A read contracts](recurring-tasks-read-contracts.md), [Phase 7B.1 coherent read](recurring-tasks-coherent-read.md), and [Phase 7B.2 snapshot integration](recurring-tasks-store-snapshot.md).

