# Recurring tasks — Phase 8C projections and materialization

**Status, December 9, 2026:** implemented on `codex/recurring-tasks-projections` from updated main `aa7a5c6`; awaiting independent review. Nothing was merged, deployed, or activated in a hosted environment.

## Scope and implementation

Today and Upcoming now show eligible fixed-rule projections from the existing bounded projection evaluator. Today separates Planned slots from unplanned Due obligations; Upcoming groups projections into the existing date columns. Projection counts are presentation counts only. Projected slots retain their natural series/rule/index identity and never become fabricated task UUIDs or persisted-task values.

Projected Complete, Skip, Edit, and Reschedule intentions pass through `TasksPage`. The page rechecks the current owner, coherent read, active fixed series, rule and unmaterialized slot; it then calls the existing exact-slot materialization operation. It waits for coherent snapshot publication, finds the canonical persisted task identity, and rechecks that the occurrence is still pending before dispatching the selected task action once. Stale snapshots, already-materialized slots, archived outcomes, route/session changes and failed or superseded reads stop the follow-up action. No successor or Missed task is synthesized client-side.

Pause and End on a projected series use their existing series RPCs without materializing an occurrence. The existing recovery panel now exposes unresolved materialization and series operations even when their rows are not in the current working set and delegates retries to existing store boundaries. Projections remain outside `Task[]` and CDK drag data; recurring cross-date placement remains unsupported until an atomic date-and-order operation exists.

`TaskRow` handles one-shot Edit/Reschedule intentions after materialization using its existing task editor and scheduler. Existing persisted task loading, mutation queues, session protection, optimistic overlays, coherent snapshot acceptance and lifecycle RPC contracts remain the source of persisted state. No new global store or persistence path was introduced.

The reusable `ui-preview` route now demonstrates synthetic Today/Upcoming projections, local materialization success/uncertainty and explicit retry, fixed completion without speculative successors, rule cutover, paused/ended series behavior, and Edit/Reschedule after materialization. Preview state is in-memory; the preview component does not call Supabase.

## Source map

- Projection row: `src/app/features/tasks/components/projected-occurrence-row/`
- Projection rendering and persisted-only list/drag contracts: `src/app/features/tasks/components/task-list/`
- Materialized action bridge: `src/app/features/tasks/components/task-row/`
- Today/Upcoming projection grouping and exact-slot/action orchestration: `src/app/features/tasks/pages/tasks.page.ts` and `.html`
- Recovery visibility, projection status, session reset: `src/app/features/tasks/state/tasks.store.ts`
- Operation and action request types: `src/app/features/tasks/models/recurring-task-action.model.ts`
- Same-session auth reactivation vs identity change: `src/app/shared/supabase/auth.store.ts`
- Reusable isolated preview: `src/app/dev-preview/recurring-tasks-preview.component.*`

## Authorization and release gates

No database changes or hosted access occurred. Client recurrence remains disabled by default and in production; exact-slot materialization and lifecycle RPC grants are unchanged and are not activated by this work. Authenticated database identity and existing owner-scoped coherent reads remain authoritative. `AuthStore` ignores same-session `SIGNED_IN` visibility notifications and routine token refresh for draft invalidation, while a changed JWT `session_id` (including same-account reauthentication) advances the session generation. Existing store and page guards reject stale callbacks across that boundary.

Before any production activation, resolve the existing backend gates: hosted schema and RPC grant review; effective server-side statement timeout; response/resource budgets; authenticated performance measurements; management-pagination transfer costs; and explicit security/release approval. This phase does not supply browser geometry, physical iPhone/Safari, hosted authorization, or server resource-limit evidence. The preview is for visual inspection only and is not a production integration test.

## Verification

Verification completed with repository-installed tools (Node `v24.22.3`, Angular CLI `21.1.4`, Vitest `4.0.18`, Prettier `3.8.1`):

- Focused Pages and project-dialog integration suites: **104 passed**. The 97-test TasksPage suite also passed independently.
- Full Angular suite: **851 passed, 2 skipped** across 44 files. The skipped tests are the two existing opt-in local database integration tests.
- `prettier --check "src/**/*.{ts,html,scss,css}"`: passed.
- `ng build --configuration production`: passed. Existing component-style warnings remain: TaskRow 7.36 kB and AppSidebar 4.31 kB, each above the 4 kB warning threshold; no budgets were raised.
- `ng build --configuration ui-preview`: passed.
- `git diff --check`: passed.

The pinned pnpm launcher attempts to fetch Corepack metadata in this network-restricted environment. Verification therefore used the already-installed repository-local Angular and Prettier binaries directly; dependencies and lockfiles were not changed. No hosted database or browser was used.

## Status documents synchronized

- [Current status](../project-context/Current_status.md)
- [Product roadmap](../project-context/product_roadmap.md)
- [Recurring-task implementation plan](../features/recurring-tasks-implementation-plan.md)
- [Phase 8B management report](recurring-tasks-management-phase-8b.md)
