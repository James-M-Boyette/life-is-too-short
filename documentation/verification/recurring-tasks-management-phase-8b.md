# Phase 8B — Recurring Occurrence and Series Management

**Branch:** `codex/recurring-tasks-management`
**Base:** updated `main` at `d6f79d8` (Phase 8A merged in PR #139)
**Status:** implementation and automated verification complete; independent and manual visual review pending.

## Implementation

The recurrence-aware task menu now receives a consistent, owner-matched working-set snapshot through `TaskListComponent`. It resolves each occurrence's series and current rule from the ordinary or bounded management metadata. A missing, mismatched, or non-consistent snapshot withholds recurrence actions. The task's repeat glyph remains decoration only.

Linked occurrences expose a **This occurrence** group with Edit task, Move to project and eligible Skip occurrence actions, and a **Repetition** group with state-specific actions. Active series can be edited, paused or ended; Paused series can be resumed or ended; Ended series remain terminal for series lifecycle actions, while an eligible pending occurrence can still be skipped. Missed and Skipped task bodies are action-disabled. Expired Replace occurrences cannot be completed or skipped unless Keep already applies. `TasksPage` rechecks the current coherent owner snapshot before lifecycle dispatch and again after confirmation. Skip confirmation distinguishes the occurrence from Complete and only says an active completion rule may create a successor if its current rule has another eligible slot. Successful recurring restoration shows dismissible information that other occurrences and the schedule are unchanged.

Existing Planned/Due scheduling remains in `TaskSchedulerComponent`. A server `RECURRENCE_KEEP_CONFIRMATION_REQUIRED` response opens explicit Keep confirmation; confirmation routes through `confirmRecurringOccurrenceKeep`, and retries call the existing original-request boundary. Unsupported recurring cross-date placement remains rejected by the existing store contract; no separate date and order writes are attempted.

`RepeatEditorComponent` supports fixed/completion prospective rule revision and Resume with the series mode locked to its current rule. Management edits preserve the immutable calendar anchor and original time zone when Planned/Due changes; fixed revision and Resume require a deliberate future first-occurrence/restart date distinct from that anchor, validated with the series time zone and inclusive end date. Existing frozen Replace expiry is explained as unchanged. Completion rule revision requires a valid visible pending, unadvanced designated head. Completion Resume either retains a snapshot-validated head or, only when the series is genuinely headless, requires a restart date; a successful server Resume creates that first pending occurrence transactionally. A missing/invalid designated head does not fall back to headless restart. No overlap warning is shown without actual counts. Uncertain operations preserve the editor draft and expose only explicit retry through the original store request identity.

Pause, End and Skip use focused confirmations. Pause/End leave occurrence rows and their frozen Replace expiry dates unchanged. Navigation, account switches, logout and actual auth-session identity changes invalidate open dialogs, confirmations, stale callbacks and focus restoration. A same-session `SIGNED_IN` event emitted during tab reactivation and routine `TOKEN_REFRESHED` do not invalidate the session. A same-account sign-in with a new JWT `session_id` does. Series management captures its owner/rule/state/mode/head draft baseline: a new save rejects if that context changed, while a background generation revision alone uses the latest authoritative revision. Explicit retries retain their original request identity and parameters.

Unresolved Complete, Skip, Restore, reschedule and conversion operations are discoverable in a page-level recovery panel even when the occurrence is absent from the current working set. The panel calls the existing `RecurringTaskOperations` retry boundaries; it does not infer commit status or create a competing request. A task linked by an uncertain conversion keeps its explicit retry editor but cannot be converted again.

The isolated `ui-preview` build remains on `127.0.0.1:4201`. It uses the actual task row/list, scheduler and editor components, synthetic IDs, loopback-only Supabase configuration and in-memory mocked actions. The preview component does not inject TasksStore or call Supabase. It can preview Active/Paused/Ended menus, Skip/Pause/End confirmations, editor entry, completion Resume with retained/headless choices, restoration information, scheduling and Keep confirmation. It remains excluded from normal and production builds.

## Source review and findings

### Release blockers

No new source-level blocker was found in the default-off client integration after the independent review corrections. Recurrence remains disabled by default and in production; no hosted schema, RPC grant or client activation was changed. This branch is not production-ready by itself.

### Remaining gates and limitations

1. **Activation gate — hosted schema and authorization.** The hosted recurrence schema, coherent read RPC, and lifecycle RPC execution grants have not been verified or authorized. Keep production recurrence disabled and all unapproved grants closed. Existing local evidence is in [backend acceptance](recurring-tasks-backend-acceptance.md) and the [lifecycle verification reports](recurring-tasks-resume-integration.md).
2. **Resource/security gate — read and lifecycle service limits.** Effective PostgreSQL statement timeout, response budgets, authenticated performance measurements and management-page transfer costs remain release prerequisites from the Phase 7B.1/7B.2 reports. UI gating does not replace server authorization.
3. **Bounded management lookup.** The UI can act on a series found in the coherent working set or current management page. There is no management-page navigation or archived-history browser; series outside the bounded page are safely unavailable through this task menu. A separately scoped management surface may be needed if operator/user evidence shows this is a common path.
4. **Browser acceptance.** Automated component tests cover event routing, keyboard Escape handling and state eligibility, but no browser was launched for this assignment. Desktop/mobile geometry, PrimeNG overlay containment, focus order/restoration, cancellation and touch behavior still need owner review at the isolated preview URL. Physical iPhone/Safari remains separate.
5. **Database verification.** No migration or SQL changed, so the historical PostgreSQL matrix was not rerun. The existing native local Supabase harness completed in `--working-set-read` mode on a unique disposable PostgreSQL 17.11 project. It included real local GoTrue/PostgREST acceptance for the selected recurrence stack, including lifecycle receipts/retries, owner isolation, closed grants, coherent reads, bounded management metadata and teardown of only the owned stack. The developer's existing local Supabase project was not reset, migrated or modified; no hosted environment was contacted.
6. **Placement limitation.** Recurring drag placement remains unsupported until the backend can apply date and order intentions atomically. The store's explicit rejection is retained; UI acceptance should include cross-date placement before that behavior is exposed.

No production SQL, hosted Supabase, RPC grants, workers, Broadcast, or priority feature was touched.

## Verification

Focused source tests passed: **382 tests across six suites** (`TasksPage` 92, `TasksStore` 236, `TaskRow` 29, Repeat Editor 12, isolated preview 3, AuthStore 10). The full Angular suite passed: **835 tests passed, 2 opt-in local integration tests skipped**. Added regressions cover stale rule/head drafts, generation-only revision acceptance, completion-head changes, archived Skip retry with no working-set task, same-account reauthentication invalidation, anchor/time-zone preservation, inclusive end-date eligibility, invalid-head Resume, Skip on Ended series, and expired Replace restrictions. Existing coverage continues to exercise coherent owner/snapshot gating, receipt retries, state-specific actions, restoration, confirmation, focus, preview behavior and ordinary task compatibility.

`pnpm format:check` passed. `pnpm build:prod` passed with existing TaskRow (7.36 kB) and AppSidebar (4.31 kB) component-style warnings above the 4 kB warning threshold; no budget was changed. `pnpm exec ng build --configuration ui-preview` passed. No browser was launched; owner visual acceptance of the corrected dialogs and focus behavior remains pending. The native acceptance command was `node scripts/test-recurring-conversion-supabase.mjs --working-set-read`; it reported all selected local recurrence checks passed and removed its uniquely named disposable stack.

## Recommended next slices

1. **Independent and owner visual review:** inspect the local preview's menus, confirmations, rule editor, both completion Resume paths, scheduling/Keep prompt, responsive layout and keyboard/focus behavior. Acceptance: no hosted calls, actions match the coherent snapshot, dialogs remain usable, and no existing task affordance regresses.
2. **Phase 8C projection/materialization presentation:** expose projected occurrences and explicit materialization using the existing projection evaluator and `ensure_recurring_occurrence` store APIs. Acceptance: projected identities remain non-task IDs, duplicate persisted slots are suppressed, date/order operations do not pretend projections are persisted tasks, and materialization/retry results appear only through coherent snapshots.
3. **Pre-activation service acceptance:** use the existing disposable native Supabase and PostgreSQL harnesses plus the exact approved manifest. Acceptance: authenticated ownership, anonymous/cross-owner denial, lifecycle receipts, bounded reads, effective timeouts, response budgets and measured management-page transfer costs pass before separately approved hosted activation.

## Status documents synchronized

- [Current status](../project-context/Current_status.md)
- [Product roadmap](../project-context/product_roadmap.md)
- [Recurring-task implementation plan](../features/recurring-tasks-implementation-plan.md)
