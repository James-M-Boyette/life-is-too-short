# Phase 8B — Recurring Occurrence and Series Management

**Branch:** `codex/recurring-tasks-management`
**Base:** updated `main` at `d6f79d8` (Phase 8A merged in PR #139)
**Status:** implementation and automated verification complete; independent and manual visual review pending.

## Implementation

The recurrence-aware task menu now receives a consistent, owner-matched working-set snapshot through `TaskListComponent`. It resolves each occurrence's series and current rule from the ordinary or bounded management metadata. A missing, mismatched, or non-consistent snapshot withholds recurrence actions. The task's repeat glyph remains decoration only.

Linked occurrences expose a **This occurrence** group with Edit task, Move to project and eligible Skip occurrence actions, and a **Repetition** group with state-specific actions. Active series can be edited, paused or ended; Paused series can be resumed or ended; Ended series have no lifecycle action. Missed and Skipped task bodies are action-disabled. `TasksPage` rechecks the current coherent owner snapshot before Skip/Pause/End dispatch and again after confirmation. Skip confirmation distinguishes the individual occurrence from Complete and explains completion-based advancement. Successful recurring restoration shows dismissible information that other occurrences and the schedule are unchanged.

Existing Planned/Due scheduling remains in `TaskSchedulerComponent`. A server `RECURRENCE_KEEP_CONFIRMATION_REQUIRED` response opens explicit Keep confirmation; confirmation routes through `confirmRecurringOccurrenceKeep`, and retries call the existing original-request boundary. Unsupported recurring cross-date placement remains rejected by the existing store contract; no separate date and order writes are attempted.

`RepeatEditorComponent` now also supports fixed/completion prospective rule revision and Resume with the series mode locked to its current rule. Fixed revision and Resume require a deliberate future first-occurrence date separate from the immutable calendar anchor, and existing frozen occurrence expiry is explained as unchanged. Completion revision explains that the head remains unchanged and the new rule applies on its next successful advancement. Completion Resume either retains a snapshot-validated head or, when headless, requires an explicit restart date and creates no client-side occurrence. No overlap warning is shown without actual counts. Uncertain operations preserve the editor draft and expose only explicit retry; the retry uses the existing store request identity.

Pause, End and Skip use focused confirmations. Ended series are terminal in the menu. Navigation and account changes close the management editor and discard its local display context; persistence and receipt ownership remain with the existing `TasksStore` coordinator.

The isolated `ui-preview` build remains on `127.0.0.1:4201`. It uses the actual task row/list, scheduler and editor components, synthetic IDs, loopback-only Supabase configuration and in-memory mocked actions. The preview component does not inject TasksStore or call Supabase. It can preview Active/Paused/Ended menus, Skip/Pause/End confirmations, editor entry, completion Resume with retained/headless choices, restoration information, scheduling and Keep confirmation. It remains excluded from normal and production builds.

## Source review and findings

### Release blockers

No new source-level blocker was found in the default-off client integration. Recurrence remains disabled by default and in production; no hosted schema, RPC grant or client activation was changed. This branch is not production-ready by itself.

### Remaining gates and limitations

1. **Activation gate — hosted schema and authorization.** The hosted recurrence schema, coherent read RPC, and lifecycle RPC execution grants have not been verified or authorized. Keep production recurrence disabled and all unapproved grants closed. Existing local evidence is in [backend acceptance](recurring-tasks-backend-acceptance.md) and the [lifecycle verification reports](recurring-tasks-resume-integration.md).
2. **Resource/security gate — read and lifecycle service limits.** Effective PostgreSQL statement timeout, response budgets, authenticated performance measurements and management-page transfer costs remain release prerequisites from the Phase 7B.1/7B.2 reports. UI gating does not replace server authorization.
3. **Bounded management lookup.** The UI can act on a series found in the coherent working set or current management page. There is no management-page navigation or archived-history browser; series outside the bounded page are safely unavailable through this task menu. A separately scoped management surface may be needed if operator/user evidence shows this is a common path.
4. **Browser acceptance.** Automated component tests cover event routing, keyboard Escape handling and state eligibility, but no browser was launched for this assignment. Desktop/mobile geometry, PrimeNG overlay containment, focus order/restoration, cancellation and touch behavior still need owner review at the isolated preview URL. Physical iPhone/Safari remains separate.
5. **Database verification.** No migration or SQL changed, so the historical migration matrix was not rerun. Existing disposable PostgreSQL and native local Supabase reports remain the database evidence. The established scripts were reviewed for a future isolated acceptance pass; no existing local database was reset, migrated or modified.
6. **Placement limitation.** Recurring drag placement remains unsupported until the backend can apply date and order intentions atomically. The store's explicit rejection is retained; UI acceptance should include cross-date placement before that behavior is exposed.

No production SQL, hosted Supabase, RPC grants, workers, Broadcast, or priority feature was touched.

## Verification

Focused source tests passed: **376 tests across six suites** (`TasksPage` 89, `TasksStore` 233, `TaskRow` 28, `TaskList` 14, Repeat Editor 9, isolated preview 3). The full Angular suite passed: **824 tests passed, 2 opt-in local integration tests skipped**. The initial full run exposed seven project-dialog integration fixtures without the newly bound recurrence snapshot signal; the shared fixture was updated, its seven tests passed independently, and the full suite then passed. The focused and full tests cover state-specific menu actions, coherent owner/snapshot gating, operation routing, rule basis locking, anchor/first-date separation, headless Resume, Skip explanation, Keep confirmation, restoration feedback, archived-body disabling, session-aware editor close and synthetic preview lifecycle behavior.

`pnpm format:check` passed. `pnpm build:prod` passed with no changed TaskPage style budget warning; the existing TaskRow (7.36 kB) and AppSidebar (4.31 kB) component styles remain above the 4 kB warning threshold, with no budget changes. `pnpm exec ng build --configuration ui-preview` passed. No browser was launched; owner visual review remains pending. Browser and disposable database acceptance were not rerun: database behavior is unchanged and covered by the cited reports, while the isolated preview is provided for owner inspection.

## Recommended next slices

1. **Independent and owner visual review:** inspect the local preview's menus, confirmations, rule editor, both completion Resume paths, scheduling/Keep prompt, responsive layout and keyboard/focus behavior. Acceptance: no hosted calls, actions match the coherent snapshot, dialogs remain usable, and no existing task affordance regresses.
2. **Phase 8C projection/materialization presentation:** expose projected occurrences and explicit materialization using the existing projection evaluator and `ensure_recurring_occurrence` store APIs. Acceptance: projected identities remain non-task IDs, duplicate persisted slots are suppressed, date/order operations do not pretend projections are persisted tasks, and materialization/retry results appear only through coherent snapshots.
3. **Pre-activation service acceptance:** use the existing disposable native Supabase and PostgreSQL harnesses plus the exact approved manifest. Acceptance: authenticated ownership, anonymous/cross-owner denial, lifecycle receipts, bounded reads, effective timeouts, response budgets and measured management-page transfer costs pass before separately approved hosted activation.

## Status documents synchronized

- [Current status](../project-context/Current_status.md)
- [Product roadmap](../project-context/product_roadmap.md)
- [Recurring-task implementation plan](../features/recurring-tasks-implementation-plan.md)
