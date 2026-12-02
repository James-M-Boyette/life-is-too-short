# Architecture walkthrough — Life Is Too Short

Reviewed December 2, 2026 against main `f0178c3`, after the focused reliability and readability passes.
This guide explains the existing implementation; it does not authorize deployment or set feature priorities.
Read it alongside the [readability standards](readability-standards.md) and [current status](../project-context/Current_status.md).

## 1. Smart/Presentational architecture

The application is a modular Angular monolith with feature boundaries inside one deployable frontend.
Its Smart/Presentational pattern separates application decisions from rendering and local interaction.
The boundary follows ownership, rather than a rule that every component must have a particular number of dependencies.

| Owner | Responsibility in this application |
| --- | --- |
| [AppShell](../../src/app/layout/app-shell/app-shell.component.ts) | Auth-aware shell, responsive navigation, one persistent sidebar, application dialogs, and their session/focus lifecycle. |
| [TasksPage](../../src/app/features/tasks/pages/tasks.page.ts) | Route-specific collections, project-page actions, scheduling orchestration, task-action feedback, bulk planning, and drag/drop intentions. |
| [TaskList](../../src/app/features/tasks/components/task-list/task-list.component.ts) | Render supplied groups and rows; translate CDK interactions into contextual ordering or scheduling outputs. |
| [TaskRow](../../src/app/features/tasks/components/task-row/task-row.component.ts) | Render one task; coordinate local editing, menus and focus; emit content, completion, project and scheduling intentions. |
| [TaskScheduler](../../src/app/features/tasks/components/task-scheduler/task-scheduler.component.ts) | Render Planned/Due choices and emit the selected field/date without performing persistence. |
| [TasksStore](../../src/app/features/tasks/state/tasks.store.ts) | Task persistence, optimistic state, queues, snapshots, synchronization and session-safe reconciliation. |
| [ProjectsStore](../../src/app/features/projects/state/projects.store.ts) | Project persistence, ownership/hierarchy validation, flat state and derived tree/lookups. |

Consider scheduling a task from Upcoming.
The row emits a scheduling request; the page records the task, account and visible location, then opens its scheduler popover.
The scheduler emits a date selection with an explicit Planned/Due field.
The page coordinates feedback and calls the corresponding store method.
The store applies the optimistic change, persists it and either confirms it or rolls back the affected fields.
Computed page collections then determine where the task belongs.
Pure [task utilities](../../src/app/features/tasks/utils) calculate calendar/grouping and ordering values without owning dialogs or network requests.

Putting Supabase calls inside each row would distribute rollback, account checks and queue ownership across many component instances.
It would also couple persistence to whether a row remains rendered after its date changes.
The current boundary lets a row disappear while the page and store finish the operation coherently.

Presentational components still own real interaction complexity.
TaskRow manages edit entry points and focus; ProjectEditor validates its form and preserves a draft across option refreshes.
A presentation dependency such as the calendar clock is appropriate when it supplies display context without transferring persistence ownership.
“Dumb” means limited application responsibility, not an absence of logic or injected services.

The [ProjectDialogService](../../src/app/features/projects/services/project-dialog.service.ts) carries synchronous intentions to its shell-scoped coordinator.
Its request includes the project, account, source URL and trigger; it is not another project store or mutation queue.
The [TaskCreateDialogService](../../src/app/features/tasks/services/task-create-dialog.service.ts) holds the current creation context and prevents replacing an already-open context.
AppShell owns the resulting dialogs and persistence calls, including mobile-drawer transitions.
This is a small coordination boundary shared by entry points, rather than a generic dialog framework.

## 2. Asynchronous state and data consistency

TasksStore's complexity largely comes from operations that can overlap while the visible account, route and rows change.
A successful HTTP response alone does not establish that it still owns any local state.
The mechanisms below protect different dimensions: identity, ordering, freshness, session ownership and UI feedback.

### Optimism and per-task serialization

For an ordinary update, the store reads the latest local task inside `runMutation()`, applies affected fields optimistically, and sends the write.
On failure it restores those fields rather than replacing the entire collection with an old snapshot.
For example, a failed description save must preserve an independently updated position.
Title and Markdown description are one content mutation so a user does not save half of one editing session.

`taskMutationQueues` serialize operations for the same task.
If a reorder succeeds before a queued project move fails, that move's rollback starts from the latest task, preserving the saved order.
Different tasks have independent queues; this is not a global transaction or an atomic bulk operation.
A rejected predecessor is settled for queue continuation, while its original caller still receives the rejection.
Queue identity checks prevent an earlier operation's cleanup from clearing protection belonging to its successor.

`pendingTaskIds` protects active local work from incoming snapshots and legacy Realtime changes.
It remains protected until the final queued operation settles.
Without this, the first save finishing could expose a second optimistic save to an older refresh.

### One identity throughout creation

`addTask()` generates a UUID and uses it for both the optimistic row and the INSERT payload.
The HTTP response and any Realtime INSERT therefore refer to the same task.
Previously, a server-generated second identity could arrive before HTTP confirmation and leave duplicate client entries.

`pendingCreations` serves a different purpose from the ordinary mutation queue.
An edit submitted immediately after creation waits for the INSERT to settle before updating that identity.
An INSERT echo for a pending creation does not prematurely replace its optimistic row; HTTP confirmation supplies server-returned fields and defaults.
The response's identity and ownership are checked, and collection normalization defensively deduplicates IDs.
Creation failure removes the matching optimistic row, preserves unrelated tasks, and releases creation/reconciliation bookkeeping.

The [creation regression tests](../../src/app/features/tasks/state/tasks.store.spec.ts) cover HTTP-first and event-first order, failed creation, overlapping refreshes and later update/delete operations.
Stable identity prevents duplication; it does not replace account guards, queueing or snapshot protection.

### Revisions bridge completed writes and older reads

A pending flag alone is insufficient.
Suppose a title save starts, a refresh reads an older title, the save succeeds, and only then the refresh completes.
The task is no longer pending when the stale snapshot arrives.

`taskRevisions` changes at mutation execution and settlement, including rollback.
Each refresh captures revisions at its start and compares them before applying fetched rows.
A changed revision keeps the current local task instead of the older fetched version.
Recording settlement protects a refresh that began while the mutation was already pending.
A refresh begun after settlement can accept authoritative server data normally.

Revision entries remain for deleted rows as deletion tombstones.
If a response still contains a task deleted during that read, a changed revision plus the absence of a current row keeps it absent.
Otherwise, refresh could resurrect a successfully deleted task.
Failed deletion restores only that task when the initiating session remains current.
These are local in-memory safeguards, not database tombstone records or a persistent offline operation log.

### Refresh ownership and complete retrieval

The latest-started snapshot request owns refresh application and feedback, subject to session and cancellation checks.
An older request cannot replace newer rows, clear a newer foreground spinner, or publish an obsolete error.
Supersession suppresses store writes; a rejected operation can still reject its public Promise, so callers must handle it.

Snapshot retrieval uses ascending immutable IDs with `gt(id, cursor)` and pages requested at 500 rows.
It continues until an empty page, because a server cap can return a short page without indicating completion.
Ownership and cursor order are validated, and all pages are collected before one collection merge.
A failure on page three preserves the previous complete visible collection instead of publishing pages one and two as a complete result.
Retrieval order is separate from task presentation and manual-order fields.

This is atomic application of a multi-request read, not a transactionally consistent PostgreSQL snapshot.
An insertion behind the cursor or deletion of an already-read row may require a subsequent reconciliation.
The [pagination report](../verification/task-snapshot-pagination.md) and store tests explicitly retain this limitation.

During merge, pending tasks and rows with changed revisions keep their local state, including locally added rows missing from the response.
Unprotected rows accept the fetched data; unchanged local rows absent from a complete response disappear.
A protected merge does not advance `lastSyncedAt` as though every row were fully reconciled.
The synchronization coordinator can catch up after writes settle instead of discarding local work.

### Deadlines and recovery

Foreground and background task snapshots have a 30-second deadline and pass one cancellation signal through their pages.
The deadline races the transport Promise, releasing foreground loading even if the transport ignores abort.
Aborted ownership checks prevent a late response from applying rows or errors.
This matters because indefinitely active foreground loading would otherwise block background recovery.

Foreground refresh takes precedence over a background snapshot.
Background work coalesces invalidations, waits around protected mutations, and uses bounded retries.
Visible/online safety refreshes run at the existing 120-second interval, with recovery triggers on visibility, online and page-resume events.
Hidden/offline gating and bounded retry scheduling limit unnecessary work; they do not promise immediate delivery or offline-first operation.
The snapshot deadline does not add write timeouts or bound every individual reconciliation read.

See [synchronization tests](../../src/app/features/tasks/state/tasks-broadcast-sync.spec.ts) for never-settling reads, late results, manual precedence, pending writes, retries and account transitions.

### Sessions, events and error ownership

Authentication changes increment the store's session generation, clear account-owned task state and bookkeeping, and tear down synchronization resources.
Queued work captures its originating generation; refresh and synchronization callbacks also check the current account directly.
Direct A-to-B switching clears A's collection while B loads rather than showing A's tasks temporarily.
Old remote writes may already have persisted; local invalidation is not remote transaction cancellation.
These client safeguards supplement database ownership checks and RLS, which remain the authorization boundary.

The retained PostgreSQL Changes path defers conflicting remote updates during local writes and records tasks needing reconciliation.
After the last queued write, a guarded read can retrieve the final row; revisions prevent an older reconciliation from replacing newer state.
The pending set, reconciliation set and revision map are therefore complementary, not interchangeable copies of one state flag.

Production currently selects **API-only** synchronization and has no raw task publication membership.
It uses authenticated, RLS-protected API reads and lifecycle/safety recovery without opening task-change subscriptions.
The optional private Broadcast path treats `tasks_changed_v1` notifications on `task-invalidation:<user-id>` as invalidation hints; task rows still come from the Data API.
A `SUBSCRIBED` socket status is not proof of delivered notifications or completed synchronization.

Broadcast remains deferred: staging #75 installed and passed catalog verification, but owner subscription later returned `CHANNEL_ERROR / Unauthorized` with an open WebSocket.
An earlier missing-partition issue was followed by partition creation; the later authorization failure has no confirmed root cause.
No task writes occurred in the final diagnostic. Local Broadcast evidence does not establish hosted acceptance or production readiness.
The [current status](../project-context/Current_status.md) and [API-only bridge report](../verification/api-only-task-sync-bridge.md) distinguish these environments.

Stores record relevant failures and reject operations; smart-component handlers catch them and present actionable feedback.
Page/dialog ownership checks suppress stale errors after navigation or account changes without hiding current failures.
Separate synchronization and mutation feedback avoids reporting background recovery as a failed user save.
Handling a rejection deliberately differs from leaving a fire-and-forget Promise unobserved.

ProjectsStore uses the same injected client boundary but a smaller consistency mechanism.
Its session generation, latest refresh identity and error owner protect accounts and overlapping request feedback.
A successful CRUD mutation advances `mutationRevision`; an older refresh discards its invalidated result and allows one catch-up read under the same request.
Repeated mutation activity does not create an unbounded retry loop; confirmed local state remains available for a later refresh.
Project deletion uses the existing RPC and mirrors immediate-child promotion locally.
AppShell separately refreshes tasks after successful same-account deletion even if navigation dismissed the initiating page dialog.
The [project tests](../../src/app/features/projects/state/projects.store.spec.ts) and [dialog integration tests](../../src/app/features/projects/services/project-dialog.integration.spec.ts) protect these distinct store and UI responsibilities.

## 3. UI state and lifecycle ownership

The scheduler belongs to TasksPage because a date change can remove its source row or move it between groups.
Page ownership preserves saving/error/retry context independently of that row's lifetime.
Its context includes account, task and visible location; editor/save versions distinguish old completions from a newly opened interaction.
Confirmed scheduler state is kept separate from an optimistic task so pending data does not become an accidental new editing baseline.

Planned dates express intention; due dates express obligations.
Moving an overdue task's plan forward must not erase its overdue warning.
Today combines focus work and planning groups; Upcoming derives displayed planning dates, while Overdue and Unscheduled answer different questions.
These collections are intentionally different, and similar TaskList markup retains different sorting, destinations and scheduling outputs.
TaskList translates group-relative drop positions; TasksPage coordinates persistence and pure ordering utilities calculate positions.
Compact desktop cards remain distinct from the mobile viewport, where task drag/drop is disabled.

Navigation and account changes invalidate interaction contexts so a late failure cannot reopen a dialog, restore obsolete focus or navigate away from an unrelated page.
AppShell owns shared project create/edit/delete dialogs and reuses existing store operations across sidebar and page entry points.
Its single sidebar is relocated through a CDK DomPortal into the mobile drawer, preserving tree state and component identity.
Successful persistence reconciliation can outlive an interaction; presenting that interaction's feedback cannot.
The [shell lifecycle tests](../../src/app/layout/app-shell/app-shell-dialog-session.spec.ts) exercise these boundaries.

Signals hold synchronous local state; computed values derive collections and lookups without manual copying.
Effects synchronize genuine external/lifecycle concerns, including auth transitions, overlay placement and focus after rendering.
Separate sidebar effects handle menu availability, active ancestors and parent expansion requests; shared dependencies alone do not make them redundant.
RxJS fits router/request streams and breakpoint integration; Promises express individual persistence operations and their rejection paths.
Neither converting all Promises to streams nor replacing every effect with another state holder inherently improves correctness.

Overlay visibility does not prove correct focus.
PrimeNG transitions, drawer modal context, body-appended overlays and render timing require browser checks of `document.activeElement`, keyboard use and geometry.
The intermittent mobile project-menu focus loss remains unresolved and was reproduced on the baseline; it is not a completed accessibility fix.
Component tests and Chromium fixtures do not establish physical iPhone/Safari or VoiceOver acceptance.

## 4. Architectural tradeoffs and future maintainability

One application with feature stores keeps ownership and changes understandable while the product is small.
Signals/computed state make synchronous dependencies explicit; typed outputs keep reusable UI independent of database calls.
Pure utilities isolate deterministic calendar, tree and ordering calculations for inexpensive tests.
The [settled decisions](../project-context/decisions_and_rational.md) favor incremental evolution over abstractions selected by file length.

TasksStore currently keeps persistence, optimistic mutations and synchronization together because they share identity, revisions, pending work and session ownership.
A repository could simplify query construction, but would not eliminate these consistency decisions.
Moving them across services prematurely would require additional coordination contracts and could separate cleanup from the state it protects.
Keeping the store intact has a cost: a large file and substantial concurrency knowledge are required for safe changes.

Extraction becomes worthwhile when a concrete responsibility gains a stable independent contract.
A second consumer needing the same complete paginated reads could justify a data-access helper that preserves cancellation and validation.
Repeated independent synchronization lifecycles could justify a coordinator after ownership rules are explicitly protected.
A repeated pure date transformation can become a utility; a row's private one-line display choice usually should remain local.
A new component is useful when it owns a coherent interaction or reusable presentation, rather than merely shortening a page.

Future recurrence, search or richer planning work will need explicit decisions about derived versus persisted state, identity, date semantics and reconciliation.
Multiple devices also require distinguishing eventual read recovery from guaranteed event delivery.
Those considerations are design inputs, not proposed implementations or a priority change.
Future changes should retain the regression scenarios above and add coverage for their own new failure modes.

Evidence here comes from current source, existing regression tests and linked verification records; this documentation change runs no new application or hosted tests.
