# Product Roadmap — Life Is Too Short

*December 24, 2026 — a focused frontend correction on `codex/recurring-projection-management-rules`, synchronized with updated `main` at `19afba2` after PR #160, allows coherent management-only rules for paused and ended series while preserving strict projection relationship validation. The branch is pending review and is not merged or deployed. See the [verification report](../verification/recurring-projection-management-rules.md).*

*Reviewed December 20, 2026 following PR #155's merge and successful production deployment (`d7df9e5`). The owner reports recurrence conversion enabled, the existing scheduled worker active, and the approved priority migration installed: 23 migrations total (8 predecessors + 14 recurrence + 1 priority), with Broadcast excluded. The owner reported a validated pre-priority app-data backup and correct owner catalogs and permission checks for all expected Auth accounts. Hosted checks were owner-operated; this roadmap does not claim independent hosted access. The owner subsequently reported Phase 2 production release and validated post-release backups: 24 migrations installed, 152,863-byte application-data export, and combined Auth/application export with 14 tables / 157,745 bytes. These remain owner-reported, not independently inspected. See the [current status](Current_status.md), [production deployment runbook](../operations/recurring-tasks-production-deployment.md), and [backup coverage](../operations/backup-and-recovery.md). This dated update supersedes older release-state descriptions below.*

**Backup workflow improvement in review:** `codex/full-backup-automation` adds one owner-operated Windows command for paired app/Auth exports plus an offline verifier. Only synthetic PowerShell tests have run so far; hosted export and restoration evidence are unchanged and this open work is not a production capability until reviewed and merged. See the [full-backup automation report](../verification/full-backup-automation.md).

Task priorities Phase 1 and Phase 2 are merged and owner-reported deployed for private two-user use; Phase 1 was delivered in [PR #155](https://github.com/James-M-Boyette/life-is-too-short/pull/155). The MVP provides the High/Normal/Low owner catalog, task assignment/clearing, optional priority sorting within existing groups, and recurrence template inheritance. Owner-run isolated recovery acceptance passed all four schema modes, including priority-customized. Owner production smoke testing confirmed existing unassigned tasks, Normal on new tasks, persistence with or without a priority, the existing priority control and ordinary CRUD; multi-occurrence recurrence inheritance was only partially testable without Calendar. The owner also accepted the compact TieredMenu flyout, hover and keyboard behavior. See the [Phase 1 verification report](../verification/task-priorities-phase-1.md).

## Completed code foundation (merged, acceptance still ongoing)

Task and nested-project CRUD; authenticated shell; manual task ordering; Markdown descriptions and unified atomic content editing; planned and due dates; Today/Upcoming/Overdue/Unscheduled; desktop drag scheduling; compact/expanded responsive cards; mobile navigation drawer; desktop collapsible sidebar and navigation rail; account Appearance/logout; and mobile no-drag behavior below 768px.

**Implemented** never automatically means fully audited, accessible on a physical device, or safe for wider user onboarding.

## Completed project interactions

1. **Project sidebar, merged in PR #61:** name-click navigation, separate child expansion chevrons and an accessible shared three-dot menu with Edit/Delete.
2. **Project page, merged in PR #63:** upper-right three-dot project actions, reusing the same editing dialog, deletion confirmation and store.
3. Deep nesting and shared dialogs remain established behavior. Intermittent mobile project-menu focus loss remains an open accessibility defect.

Project **sections** are *not* child projects and are not authorized in these PRs.

## Quality initiative and current product work

Pass 1 reliability fixes and Pass 2A/2B formatting/readability batches are merged through PR #102. PR #103 stopped tracking root .env; private historical secret review remains an owner/security matter. PR #104 completed focused Login/TaskCreate label corrections. The recurring-task implementation is complete through Phase 8C and has been released for private owner use. [Current status and evidence](Current_status.md)

Recurring tasks and Task Priorities Phase 1 are deployed for private owner use. Next, complete the remaining priority phases before selecting from the owner's subsequent enhancement backlog. Wider-beta improvements remain separately prioritized.

## Priority flyout reliability

The owner reports the issue addressed in PR #158 resolved. The merged change stabilizes recurrence context references. This roadmap records the owner outcome without claiming independent reproduction or a confirmed caching root cause. No additional flyout work is currently queued.

## Next: Task priorities customization

- **Phase 2:** Merged and owner-reported released for private two-user use. The implementation adds owner editing of existing definitions (name, order, curated icon, and text/background colors), live preview, accessible reorder buttons and drag-and-drop, a default choice, and the automatic-assignment preference (enabled by default). The database RPC is revision-checked and owns default assignment; existing tasks, templates, and occurrence overrides remain unchanged. An assigned persisted-task badge opens an immediate-save contextual picker. Projected occurrences do not gain priority editing. See the [Phase 2 verification report](../verification/task-priorities-phase-2.md) and [specification](../features/task-priorities-spec.md).
- **Phase 3:** Allow owners to add bespoke priority definitions beyond the three initial levels. Preserve accessible, compact priority selection as the catalog grows.
- **Deferred:** Series-wide priority changes and selection of this occurrence versus future occurrences remain separate later work; never retroactively rewrite completed occurrence history.

## High-priority follow-up after priority phases: Recurring task ordering and creation

**Recurring task ordering (product design before implementation).** Owner feedback confirms that future projected recurring occurrences are grouped beneath persisted one-off tasks in Today/Upcoming, cannot be manually reordered, and do not support a repeatable daily sequence. This is an existing deliberate implementation limitation, not the Phase 2 reordering of priority definitions. The projection evaluator orders by date/date-field/series/rule/slot identity, and projections are deliberately outside persisted task drag data. Reuse the established sparse numeric position/midpoint ordering model and existing ordering API where applicable, extending the contract safely for series and natural projected-slot identities rather than treating projections as fabricated task UUIDs. Do not introduce morning/afternoon/evening or start/end-of-day placement bands, inferred times, or other time-of-day grouping for this feature. A recurring series defines a persistent relative order among series, not an immutable ordinal position in every rendered day. Dragging a recurring occurrence within a day should offer This occurrence only or This and future occurrences; cancellation leaves order unchanged. A one-time change persists only the date/occurrence-local placement; a series change alters the recurring sequence prospectively, not completed history. One-off tasks can be placed before, between or after recurring occurrences without rewriting their series order (e.g., inserting a one-off ahead of the first two series shifts their visible positions from first/second to second/third only on that day). Specify how a series change resolves drops next to date-local one-off tasks and preserves intentional occurrence overrides before implementing. Support a coherent mixed list within existing planned/due groups, no eager materialization just for ordering, and exact-slot handoff preserving placement. Keep priority sorting, manual ordering and date scheduling distinct; toggling priority sort must not lose manual placement. Review schema, ownership, atomicity and reconciliation only after the product contract is settled. Treat cross-date drag as a separate operation and do not assume reordering authorizes rescheduling.

**Create recurring tasks from Recurring Tasks.** Add an explicit Add recurring task entry point in the Recurring Tasks management view. Reuse existing task detail capture and Repeat editor as a guided two-step flow (task details, then recurrence configuration and review), rather than duplicating editors. Defer detailed UX, validation, save/cancel semantics and how the existing conversion operation will be used until design; cancellation/failure must not silently leave unwanted one-off tasks or duplicate series. Preserve the existing Convert/Repeat action on task cards. This is a functional follow-up, not part of customizing priority definitions.

## Deferred design guidance — Mobile task views

Mobile Today/Upcoming improvements remain desirable but are currently deprioritized. This guidance does not select them as the next implementation task; revisit their priority explicitly before scheduling work.

Design before implementing Today/Upcoming on phones. Preserve the difference between planned intentions, due-only obligations and overdue work; evaluate stacked groups, mobile navigation between dates, quick capture, scheduling overlays, touch targets and scrolling. Review Inbox/Project task presentation too. Do not re-enable mobile drag by default. Explore accessible non-drag manual ordering as a later option.

## Wider-beta readiness — Security, recovery, operational readiness

The following items apply to broader invitations and ongoing operations. They are not automatically prerequisites for the current private two-user recurrence release; use the finite gates in the [production deployment runbook](../operations/recurring-tasks-production-deployment.md) for that release.

- Retain the passed isolated/local and operator-reported staging RLS, ownership, hierarchy and project-deletion verification. Production #70/#71 and raw-publication removal are complete per operator; refresh environment-specific evidence before later database changes.
- Production remains API-only. Staging #75 installed and passed catalogs but failed live owner authorization; Broadcast is deferred and production activation remains unapproved.
- Verify hosted invitation restrictions and privately review historical credentials. Database-password rotation is operator-reported, without independent verification here.
- Retain the successful operator-reported November 9 restore and the independently verified December 10 synthetic recurrence-aware application-data restore/migration rehearsal. The separate [Auth recovery report](../verification/auth-recovery-design.md) demonstrates native exact-table and pinned-CLI GoTrue/PostgREST account and ownership continuity in both schema modes. This does not establish a hosted Auth export/restore, hosted Auth configuration, Storage/platform recovery, or an off-device recovery copy. Automated/off-device backup infrastructure and formal recovery objectives are deferred beyond the current two-user release scope.
- Enforce reasonable database content/count limits, creation-rate defenses and budget/usage alerts before broader invitations.
- Complete privacy, retention, administrator-access, beta expectations and support communications.
- Verify accessibility and actual mobile/browser behavior.

These are **not** tasks to defer behind visual polish when they block safe beta expansion.

## Initial quality-of-life wave

Continue project/task affordances, navigation, quick capture, useful keyboard interactions, reliable status/error feedback and styling/accessibility consistency. Do not expand scope with speculative tags, general collaboration, or large infrastructure.

Consider persistent relative task sequencing as a later quality-of-life improvement. For example, a user may want “call the clinic before submit the form” to remain in that order when both tasks move to another day. This expresses order only; it is distinct from priority, scheduled time, and manual ordering among occurrences of one repeating series. Revisit it with user evidence; this note does not authorize implementation or schema changes.

## Released: Recurring tasks (historical implementation and acceptance)

The date engine, additive schema, conversion/outcomes/rescheduling, bounded reconciliation, pause/end, rule revisions, and fixed/completion-based Resume are implemented on main through Phase 6B4B.1. Disposable PostgreSQL 17.11/17.6 and native local Supabase verification is recorded; this does not establish hosted installation, activation, or UI acceptance. [Backend acceptance and integration readiness](../verification/recurring-tasks-backend-acceptance.md)

Phase 7A defines the recurrence read models and query contracts; Phase 7B.1's coherent owner-authorized read migration and Phase 7B.2 TasksStore integration are on main. Phase 7C.1/7C.1B merged in PR #129: persisted occurrence Complete, Skip and Restore use existing RPCs and reconcile from coherent reads behind the default-off, non-production/API-only gate. Phase 7C.2/7C.2A merged in PR #130: occurrence rescheduling uses the existing RPC with retry and Keep-confirmation boundaries. Phase 7C.3A/7C.3A.1 conversion integration merged in PR #131. Phase 7C.3B Pause/End integration and its mutation-state correction merged in PR #132. Phase 7C.3C prospective fixed/completion rule-revision integration and its eligibility correction merged in PR #133. Phase 7C.3D fixed/completion Resume integration merged in PR #134. These lifecycle routes reuse existing ungranted RPCs and remain disabled by default. Phase 7C.4 architecture assessment merged in PR #135 and Phase 7C.4A coordination extraction merged in PR #136. Phase 7D.1's pure fixed-occurrence evaluator and Phase 7D.2's read-only reactive view merged in PR #137; see the [Phase 7D.1 report](../verification/recurring-tasks-projection-evaluator.md) and [Phase 7D.2 report](../verification/recurring-tasks-reactive-projection-integration.md). Projections remain default-off and API-only. Phase 7E.1/7E.2 merged in PR #138; commit `b8f2788` reconciles materialization receipts with canonical task/slot identities. Projections and exact-slot materialization remain default-off, API-only, and ungranted. Phase 8A's Repeat editor and conversion UI merged in PR #139. Phase 8B occurrence/series actions, rule-edit and Resume entry points, and reusable synthetic preview are implemented on `codex/recurring-tasks-management`; see the [Phase 8A report](../verification/recurring-tasks-repeat-editor-phase-8a.md) and [Phase 8B report](../verification/recurring-tasks-management-phase-8b.md). Owner visual review of the Phase 8B preview remains pending. Targeted lookup beyond the current management page, archived-history presentation, and atomic recurring cross-date placement remain open. No phase grants RPC execution or activates production recurrence. Keep RPC grants closed and production activation gated on timeout/resource/performance and security review. [Phase 7A report](../verification/recurring-tasks-read-contracts.md), [Phase 7B.1 report](../verification/recurring-tasks-coherent-read.md), [Phase 7B.2 report](../verification/recurring-tasks-store-snapshot.md), [Phase 7C.1 report](../verification/recurring-tasks-outcome-integration.md), [Phase 7C.2 report](../verification/recurring-tasks-rescheduling-integration.md), [Phase 7C.3A conversion report](../verification/recurring-tasks-conversion-integration.md), [Phase 7C.3B report](../verification/recurring-tasks-series-state-integration.md), [Phase 7C.3C rule-revision report](../verification/recurring-tasks-rule-revision-integration.md), [Phase 7C.3D report](../verification/recurring-tasks-resume-integration.md), the [Phase 7C.4 architecture assessment](../architecture/tasks-store-architecture-assessment.md), and the [Phase 7C.4A report](../verification/tasks-store-recurrence-coordination.md). The second UI/UX assessment, Habit Tracker, and later planning evaluation remain sequenced after recurrence.

**Status supersession, December 9, 2026:** Phase 8B merged in PR #140 on updated main `aa7a5c6`; its owner preview review is complete. Phase 8C is implemented on review branch `codex/recurring-tasks-projections`; see the [Phase 8C report](../verification/recurring-tasks-projections-phase-8c.md). Its scope includes bounded Today/Upcoming fixed projections, coherent exact-slot materialization, guarded task-action handoffs, compact projected task controls, and a cursor-paginated Active/Paused management path for headless series. Targeted search and archived history remain deferred. Hosted schema installation, RPC grants, production activation, background jobs and Broadcast remain separate, unapproved gates. The historical status paragraph above is retained as its original phase record.

**Final local readiness status, December 10, 2026:** The report records three-date projection evaluation, bounded local resource results, and an initial no-network PostgreSQL/pg_cron background-worker test. The historical run did not prove connection-based worker authentication. The current follow-up does: see the [connection-based acceptance report](../verification/recurring-tasks-connection-cron-acceptance.md) and refreshed [worker evidence](../verification/recurring-scheduled-worker-local.json). Hosted credential provisioning and service limits remain unverified.

**Production deployment controls, December 16–20, 2026:** PR #150's Free-plan recovery procedure and targeted synthetic CLI acceptance are accepted; PR #151's deployment preparation merged at `822c536`, PR #152's production controls at `7dc820e`, and PR #154 committed the recurrence-aware Pages mode on main. The owner reports the then-approved 22 recurrence migrations, worker installation, and all 45 API permission checks complete, with conversion still stopped. That historical production-control report records the 8+14 migration boundary; current source adds a fifteenth recurrence compatibility migration and still excludes Broadcast. No production access or activation is performed in the task-priority assignment. See the [production-control verification report](../verification/recurring-tasks-production-controls.md) and authoritative [production deployment runbook](../operations/recurring-tasks-production-deployment.md).

**Owner-feedback UI refinement, December 10, 2026:** PR #143 and [PR #144](https://github.com/James-M-Boyette/life-is-too-short/pull/144) are merged to main at `5adbe6a`. The changes refine weekly repeat discoverability and initial conversion date synchronization, make the existing management UI a feature-gated Recurring Tasks destination, and record the five-step feature flow and three-level user-assistance review in AGENTS.md. The retained local acceptance database remains in use. Final local release readiness is recorded after PR #145; hosted access and activation remain separate gated work.

## Planned: Dedicated second UI/UX assessment

After recurrence and completion of the task-priority phases, revisit palettes, semantic tokens, density, usability and personalization across the whole app. Select the owner's subsequent enhancements explicitly before scheduling optional initiatives.

## Planned: Habit Tracker MVP

After the second UI pass, evaluate whether Habits is a distinct domain. Preserve recurrence rules, actual completion history and goal targets as separate information. Explore streaks, heatmaps and target progress.

## Exploratory: Calendar versus whiteboard

Evaluate calendar/time-blocking against cross-project visual planning based on user needs after Habit Tracker work. When a Calendar or equivalent multi-occurrence view is available, revisit production owner acceptance of priorities across recurring series: verify that future projected/materialized occurrences inherit series priority and that occurrence-local overrides do not change other instances. The owner only partially verified this in the current task views; isolated engineering verification already passed. This follow-up is not a prerequisite for Phase 2.

**Future calendar and time-aware list ordering (deferred).** Introduce optional task start and end times when Calendar is designed, not during the recurrence ordering workstream. In day-oriented lists such as Today, place tasks with a scheduled start time before untimed tasks and order the timed items chronologically by their start times. E.g., a one-off 06:30 Morning Run appears before untimed routines without any drag/reordering action; untimed tasks retain their normal series/day-local position order. End times represent the scheduled range, not an independent manual priority. This is the owner's intended automatic within-day grouping exception; do not introduce artificial time-of-day bands. Determine tie-breaking, interaction with existing planned/due/overdue sections and opt-in priority sorting, timezone/date and overnight semantics during Calendar design. Removing a scheduled time should reveal the underlying manual position rather than destroy it. No time fields, scheduling UI or automatic time grouping are authorized now.

## Medium-term nice to have: Unified filtering

Keep the current priority control; no filtering redesign is required for the priority phases. After the owner's higher-priority post-priorities enhancement backlog, evaluate a consistent Filter icon in the upper-right area of applicable views (for example, Today, Upcoming, Inbox and Project tasks). A reusable filter interaction should support at least one relevant attribute and ideally multiple combined criteria (such as priority, completion state, project and dates), with visible active filters and a straightforward way to clear them. Define combination semantics and view-specific attributes during design. This is an optional medium-term quality-of-life improvement, not an approved implementation task or a release blocker.

## Planned: Broader invited beta only after readiness

Invite trusted friends/family with explicit data-access disclosures, support/cost expectations and practical feedback channels. No surprise charges.

## Longer horizon / not currently authorized

- **Sections within projects**, distinct from nested projects.
- Subtasks or checklists; broader search; reminders/notifications.
- Project archiving, duplication, reusable templates and recurring projects.
- PWA/home screen, offline behavior and potential external calendar integration.
- Incremental custom Angular component library replacing selected PrimeNG pieces.
- Travel, fitness and scoped collaboration modules.
- Portable CSV and versioned JSON export/import; optional self-hosting or perpetual-use approaches.
- Restricted administrator diagnostics and possible client-side encryption after considering search/recovery tradeoffs.

## Continuous discipline

Every phase requires proportionate tests, accurate docs, migrations, authorization, recovery, reliability, accessibility, performance and cost awareness. Follow `AGENTS.md`; confirm actual branch/PR state rather than assuming this roadmap is the deployment ledger.
