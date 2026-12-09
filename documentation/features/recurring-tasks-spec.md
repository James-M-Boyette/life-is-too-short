# Recurring tasks — Phase 1 product and UX specification

Design originated December 2, 2026. Updated December 8 to record the owner-approved provisional initial UI direction and the visual refinement. The specification does not authorize deployment. Read the [architecture](recurring-tasks-architecture.md) and [implementation plan](recurring-tasks-implementation-plan.md) together with it.

## Status and scope

The product requirements supplied by the owner are binding. The initial UI direction below is owner-approved and provisional; other details marked **recommended** resolve implementation ambiguities and require review. The later product decision supersedes the earlier idea of putting full recurrence controls in TaskCreate.

- Keep Add Task unchanged and fast. Repeat is absent from its initial form.
- Configure recurrence on an existing task through More Actions → **Repeat…**.
- Use the compact repeat editor and controls recorded in the owner-approved initial UI direction below.
- Support fixed and completion-based recurrence, stable series/occurrence identities, versioned rules, preserved outstanding obligations, skip and occurrence-only rescheduling.
- Use date-only scheduling initially. Timed appointments, multiple combined rules, occurrence-count endings, history dashboards and habit scoring are deferred.

## Initial UI direction — owner-approved provisional

Approved for the initial recurrence UI, subject to practical usage and later UI/UX refinement:

- Leave Add Task unchanged. Configure repetition after task creation through its existing three-dot **More Actions** menu.
- Use a compact Todoist-inspired Repeat editor.
- Let the user choose scheduled-date versus completion-date recurrence basis, frequency, and interval. Use selectable circular buttons for weekdays where applicable.
- Let the user choose Planned or Due and set the starting date.
- Show **Ends** as a dual segmented toggle: **Never** / **On date**. Reveal the end-date picker only when **On date** is selected.
- For fixed schedules, offer **Replace** / **Keep** for unfinished occurrences with explanatory helper text.
- Show a human-readable recurrence summary.
- Provide context-sensitive recurring-task actions in the existing **More Actions** menu.
- Use compact, aligned label/control rows where space permits, then stack rows on narrow screens. Keep touch controls and footer actions comfortably accessible.
- Present ending, date-field and unfinished-policy choices as connected segmented controls. Use the application's PrimeNG select and date-picker components for frequency and dates.
- Use a positive interval number and frequency dropdown with singular or plural unit labels. Do not show frequency presets in the initial editor.
- Call the completion-based choice **Completion date** and label the second date-field choice **Date field**.
- Do not select an end date when **On date** is enabled. Require a deliberate date choice and use neutral instructions for required initial choices.
- When both task dates exist, require a deliberate Planned/Due choice and do not imply one in the summary before selection. Display user-facing dates in a human-readable format.

This approval replaces conflicting proposed entry-point and editor-control layouts below. It does not approve UI implementation in Phase 7D.2 or change persistence, recurrence lifecycle, or activation gates.

## Core concepts

| Concept | Meaning |
| --- | --- |
| Series | Stable identity for the recurring intention, its defaults and generation lifecycle. |
| Rule version | Immutable schedule definition used to generate particular occurrences. A prospective edit creates another version in the same series. |
| Occurrence | One obligation with its own task ID, original nominal date, originating rule version and outcome. |
| Projection | A possible future slot, clearly distinguished from a persisted task. It has a stable slot key but is not yet a database row. |
| Original date | Historical schedule provenance; it does not change when that occurrence is moved. |
| Replace expiry | The frozen next-slot boundary under the occurrence's originating fixed rule. It is independent of later rule edits. |

Pending/upcoming and overdue remain actionable. Completed, Missed and Skipped are different outcomes. Overdue is derived; it is not a terminal outcome. Automatically missing a slot never checks its completion control or increments Completed counts.

## Repeat entry and progressive disclosure

### Ordinary task

The existing row menu gains Repeat… beside the existing task actions. Selecting it opens a task-page-owned dialog; it neither completes nor reschedules the task immediately. Keyboard activation and return focus follow the existing menu/dialog conventions.

First view:

```text
Repeat “Replace water filter”

Based on    [Scheduled date] [Completion date]

Every       [1] [week]
On          [M] [T] [W] [T] [F] [S] [S]
Ends        [Never] [On date]
Date field  [Planned] [Due]
Starts      [December 5, 2026]
Unfinished  [Replace] [Keep]

Every week on Mon, Wed, Fri
Planned · Starts December 5, 2026 · No end date
Replace unfinished occurrences

[Cancel]                           [Make recurring]
```

**Recommended initial defaults:** fixed schedule, interval 1, Replace, no end date, captured IANA series timezone. Weekly uses the first occurrence's weekday; monthly/yearly retain its anchor day. The summary states the schedule, selected date field when one has been chosen, start/end dates, and fixed-schedule unfinished policy. Make recurring confirms the conversion.

The editor presents:

1. Frequency and positive interval; selected weekdays for a weekly fixed rule.
2. **On a fixed schedule** / **After completion**.
3. Replace / Keep outstanding, only for fixed rules, with a short consequence preview.
4. Start date and optional inclusive last scheduled date.
5. Date association and timezone where a choice is necessary.

Keep settings locally until confirmation. Validate dates, weekday selection, bounds and a nonempty future schedule; preserve a failed draft and show an actionable error. Disable duplicate confirmation while pending. Cancel performs no conversion.

Place essential date clarification beside its relevant control. If both Planned and Due exist, require an explicit date-field choice before confirming rather than hiding an ambiguous decision in a default. Keep the schedule editor focused on the interval, frequency, supported weekday, date, and unfinished-policy controls.

The initial UI intentionally omits Daily/Weekly/Monthly/Yearly/Custom shortcuts. The interval and frequency controls express those schedules directly. This provisional simplification may be revisited after practical use.

Conversion is one database transaction and retains the existing task ID. **Recommended initial restriction:** convert only an incomplete ordinary task. Completed ordinary tasks must first be restored, preserving existing `completed_at` behavior and avoiding invented legacy completion times. Repeated clicks/retries must not create another series.

### Starting date and the existing task

Default the first nominal date from the explicitly chosen Planned/Due field, or ask for a date when that field is empty. Defaulting an unscheduled task to today is shown as a proposal, not silently persisted.

If the user changes the first date, preview the exact change to that occurrence's selected field and require confirmation. Preserve the other field. Once converted, its original nominal date is fixed; subsequent occurrence rescheduling changes only its current task date.

For a selected-weekday rule, the first date must be one of those weekdays. If the existing task's date does not match, ask the user to choose/confirm a matching first date and show the occurrence-only date change. Do not silently move the task or record an off-pattern bootstrap date.

Do not generate missed history from before conversion. An already-overdue ordinary task becomes the first occurrence with its identity/content preserved; the first automatic fixed successor is the next eligible slot after conversion. Its initial expiry uses that successor boundary, not a date years in the past.

## Planned and Due are separate

**Recommended initial date model, requiring decision D1:** choose whether the series repeats a Planned date or a Due date. A new occurrence populates only that chosen field. The converted task keeps any other existing field; future copies do not silently repeat that old obligation.

- “Repeat Planned” expresses intention; a due date added to an individual occurrence remains an obligation and retains overdue warnings.
- “Repeat Due” generates obligations; an occurrence may separately be planned earlier/later without changing its series.
- Show “Future occurrences have no automatic Due date” or “Future occurrences have no automatic Planned date” in the preview when relevant.
- Recurring offsets between two date fields are a possible later extension. They are not inferred from a task that happens to have both dates.

Today continues using planned-today plus unplanned due-today work, with the existing planning groups and overdue warnings. Repeat does not reinterpret a future plan as an extension of an overdue due date. Completed Today/Earlier continues grouping by the actual `completed_at` instant in the viewer's local timezone, not by the occurrence's scheduled date.

## Schedule semantics

### Fixed schedule

Dates advance from the rule's original anchor, not from when the user completes a task. Early completion leaves the next nominal date unchanged. Late completion is allowed while that occurrence is pending; completing an old Keep-outstanding task does not generate an extra slot.

For weekly intervals, use Monday-based weeks anchored to the start-date week. An interval of 2 with Monday/Wednesday means those weekdays in every second anchor week. Omit dates before the starting date. Daily/monthly/yearly intervals use their corresponding calendar units.

**Replace, default:** the pending occurrence stays actionable through the interval before its frozen next-slot boundary. At that boundary it becomes Missed, and the next fixed occurrence becomes actionable. A late server job records the missed effective boundary, not the job's execution day.

**Keep outstanding:** every unfinished occurrence stays independently actionable while new slots arrive. Completing Tuesday's task cannot resolve Monday's. The UI may show multiple overdue tasks with a small original-date label to distinguish them.

If the last allowed slot has no later slot because the end date was reached, **recommended** behavior is to leave its pending obligation actionable indefinitely rather than invent a terminal Missed boundary. End date stops generation; it is not a due date or automatic cancellation.

### Completion-based schedule

There is one designated advancing occurrence. Its successful completion uses the database-returned `completed_at`, interpreted in the rule's timezone, as the base for adding N days/weeks/months/years. It does not use the click time, client clock, former plan or an estimated optimistic timestamp.

Example: expected monthly on December 20, completed December 10 → next January 10. Completed December 27 → next January 27. No missed slots are invented simply because completion was late; the pending task remains overdue/actionable.

The next nominal task may be shown immediately as upcoming, allowing early completion and maintenance/consumable workflows. Later descendants are only **conditional previews** (“if completed on its expected date”), not definite calendar obligations.

**Recommended initial scope:** selected-weekday patterns apply to fixed weekly schedules. Completion-based rules support every N calendar days/weeks/months/years. Combining completion-based intervals with multiple selected weekdays needs additional semantics and can wait; this is an explicit proposed limitation, not an undocumented automatic mode switch.

### Calendar edge policy

**Recommendation for D2:** clamp monthly dates to the last valid day while retaining the anchor. January 31 → February 28 → March 31, not March 28. February 29 yearly → February 28 in non-leap years, returning to February 29 in leap years. For completion-based recurrence, retain the actual completion's day as the anchor for that successor calculation.

Display this policy in summaries for affected anchors. This deliberately differs from invalid-date omission in standard iCalendar recurrence; do not advertise unqualified RRULE compatibility. See the [architecture's references](recurring-tasks-architecture.md#external-reference-boundaries).

The end date is inclusive against the nominal date in the rule's timezone. An occurrence moved after that date remains an existing obligation. No successor is generated beyond the end date.

## Distinct actions on recurring tasks

| Action | Intended effect |
| --- | --- |
| Complete this occurrence | Complete only this ID; advance the completion-based head once, or preserve the fixed calendar sequence. |
| Skip this occurrence | Record intentional Skipped, never Completed. |
| Reschedule this occurrence | Use the existing Planned/Due scheduler; preserve series, origin and rule identity. |
| Edit recurring schedule… | New rule version; preview future generation and preserved old obligations. |
| Pause series… | Stop future slot generation without resolving existing tasks. |
| End series… | Stop generation permanently without deleting existing tasks/history. |

Keep ordinary title/Markdown/project editing occurrence-local. Initial series defaults are copied from the converted task; changing one task's content does not silently update future copies. Editing future default content may be added deliberately later.

Recurring row menus separate “This occurrence” actions from “Series” actions using accessible labels and a divider where PrimeNG supports it. The existing ordinary-task Delete remains unchanged. For linked pending occurrences, Skip supplies the history-preserving removal action; permanent deletion of series/history is outside initial UX. Older clients attempting physical deletion must receive a clear server rejection, not silently remove history.

Use a subtle, decorative Tabler repeat glyph beside metadata, with a textual/accessible schedule summary available through the menu. Preserve card dimensions and the intentional vertical placement of the task-card three-dot More Actions control. Do not make a tiny repeat glyph the only way to configure recurrence.

### Skip, reschedule and restore recommendations — D3

- Fixed skip records Skipped for that slot; the next fixed calendar date is unchanged.
- Completion-based skip advances from the **previous nominal expected date**, not from the click date. If that yields a past date, retain the resulting overdue successor; do not silently skip multiple obligations or mark them missed. Offer the normal reschedule action.
- Rescheduling an occurrence beyond its original expiry needs protection against automatic loss. Recommend an explicit occurrence-only Keep-outstanding override when moving it; retain the original expiry as historical data and explain “This occurrence stays outstanding; the series schedule does not change.”
- Restoring a completed recurrence must not delete or shift an existing successor. Recommend restoring only that occurrence, preserving an existing advancement link and making it independently actionable; re-completing it does not spawn another successor. An old expired fixed occurrence needs the same explicit Keep-outstanding override.
- Restoration clears `completed_at`; re-completion records a new database timestamp. These are corrections to the current outcome, not an implementation of a full event-history ledger.

Phase 2 approves restoration preserving the existing successor and preventing duplicate advancement. After a successful recurring restoration, show a **dismissible informational pop-up**: the occurrence was reopened while other occurrences and the repeating schedule remain unchanged. This is not a pre-restoration confirmation. Implement it with the later lifecycle UI, not the schema phase; configurable notification verbosity remains a later consideration. One-off restoration remains unchanged. The proposed occurrence-only rescheduling override and other unapproved lifecycle details still need their own review.

## Prospective edits and lifecycle

A fixed rule edit establishes a new future generation window. Unmaterialized projections under the old version beyond cutover disappear; persisted pending/upcoming/completed/missed/skipped rows remain unchanged. Show the number of preserved outstanding tasks and their original expiry dates in the edit preview.

Example: an old daily occurrence expires December 4; on December 3 the series changes to weekly with the next date December 10. The old occurrence retains December 4 as its expiry, even though its old successor is no longer generated. It is not silently extended to December 10 or resolved when Save is clicked. Explicit occurrence rescheduling/Keep override is a separate action.

Two persisted obligations from different versions can fall on the same day. Do not deduplicate them by date; show the old version's obligation distinctly and warn about overlap in the edit preview. The user can deliberately choose a later cutover or skip an occurrence.

For completion-based edits, the outstanding head remains under its original version; its next successor uses the current prospective rule version when it completes/skips. A stopped/paused series creates no successor on completion. **Recommended deferral:** switching an established series between fixed and completion-based modes requires a separate explicit head/cutover design; initial editing supports changes within the selected mode. Creating either mode is supported.

Pause/end freezes generation immediately but does not clear existing tasks or rewrite their frozen expiry. Existing Replace tasks can still expire under their prior contract; tell the user that stopping generation does not cancel outstanding work. Fixed Resume creates a new version/window starting from an explicit future date, with no invented missed slots during the paused interval. Completion-based Resume follows the owner-approved provisional contract below instead of that future-activation requirement.

### Completion-based Resume — owner-approved provisional contract

**Approved December 7, 2026 for the initial implementation:** activate the resumed completion-based rule immediately at the authoritative server cutoff. Keep this activation timestamp separate from the occurrence's nominal date.

- With a valid designated pending, unadvanced head, reactivate without creating or modifying an occurrence. Preserve its UUID, content, dates, originating rule, calendar anchor, ordering and outcome. The new rule applies to its next successful advancement.
- Without a valid advancing head following legitimate inactive advancement, require an explicit restart occurrence date and create exactly one new pending advancing occurrence with a new identity. Preserve all completed/skipped history, advancement markers and independently restored historical obligations. Inconsistent metadata is an error, not permission to manufacture a head.
- **Phase 6B4B date policy:** a newly created restart must use today or a future civil date in the new rule's timezone, validated against the authoritative post-lock server cutoff. Reject past dates; never substitute the browser clock or UTC calendar date. This does not restrict retaining an overdue pending head or change occurrence rescheduling.
- A restart occurrence may be nominally upcoming while the rule is already Active. Early completion remains supported and calculates the next occurrence from actual database completion in the new rule's timezone. Skip retains the nominal-date/anchor contract. No paused-gap missed chain is generated.
- Planned and Due remain distinct. Resume is not an implicit reschedule, history repair or reversal of terminal End.

This is deliberately **provisional product behavior**, to be reassessed after practical usage during the post-recurring-tasks UI/UX refinement phase. Future scheduled reactivation or another explicit restart workflow remains a possible design change, not initial functionality. Do not add activation flags, additional states or speculative scheduling infrastructure now. The [Phase 6B4A design](recurring-tasks-completion-resume-design.md) separates these approved decisions from proposed eligibility, provenance, authorization and date-validation details; the [Phase 6B4B verification report](../verification/recurring-tasks-completion-resume.md) records the local implementation and its limits. Client RPC activation and hosted deployment still require separate approval.

## Future visibility and errors

Upcoming merges persisted tasks with bounded fixed projections, deduplicated by series/version/slot identity. Projected cards are labeled and cannot enter the existing CDK ordering flow before materialization. Opening occurrence editing, completing, skipping or rescheduling a projection first materializes that exact slot atomically, then uses its task ID.

Fixed future projections are firm only while that rule remains current. Completion-based previews beyond the pending head are conditional and not ordinarily actionable; the initial Upcoming implementation may omit those uncertain descendants entirely.

Retain existing API-only synchronization. A failed or uncertain server operation preserves the draft, uses its existing request ID on retry, and refreshes authoritative state before another effect is attempted. Do not show a fabricated successor from optimistic completion as confirmed. Navigation/account changes invalidate dialog feedback and focus without pretending remote persistence was cancelled.

An additional Repeat entry in TaskScheduler is a later small enhancement: it would emit the same task-level intention and dismiss the scheduler before opening the repeat dialog. The initial release uses More Actions only, avoiding two simultaneous overlays or a redesign of Planned/Due tabs.

## Focused decisions and approval status

**Phase 1 date-contract approval, December 3, 2026:** D1 and D2 are accepted for the pure evaluator. The D3 date portion is also accepted: immutable original dates/fixed Replace boundaries, actual completion dates in the series timezone, and skips advancing from the previous nominal expected date while retaining overdue successors. This does **not** approve the proposed restore, reschedule override, pause/end enforcement or persistence behavior. Those remain later review gates. See the [implemented evaluator contract and verification](../verification/recurring-tasks-date-engine.md).

**Phase 2 approval, December 3, 2026:** the additive schema and local integrity verification are authorized, including D3's successor-preserving restoration contract. The later approval supersedes the earlier restoration gate above; it does not authorize lifecycle RPC implementation, recurring-task activation or hosted deployment. See [schema verification and remaining dependencies](../verification/recurring-tasks-schema.md).

| Decision | Recommendation | Blocking scope |
| --- | --- | --- |
| D1: date association and companion dates | Accepted for Phase 1: explicit Planned/Due basis; only that field generated. | Conversion preview and persistence remain later work. |
| D2: nonexistent month/year dates | Accepted for Phase 1: clamp with a retained anchor. | Persistence equivalence and UI disclosure remain later work. |
| D3: manual overrides, restore and paused obligations | Explicit Keep override; preserve successors; no duplicate advancement; frozen expiries survive pause/end. | Outcome/reschedule/restore RPCs and confirmations. |

Preset defaults and the proposed initial weekday/mode-edit limitations should be accepted or adjusted during this same review. Scheduler secondary entry, timed rules, after-N endings, future-template editing and analytics can safely wait; they do not block the recommended first slice.
