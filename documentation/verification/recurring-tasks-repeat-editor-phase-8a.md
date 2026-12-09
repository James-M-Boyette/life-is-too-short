# Phase 8A — Repeat Editor and Conversion UI

**Review branch:** `codex/recurring-tasks-repeat-editor`  
**Base:** main `ecb1fc1`, after Phase 7E merged in PR #138  
**Materialization follow-up:** `b8f2788` (`fix(tasks): validate materialization receipts on publication`)  
**Status:** implementation and code verification complete; visual and independent review pending.

## Implementation

- `TaskRowComponent` adds a typed Repeat intention to its existing More Actions menu for eligible ordinary, incomplete tasks when recurrence is enabled. Linked recurring tasks show an accessible Tabler repeat indicator; unsupported direct deletion is hidden for linked tasks. The task-list component forwards the intention.
- `RepeatEditorComponent` owns only the draft controls and validation. The compact editor uses a 30rem target width, aligned desktop label/control rows, and stacked narrow-screen rows. It provides scheduled/completion basis, an interval and singular/plural frequency select, circular multi-select weekdays, connected Never/On date, Planned/Due and Replace/Keep controls, PrimeNG date pickers, and a human-readable summary with the Tabler repeat icon. Frequency presets were removed provisionally. Required initial choices use neutral instructions, and enabling an end date leaves it unset until the user chooses one. The editor warns in human-readable dates when the selected task date will change and preserves the companion date and task content. No database write occurs until confirmation.
- `TasksPage` owns the selected task/session/route context, conversion feedback, explicit retry and focus restoration. It rechecks task eligibility from current store state and delegates conversion/retry to `TasksStore`. Existing conversion receipt identity remains owned by the shared recurrence coordinator. The Add Task component and flow are unchanged.
- The UI gate requires the existing recurrence flag and API-only mode. Production and default configuration remain recurrence-disabled. No lifecycle action, projection enumeration or materialization action is exposed by the UI.
- Separate commit `b8f2788` applies the Phase 7E.2 review correction: materialization requests are retired only after coherent publication validates canonical task/slot identity, while valid bounded omissions remain accepted.

The editor uses the approved references for compact controls, progressive disclosure, weekday circles, segmented endings and readable summary while using existing design tokens. Layout and styles are in `repeat-editor.component.scss`; the dialog is PrimeNG and standalone. Add Task, existing scheduling and ordinary task mutations remain in their existing components/store paths.

## Tests and verification

Focused tests cover explicit date-field choice, singular/plural frequency labels, weekly multi-select and validation, deliberate end-date selection, completion-based rule construction, human-readable date-change notice and explicit retry; TaskRow menu eligibility and indicator behavior; and TasksPage conversion success, Add Task preservation, error draft retention, retry, and focus restoration. The local preview test still opens Repeat through the actual task menu and validates its local conversion preview against PrimeNG's segmented control.

- Focused suites: 115 passed at initial Phase 8A review (Repeat Editor 5, TaskRow 26, TasksPage 84), including the default-disabled and cancel-with-focus-restoration regressions. The final Repeat Editor suite has 8 passing tests.
- Full Angular suite (`pnpm testNoWatch`): **813 passed, 2 skipped**, across 42 passed and 2 skipped test files. The skipped tests are the existing opt-in local Supabase integrations.
- `pnpm format:check`: passed.
- `pnpm build:prod`: passed. Existing `anyComponentStyle` warnings remain: TaskRow is 7.36 kB (4 kB warning / 8 kB error; prior documented baseline 7.25 kB) and AppSidebar is 4.31 kB. The refined Repeat Editor remains below the warning threshold. Budgets were not changed.
- `ng build --configuration ui-preview`: passed and includes `recurring-tasks-preview-component`.
- `git diff --check`: passed after the final documentation and source changes. Changed Markdown links resolve.

### Isolated local preview and environment

`environment.testing.ts` uses `http://127.0.0.1:54321`, the synthetic key `test-anon-key`, API-only mode and `recurrenceReadEnabled: false`. Port 54321 had no listener. The temporary visual harness used only a synthetic task/user and static dates; it did not call TasksStore conversion or persist data. It was served on `127.0.0.1:4302` with the testing build. Thus a Supabase client configured by this build can target only the local address; it has no hosted Supabase URL or credentials.

The initial requested screenshot/browser acceptance could not be completed. The in-app isolated browser timed out reaching `127.0.0.1:4302`; Chromium and Edge also failed to start with separate temporary profiles (process exit codes `-1073741790` and `13`). No screenshot was captured. That temporary route/component, server and profile were removed; the existing Chrome profile was not opened or used.

A reusable preview is now available at `pnpm start:ui-preview` on `http://127.0.0.1:4201/__ui-preview/recurring-tasks`. Its route is included only in the dedicated preview build, its environment uses synthetic values and a loopback-only Supabase URL, and its conversion updates only in-memory fixture state. This refinement did not launch a browser; manual desktop/mobile visual review is ready to perform against the isolated preview. Component tests verify Escape event routing but do not establish browser geometry or physical iPhone/Safari behavior.

## Final layout and interaction corrections

- Replaced fieldsets whose legends participated incorrectly in the grid with named `role="group"` containers and visible labels linked by `aria-labelledby`. Desktop rows use a fixed 6rem label column; at the narrow-screen breakpoint, controls stack below labels. Weekday buttons stay in a seven-column row when space allows and retain their minimum touch size. Helper text is “Select one or more weekdays.”
- Start and end PrimeNG date pickers update the editor draft through `ngModelChange`, so manually entered valid dates reach the submitted conversion rule. Their overlays attach to the picker itself and use PrimeNG focus handling within the dialog. Escape closes an open calendar first; a subsequent Escape cancels the editor. Pending work still blocks Escape dismissal.
- If an uncertain conversion's task becomes linked before receipt retry, `TasksPage` retains the editor while the original conversion identity is pending. The editor exposes explicit retry and cancel actions without a second conversion action; the store entry handler also rejects a new conversion while the request is pending or the task is linked.
- Focused verification: Repeat Editor (8), TasksPage (84), and isolated preview (1) passed: **93 tests across 3 files**. Full Angular verification passed: **813 passed, 2 skipped**.
- Production build passed without increasing budgets. Repeat Editor stayed below the 4 kB style warning threshold; the existing TaskRow (7.36 kB) and AppSidebar (4.31 kB) warnings remain. The dedicated `ui-preview` build also passed.
- Browser geometry and physical iPhone/Safari behavior were not rechecked automatically; the reusable isolated preview remains available on `127.0.0.1:4201` for owner visual review.

## Remaining acceptance and release gates

- Capture and review the requested screenshots for the More Actions menu, initial editor, fixed weekly selection, completion-based configuration, end-date controls, mobile editor and recurring card using an isolated browser fixture.
- Verify real-browser keyboard order, visible focus, modal focus containment, Escape/Cancel and focus restoration at desktop and representative mobile widths. Physical iPhone/Safari remains a separate acceptance check.
- Local database/hosted conversion execution, RPC grants, production activation, worker/job scheduling and recurrence Broadcast changes were not part of this UI assignment and remain gated by their existing verification/security reports.
- Revisit presentation details after practical use; the screenshots are provisional references rather than pixel specifications.

## Status documents synchronized

- [Current status](../project-context/Current_status.md)
- [Product roadmap](../project-context/product_roadmap.md)
- [Incremental implementation plan](../features/recurring-tasks-implementation-plan.md)
