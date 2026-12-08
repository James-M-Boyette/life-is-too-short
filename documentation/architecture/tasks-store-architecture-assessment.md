# TasksStore architecture assessment — Phase 7C.4

December 8, 2026. Source baseline: updated `main` at `34dc6ad`, after Phase 7C.3D merged in PR #134. The assessment proposed a narrow extraction; Phase 7C.4A merged in PR #136. Phase 7D.1 implemented the pure fixed-occurrence evaluator, and Phase 7D.2 is integrating its computed read-only view with accepted TasksStore snapshots; see the [Phase 7D.1 report](../verification/recurring-tasks-projection-evaluator.md) and [Phase 7D.2 report](../verification/recurring-tasks-reactive-projection-integration.md). This document remains the architecture rationale; its original assessment findings and recommendations are retained below.

The review follows the [development architecture walkthrough](../development/architecture-walkthrough.md), [readability standards](../development/readability-standards.md), existing [recurrence architecture](../features/recurring-tasks-architecture.md), [product specification](../features/recurring-tasks-spec.md), and [implementation plan](../features/recurring-tasks-implementation-plan.md), plus the merged [outcome](../verification/recurring-tasks-outcome-integration.md), [rescheduling](../verification/recurring-tasks-rescheduling-integration.md), [conversion](../verification/recurring-tasks-conversion-integration.md), [series-state](../verification/recurring-tasks-series-state-integration.md), [rule-revision](../verification/recurring-tasks-rule-revision-integration.md), and [Resume](../verification/recurring-tasks-resume-integration.md) reports.

## Executive summary

`TasksStore` is the application's task-state owner and its synchronization boundary. At 3,201 lines, it also contains roughly 1,700 lines of recurrence-specific request construction, lifecycle eligibility, receipt handling, retry recovery, and series coordination. These responsibilities are now well tested, but placing all their orchestration beside task CRUD, realtime lifecycle, and snapshot merging makes future changes harder to locate and increases the chance that one mutation path drifts from shared receipt/session rules.

**Recommendation: perform a small, targeted extraction before fixed projections and exact-slot materialization.** Put the shared recurrence operation coordination behind a feature-local collaborator, while keeping all persisted Task state, optimistic overlays, per-task queues, session generation, coherent snapshot publication, and task synchronization in `TasksStore`. Keep projection enumeration as a separate pure recurrence utility. Do not extract a second application store or broadly rewrite synchronization.

The existing [recurrence architecture](../features/recurring-tasks-architecture.md#L165) says to keep persistence in TasksStore, add no other global store, and leave presentation coordination with TasksPage. This assessment preserves that decision: the proposed collaborator is a private feature-local executor/coordination helper owned by TasksStore, not a new persistence-facing store or application state owner. TasksStore retains public operation intent, task writes, canonical task state, snapshot acceptance and the page-facing API. The collaborator can own the cross-cutting recurrence request/guard mechanics only if that proves a materially narrower boundary; otherwise choose Approach A and keep the code local. This recommendation is about responsibility, not a line-count goal. The extraction should stop if it requires duplicating task state, adding an expansive callback surface, changing the public store contract, or rewriting existing concurrency behavior. Existing TasksStore integration tests should continue to protect observable behavior across the move.

## Current implementation and evidence

The actual files on this baseline are [TasksStore](../../src/app/features/tasks/state/tasks.store.ts) (3,201 lines) and its [test suite](../../src/app/features/tasks/state/tasks.store.spec.ts) (6,741 lines). Approximate responsibility spans below use current source locations; responsibilities overlap at helper boundaries, so these are navigation aids rather than a prescribed split.

| Responsibility | Approximate source area | Evidence and coupling |
| --- | --- | --- |
| Application-facing task and recurrence state; queues, revisions, tombstones, request registries, guards, sync status | [store fields and helpers, lines 90–275](../../src/app/features/tasks/state/tasks.store.ts#L90) | Signals are the public application state. The same instance owns mutable task coordination and recurrence request state. |
| Authentication and session lifecycle | [constructor, lines 276–370](../../src/app/features/tasks/state/tasks.store.ts#L276) | Session changes advance a generation, clear account state/request state, and coordinate subscription teardown. Requests capture that generation. |
| Realtime, visibility, polling and invalidation | [sync lifecycle, lines 371–581](../../src/app/features/tasks/state/tasks.store.ts#L371) | Channel callbacks update the same task revisions, pending-task protections, sync signals, and refresh wake-up path used by mutations. |
| Snapshot acquisition, deadline, ownership, validation, merge and publication | [refresh entry and snapshot, lines 582–790](../../src/app/features/tasks/state/tasks.store.ts#L582) | The latest request owns publication; the 30-second deadline, task revisions, optimistic rows/tombstones and recurrence server snapshot are coordinated in one path. Publication has to preserve both the coherent server result and local task overlays. |
| Ordinary create, edit, project, ordering and schedule mutations | [task mutations, lines 791–1401](../../src/app/features/tasks/state/tasks.store.ts#L791) | `runMutation` serializes per-task writes; operations update the same task signal, revisions and reconciliation state used by refresh and Realtime. Recurrence-aware scheduling also preflights a coherent snapshot. |
| Recurrence preflight, request acknowledgement/recovery and receipt reconciliation | [shared helpers, lines 1402–1518 and 2936–3108](../../src/app/features/tasks/state/tasks.store.ts#L1402) | RPC acceptance, explicit retry, current session, coherent publication, affected task protection, retirement, and mutation errors are interdependent. |
| Public recurrence actions, series request construction and shared series executor | [lifecycle intents and executor, lines 1519–2158](../../src/app/features/tasks/state/tasks.store.ts#L1519) | Outcomes, rescheduling, conversion, Pause/End, rule revision and Resume must share request namespaces and a per-series guard. `mutating` depends on both task queues and series guards. |
| Conversion and its bounded snapshot reconciliation | [conversion, lines 2159–2407](../../src/app/features/tasks/state/tasks.store.ts#L2159) | Task-queue ownership, ordinary-task eligibility, an exact `updated_at` retry token, a task/series operation guard, and coherent recurrence publication are combined. |
| Occurrence rescheduling and Keep confirmation | [rescheduling, lines 2408–2664](../../src/app/features/tasks/state/tasks.store.ts#L2408) | Date, field, placement, Keep confirmation, explicit retry identity, no-op refresh, task queue and series guard interact. |
| Complete/Skip/Restore and ordinary completion routing | [outcomes and task eligibility, lines 2665–3150](../../src/app/features/tasks/state/tasks.store.ts#L2665) | A stale component task cannot determine recurrence membership or the outcome; server receipts can affect multiple tasks, and archive removal must survive stale reads. |

The store's recurring RPC boundaries themselves are already extracted as typed adapters and models under [the recurrence feature](../../src/app/features/tasks/recurrence/recurrence-outcome.model.ts), including separate conversion, rescheduling, series-state, rule-revision, and Resume contracts. Those modules own transport mapping and receipt validation; TasksStore owns the application coordination around them.

### What is tightly coupled, and why

- **Task queue and series guard:** an occurrence RPC is serialized against that task's ordinary edits, while all operations on a series share one guard. Conversion starts from an ordinary task and then becomes series-owned; outcome receipts can affect a successor row. Moving only one guard would permit races the current store prevents.
- **Retry identity and receipt retirement:** an uncertain request must retain the original UUID, operation, revision and canonical parameters. A valid receipt is acknowledged, but retirement depends on a later coherent snapshot that was actually published by the current session. This cannot be reduced to observing a desired task state.
- **Session and mutation indicators:** session generation scopes late responses and cleanup. `mutating` is calculated from both task queues and series guards; an extracted owner must report guard acquisition and release without allowing stale-session cleanup to change the current signal.
- **Snapshot merge and optimistic task state:** snapshot publication protects local edits, pending creation and deletion tombstones by comparing revisions captured at read start. Recurrence metadata remains the immutable server snapshot, while `tasks` may contain local overlays. Moving this merge without moving its protection state would split one consistency boundary.
- **Realtime and polling:** Realtime modifies task revisions and feeds the same invalidation/refresh path. The network subscription alone is extractable; its current state effects are not independent from snapshot and optimistic state.

## Architectural alternatives

| Approach | Benefits | Costs, dependencies and risks | Assessment |
| --- | --- | --- | --- |
| **A. Keep the current structure; consolidate a few private helpers** | Lowest migration risk; preserves direct access to task queues, session state, signals and snapshots; current tests already exercise public store behavior. | The store still accumulates operation-specific request construction and execution; future projections/materialization add more recurrence branches beside task and sync code. Private helpers can reduce duplication without making ownership clearer. | Safe fallback if a coherent collaborator boundary cannot be kept narrow. Not the preferred next step. |
| **B. Feature-local recurrence operation coordinator; TasksStore remains the only task-state owner** | Gives the lifecycle RPC family one home for namespaced request identity, per-task/per-series coordination, in-flight coalescing, receipt acknowledgement/recovery and operation-owned retirement. Keeps UI callers and task signals unchanged. Gives projection/materialization work a clear persistence-operation boundary. | Needs an explicit, small host port for session generation/current owner, coherent snapshot preflight, per-task queue execution, receipt task protection/publication, and mutation-indicator recalculation. A callback bag that exposes arbitrary store internals would only relocate the coupling. Session reset and late cleanup must be transferred and tested. | **Recommended, in two steps.** First extract the shared operation registry/executor with typed operation requests; then move each use case only where its behavior fits without widening the host port. Existing use cases remain delegated through TasksStore. |
| **C. Extract broader synchronization or mutation services** | A read-only `TaskSnapshotReader` could own legacy task pagination plus the already separate recurrence RPC read, and return a complete validated DTO. A subscription adapter could own channel setup/teardown. These can be independently tested if transport policy grows. | Snapshot publication is inseparable today from task revisions, pending IDs, optimistic rows, tombstones, session generation, timeout and latest-request identity. Moving the whole synchronizer or generic mutation engine would either duplicate those owners or create a broad back-and-forth interface. Realtime, visibility, polling, account changes and queues have different lifetimes. | Defer broad extraction. The existing [store TODO](../../src/app/features/tasks/state/tasks.store.ts#L77) proposes a repository/data-access split; current evidence supports at most a narrow snapshot-reader follow-up because recurrence response validation is already separate, while coherent publication still depends on store-owned task state. Consider it later only if projections materially expand the read protocol. Keep merge, signals and task queues in TasksStore. |

### Appropriate TypeScript and Angular boundaries

Private TypeScript helpers remain appropriate for stateless transformations and store-only decisions. They are not sufficient for recurring request maps and guards whose identity persists across awaited operations.

An Angular service is useful when the collaborator needs independent injectable dependencies or a distinct provider lifetime. Here the recurrence coordinator must have exactly the same session reset and account scope as the root TasksStore. Prefer a **feature-local class constructed and owned by TasksStore**, with explicit session reset, over a second `providedIn: 'root'` state owner. That avoids implicit lifecycle divergence and avoids recurrence operations injecting TasksStore back into itself.

Suggested file boundaries after an authorized extraction:

```text
src/app/features/tasks/
  state/
    tasks.store.ts                         # Task state, queues, snapshots, public facade
    recurring-task-operations.ts           # Request registry, guards, shared execution
    recurring-task-operation-host.ts       # Narrow port implemented by TasksStore
  recurrence/
    recurrence-*-model.ts                  # Existing typed operation contracts
    recurrence-*.queries.ts                # Existing typed RPC adapters
    recurrence-projection.model.ts         # Future persisted/projected row distinction
    recurrence-projection.util.ts          # Future pure bounded enumerator
    recurrence-materialization-*.ts         # Future exact-slot adapter/model after backend gate
```

Keep the existing adapter modules and public TasksStore entry points. The tree is illustrative; do not split files solely to match it if implementation shows a smaller cohesive boundary.

The coordinator should depend on a narrow port implemented by TasksStore, not on the store concrete type and not on dozens of callbacks. A starting contract could resemble:

```ts
interface RecurringTaskOperationHost {
    currentSession(): { readonly ownerId: string; readonly generation: number } | null;
    requirePublishedSnapshot(ownerId: string, generation: number): Promise<RecurrenceAwareWorkingSet>;
    runTaskMutation<T>(taskId: string, work: (isCurrent: () => boolean) => Promise<T>): Promise<T>;
    protectReceiptTasks(taskIds: readonly string[]): void;
    refreshMutationIndicator(generation: number): void;
    reconcileReceipt(receipt: RecurringReceiptContext): Promise<void>;
}
```

This is illustrative, not an instruction to freeze these exact method names. Before implementation, check that each method has one stable responsibility. If the coordinator needs raw signals, arbitrary setters, task arrays, store maps, or a separate copy of session state, narrow or abandon the extraction. Task and recurrence state remain read-only through the existing store signals; the coordinator owns only operational request metadata and in-flight coordination.

### Dependency direction

```mermaid
flowchart TD
    UI[TasksPage and task components] --> Store[TasksStore: sole Task state and public operations]
    Store --> Coordinator[Feature-local recurring operation coordinator]
    Coordinator --> Port[RecurringTaskOperationHost port]
    Store -. implements .-> Port
    Coordinator --> RPC[Typed recurrence RPC adapters]
    Store --> Reader[Coherent snapshot reader]
    Reader --> Supabase[Supabase client]
    RPC --> Supabase
    Store --> Tasks[Task and recurrence signals]
```

The dotted port is a dependency inversion, not a second store. A coordinator must never publish its own `Task[]`, projected task UUIDs, recurrence snapshot signal, or component-facing observable state.

## Upcoming projection and materialization requirements

### Fixed projections

Keep recurrence enumeration in a pure recurrence module, for example `recurrence-projection.model.ts` and `recurrence-projection.util.ts`. Inputs should be the current fixed series/rule metadata, explicit bounded date horizon, and canonical materialized slot keys. Output should be a `ProjectedOccurrence` value with a discriminant such as `kind: 'projection'`, series/rule identity, original nominal slot date, and presentation scheduling fields. It must not masquerade as `Task` and must never carry a fabricated persisted task UUID.

The pure evaluator can be tested without Angular, Supabase or TasksStore. It should apply rule/timezone/date boundaries from the recurrence date contract, deduplicate by immutable series/rule/original-slot identity (including archived/rescheduled slots supplied by the bounded working set), and return no rows outside the requested horizon. It must preserve Planned and Due as distinct fields.

Expose persisted tasks and projections as separate values from the store. A `computed()` view can combine them for Today/Upcoming without writing projection values into `tasks()`. Page grouping and presentation should accept a discriminated persisted/projected row union; existing task mutation APIs remain keyed by persisted task UUIDs only.

### Exact-slot materialization

Materialization belongs to the recurrence operation boundary once the server contract exists. The UI intent should carry the projected canonical slot identity; an owner-authorized idempotent RPC returns the server's canonical Task UUID and authoritative task/slot result. Do not create an optimistic Task with the projection slot key as its UUID. Reconcile the canonical row through the complete coherent snapshot and task revision protections; suppress the matching projection by canonical slot identity only after the authoritative response/snapshot establishes materialization.

The coordinator should reuse stable explicit retry identity, session scoping, task/series coordination, affected-task protection and receipt-first semantics. Add focused acceptance for duplicate materialization, overlapping refresh, a stale response racing a newly materialized root, account changes, canonical UUID handling, and original-slot deduplication when the persisted occurrence was rescheduled or archived.

### Recurring management and Today/Upcoming

The existing coherent read returns bounded management metadata, not lifetime series/rule history. Management UI selection outside that page still needs a targeted owner-scoped lookup/read contract. Keep editor state in its page/dialog, send an explicit intention through the smart page/store boundary, and keep the presentation component free of persistence. Today/Upcoming should combine persisted tasks and projections for display while retaining separate ordering and drag behavior; projected rows are not persisted reorder targets. Recurrence management pagination and transfer cost remain independent release considerations.

## Resume follow-ups recorded for later

These are non-blocking observations from Phase 7C.3D review. This assessment does not change their implementation.

1. The fixed Resume RPC returns `cutover_at`, but the shared response model calls the normalized value `activationAt` for both fixed and completion-based Resume ([adapter](../../src/app/features/tasks/recurrence/recurrence-series-resume.queries.ts#L74), [response model](../../src/app/features/tasks/recurrence/recurrence-series-resume.model.ts#L63)). Before UI consumption, evaluate a discriminated response with fixed `cutoverAt` and completion `activationAt`. Keep each exact database contract explicit; no UI currently consumes this property.
2. The successful headless restart fixture verifies an initial completed witness, then its mocked post-Resume working set includes only the new root ([test](../../src/app/features/tasks/state/tasks.store.spec.ts#L1196)). The coherent read includes completed task bodies because it filters only Missed and Skipped outcomes ([working-set migration](../../supabase/migrations/20261207010000_add_recurring_working_set_read.sql#L58)); correct the representative fixture in a later focused test change to include the eligible completed witness and its slot alongside the root. Also add a stale-read regression: start a pre-receipt refresh without the new root, publish the post-restart coherent snapshot, then finish the stale response and assert the canonical root remains while no projection/persisted identity is duplicated. Keep these as test follow-ups; they do not change the accepted Resume contract.

## Recommendation and staged migration

**Do one targeted extraction before projections.** Do not delay pure projection design/testing on the store move, but integrate projections into Today/Upcoming only after the boundaries below are proven. Do not undertake a broad store rewrite.

### Stage 0 — baseline and contracts

- Keep current public TasksStore methods and signals unchanged.
- Record operation ownership for task queue, series guard, request identity, receipt acknowledgement, reconciliation and session reset.
- Preserve all current tests; identify which assertions test behavior and which only encode private layout.

### Stage 1 — extract recurrence request coordination

- Add a feature-local coordinator and narrow host port. Move the request registry, namespaced key handling, duplicate-intention coalescing, per-series guard lifecycle, stable explicit retry lookup, receipt acknowledgement/recovery/retirement, and mutation-indicator boundary notification as one coherent ownership slice.
- Keep task mutation queues, task revisions/tombstones, task signals, owner/session generation, coherent snapshot reads/publication, optimistic mutations, and public action methods in TasksStore.
- Move operations incrementally, beginning with one simpler series RPC and one occurrence RPC, then conversion/rescheduling/outcomes as the same shared contract proves suitable. Do not let intermediate slices introduce competing retry registries.
- Keep RPC adapters stateless and typed. Keep eligibility based on the authoritative coherent server snapshot, not the caller's stale Task object.

### Stage 2 — verify lifecycle and integration invariants

- Keep the existing TasksStore public-API integration tests for retry identity, same-account reauthentication, logout/account switch, guard rejection, overlapping task/series work, stale/superseded reads, optimistic edits and tombstones.
- Add coordinator tests only for behavior that becomes independently owned: request namespace collisions, identical coalescing versus conflicting intentions, guard ownership/release, and session reset with late completion.
- Add at least one cross-operation integration test proving a coordinator-owned occurrence operation and a series action still coordinate through the same guard.
- Run focused recurrence adapter/store tests, full Angular suite, formatting and production build when an implementation assignment authorizes the extraction.

Current tests that protect the eventual move include [queue and snapshot cases](../../src/app/features/tasks/state/tasks.store.spec.ts#L4234) (latest request, optimistic overlay, pending creation, tombstone, timeout, Realtime-before-HTTP identity and paginated reads); [mutation and series coordination](../../src/app/features/tasks/state/tasks.store.spec.ts#L1681) (duplicate/conflicting intentions, overlapping work, guard rejection and session cleanup); [conversion](../../src/app/features/tasks/state/tasks.store.spec.ts#L2515), [rescheduling](../../src/app/features/tasks/state/tasks.store.spec.ts#L3026), [outcomes](../../src/app/features/tasks/state/tasks.store.spec.ts#L3531), and the corresponding typed adapter specs in `src/app/features/tasks/recurrence/`. Keep those integration checks at the TasksStore boundary. Add coordinator unit tests for registry/guard invariants, not copies of the store's task-state assertions. Projection and materialization require new pure date/slot tests and RPC/store integration cases described in Stage 3.

### Stage 3 — projections and exact-slot materialization

- **Phase 7D.1:** implemented the pure bounded projection evaluator and slot-identity/date tests without changing TasksStore's persisted task collection; see the [verification report](../verification/recurring-tasks-projection-evaluator.md).
- **Phase 7D.2:** integrate a computed projection view over the accepted coherent snapshot, preserving the separate persisted task collection and clearing unavailable/current projections during pending or failed reads; see the [verification report](../verification/recurring-tasks-reactive-projection-integration.md).
- Integrate a separate computed projection view into Today/Upcoming using a persisted/projected discriminated union.
- Add the approved exact-slot RPC adapter and route materialization through the coordinator. Verify canonical task UUIDs, stable retry receipts, slot deduplication, complete snapshot publication and stale-response behavior before exposing actions.
- Keep management targeted lookup and archived-history presentation as explicit bounded read/UI slices.

## Verification scope and conclusion

The original Phase 7C.4 assessment was documentation and source inspection only. Phase 7C.4A implemented Stage 1 and its verification is recorded in the linked report. Current measured sizes are 2,876 lines for TasksStore, 451 lines for the coordinator, 6,764 lines for the TasksStore spec, and 285 lines for the coordinator spec. Phase 7D.1 is a separately authorized pure evaluator slice; it does not change TasksStore state or integrate projections into the UI. Snapshot integration, exact-slot materialization, and UI remain future work.

The assessment and Phase 7C.4A did not authorize materialization, UI, hosted schema/grant work, activation, deployment, or job scheduling. Phase 7D.1 authorizes only the pure evaluator described in its verification report; later integration and persistence operations require their own implementation and review gates.
