# Product Roadmap — Life Is Too Short

*Reviewed December 16, 2026 against updated main `2495e53` (PRs #145–#149 merged). Hosted recurrence preflight is documented; direct agent-hosted inspection remains blocked, while the owner has completed substantial read-only inspection whose findings are separately labeled. The owner reports successful creation and local directory verification of a production application-data export in `pre-recurrence` mode; its contents were not opened or independently restored. The approved migration-list parser and Windows backup workflow corrections are merged. The complete owner-supplied migration table establishes 22 local / 8 installed / 13 pending / 1 deferred migrations; the earlier claimed missing working-set migration was only a test-fixture transcription error. Synthetic CLI dump, isolated restore, row-image, foreign-key, security-catalog, receipt-replay and worker evidence remains documented. PR #150's updated manual recovery procedure uses the current Supabase Free-plan path: owner-operated CLI export without a Pro upgrade, while the exact pinned-CLI combined Auth export remains pending a focused synthetic verification. Supported Auth migration guidance and isolated synthetic GoTrue/PostgREST acceptance show that original user UUIDs, password authentication and ownership can be preserved when persistent Auth and app rows are restored together; no hosted Auth data was used. Automated Auth backups, off-device integration, schedules/retention, comprehensive disaster recovery and session preservation are deferred for the current two-user release. This is intended sequencing, not a fixed schedule or list of missing features.*

## Completed code foundation (merged, acceptance still ongoing)

Task and nested-project CRUD; authenticated shell; manual task ordering; Markdown descriptions and unified atomic content editing; planned and due dates; Today/Upcoming/Overdue/Unscheduled; desktop drag scheduling; compact/expanded responsive cards; mobile navigation drawer; desktop collapsible sidebar and navigation rail; account Appearance/logout; and mobile no-drag behavior below 768px.

**Implemented** never automatically means fully audited, accessible on a physical device, or safe for wider user onboarding.

## Completed project interactions

1. **Project sidebar, merged in PR #61:** name-click navigation, separate child expansion chevrons and an accessible shared three-dot menu with Edit/Delete.
2. **Project page, merged in PR #63:** upper-right three-dot project actions, reusing the same editing dialog, deletion confirmation and store.
3. Deep nesting and shared dialogs remain established behavior. Intermittent mobile project-menu focus loss remains an open accessibility defect.

Project **sections** are *not* child projects and are not authorized in these PRs.

## Current quality initiative and return to features

Pass 1 reliability fixes and Pass 2A/2B formatting/readability batches are merged through PR #102. PR #103 stopped tracking root .env; private historical secret review remains outstanding. PR #104 completed focused Login/TaskCreate label corrections. Finish the current bounded Pass 2C reconciliation and a tightly limited Pass 3, then resume the next approved feature-design work. [Current status and evidence](Current_status.md)

After the limited Pass 3, resume feature development with recurring tasks as the next significant planned feature. Select any remaining short-term quality-of-life improvements deliberately. The subsequent sequence remains dedicated second UI/UX assessment and polish, Habit Tracker, and later planning capabilities. Security and reliability work continues throughout, especially before inviting additional users.

## Deferred design guidance — Mobile task views

Mobile Today/Upcoming improvements remain desirable but are currently deprioritized. This guidance does not select them as the next implementation task; revisit their priority explicitly before scheduling work.

Design before implementing Today/Upcoming on phones. Preserve the difference between planned intentions, due-only obligations and overdue work; evaluate stacked groups, mobile navigation between dates, quick capture, scheduling overlays, touch targets and scrolling. Review Inbox/Project task presentation too. Do not re-enable mobile drag by default. Explore accessible non-drag manual ordering as a later option.

## Continuous prerelease gates — Security, recovery, operational readiness

- Retain the passed isolated/local and operator-reported staging RLS, ownership, hierarchy and project-deletion verification. Production #70/#71 and raw-publication removal are complete per operator; refresh environment-specific evidence before later database changes.
- Production remains API-only. Staging #75 installed and passed catalogs but failed live owner authorization; Broadcast is deferred and production activation remains unapproved.
- Verify hosted invitation restrictions and privately review historical credentials. Database-password rotation is operator-reported, without independent verification here.
- Retain the successful operator-reported November 9 restore and the independently verified December 10 synthetic recurrence-aware application-data restore/migration rehearsal. The separate [Auth recovery report](../verification/auth-recovery-design.md) demonstrates synthetic GoTrue/PostgREST account and ownership continuity and summarizes Supabase's documented Auth migration methods. Neither local rehearsal establishes a hosted Auth export/restore, hosted Auth configuration, Storage/platform recovery, or an off-device recovery copy. Automated/off-device backup infrastructure and formal recovery objectives are deferred beyond the current two-user release scope.
- Enforce reasonable database content/count limits, creation-rate defenses and budget/usage alerts before broader invitations.
- Complete privacy, retention, administrator-access, beta expectations and support communications.
- Verify accessibility and actual mobile/browser behavior.

These are **not** tasks to defer behind visual polish when they block safe beta expansion.

## Initial quality-of-life wave

Continue project/task affordances, navigation, quick capture, useful keyboard interactions, reliable status/error feedback and styling/accessibility consistency. Do not expand scope with speculative tags, general collaboration, or large infrastructure.

Consider persistent relative task sequencing as a later quality-of-life improvement. For example, a user may want “call the clinic before submit the form” to remain in that order when both tasks move to another day. This expresses order only; it is distinct from priority, scheduled time, and manual ordering among occurrences of one repeating series. Revisit it with user evidence; this note does not authorize implementation or schema changes.

## In progress: Recurring tasks

The date engine, additive schema, conversion/outcomes/rescheduling, bounded reconciliation, pause/end, rule revisions, and fixed/completion-based Resume are implemented on main through Phase 6B4B.1. Disposable PostgreSQL 17.11/17.6 and native local Supabase verification is recorded; this does not establish hosted installation, activation, or UI acceptance. [Backend acceptance and integration readiness](../verification/recurring-tasks-backend-acceptance.md)

Phase 7A defines the recurrence read models and query contracts; Phase 7B.1's coherent owner-authorized read migration and Phase 7B.2 TasksStore integration are on main. Phase 7C.1/7C.1B merged in PR #129: persisted occurrence Complete, Skip and Restore use existing RPCs and reconcile from coherent reads behind the default-off, non-production/API-only gate. Phase 7C.2/7C.2A merged in PR #130: occurrence rescheduling uses the existing RPC with retry and Keep-confirmation boundaries. Phase 7C.3A/7C.3A.1 conversion integration merged in PR #131. Phase 7C.3B Pause/End integration and its mutation-state correction merged in PR #132. Phase 7C.3C prospective fixed/completion rule-revision integration and its eligibility correction merged in PR #133. Phase 7C.3D fixed/completion Resume integration merged in PR #134. These lifecycle routes reuse existing ungranted RPCs and remain disabled by default. Phase 7C.4 architecture assessment merged in PR #135 and Phase 7C.4A coordination extraction merged in PR #136. Phase 7D.1's pure fixed-occurrence evaluator and Phase 7D.2's read-only reactive view merged in PR #137; see the [Phase 7D.1 report](../verification/recurring-tasks-projection-evaluator.md) and [Phase 7D.2 report](../verification/recurring-tasks-reactive-projection-integration.md). Projections remain default-off and API-only. Phase 7E.1/7E.2 merged in PR #138; commit `b8f2788` reconciles materialization receipts with canonical task/slot identities. Projections and exact-slot materialization remain default-off, API-only, and ungranted. Phase 8A's Repeat editor and conversion UI merged in PR #139. Phase 8B occurrence/series actions, rule-edit and Resume entry points, and reusable synthetic preview are implemented on `codex/recurring-tasks-management`; see the [Phase 8A report](../verification/recurring-tasks-repeat-editor-phase-8a.md) and [Phase 8B report](../verification/recurring-tasks-management-phase-8b.md). Owner visual review of the Phase 8B preview remains pending. Targeted lookup beyond the current management page, archived-history presentation, and atomic recurring cross-date placement remain open. No phase grants RPC execution or activates production recurrence. Keep RPC grants closed and production activation gated on timeout/resource/performance and security review. [Phase 7A report](../verification/recurring-tasks-read-contracts.md), [Phase 7B.1 report](../verification/recurring-tasks-coherent-read.md), [Phase 7B.2 report](../verification/recurring-tasks-store-snapshot.md), [Phase 7C.1 report](../verification/recurring-tasks-outcome-integration.md), [Phase 7C.2 report](../verification/recurring-tasks-rescheduling-integration.md), [Phase 7C.3A conversion report](../verification/recurring-tasks-conversion-integration.md), [Phase 7C.3B report](../verification/recurring-tasks-series-state-integration.md), [Phase 7C.3C rule-revision report](../verification/recurring-tasks-rule-revision-integration.md), [Phase 7C.3D report](../verification/recurring-tasks-resume-integration.md), the [Phase 7C.4 architecture assessment](../architecture/tasks-store-architecture-assessment.md), and the [Phase 7C.4A report](../verification/tasks-store-recurrence-coordination.md). The second UI/UX assessment, Habit Tracker, and later planning evaluation remain sequenced after recurrence.

**Status supersession, December 9, 2026:** Phase 8B merged in PR #140 on updated main `aa7a5c6`; its owner preview review is complete. Phase 8C is implemented on review branch `codex/recurring-tasks-projections`; see the [Phase 8C report](../verification/recurring-tasks-projections-phase-8c.md). Its scope includes bounded Today/Upcoming fixed projections, coherent exact-slot materialization, guarded task-action handoffs, compact projected task controls, and a cursor-paginated Active/Paused management path for headless series. Targeted search and archived history remain deferred. Hosted schema installation, RPC grants, production activation, background jobs and Broadcast remain separate, unapproved gates. The historical status paragraph above is retained as its original phase record.

**Final local readiness status, December 10, 2026:** PR #144 merged to main at `5adbe6a`. Projection enumeration is limited to the three dates shown by Today/Upcoming, while the coherent database metadata window remains 90 days; local working-set and management transfer costs are measured. A database-native scheduled worker now passes isolated PostgreSQL 17.11/pg_cron 1.6.4 acceptance with Docker network `none` and no published ports. This proves worker operation while the app is closed, not full Supabase integration or hosted Cron availability/cadence. The retained owner-test stack remains wildcard-bound and untouched; no firewall changes were made. The production build explicitly selects API-only synchronization with recurrence disabled. Hosted preflight/grants/backups, hosted job installation/cadence, browser/device acceptance, rollback controls and controlled production activation remain open. See the [Final Local Release Readiness report](../verification/recurring-tasks-final-release-readiness.md), [worker evidence](../verification/recurring-scheduled-worker-local.json) and [integrated acceptance report](../verification/recurring-tasks-integrated-acceptance.md). No hosted operation or deployment is implied.

**Owner-feedback UI refinement, December 10, 2026:** PR #143 and [PR #144](https://github.com/James-M-Boyette/life-is-too-short/pull/144) are merged to main at `5adbe6a`. The changes refine weekly repeat discoverability and initial conversion date synchronization, make the existing management UI a feature-gated Recurring Tasks destination, and record the five-step feature flow and three-level user-assistance review in AGENTS.md. The retained local acceptance database remains in use. Final local release readiness is recorded after PR #145; hosted access and activation remain separate gated work.

## Planned: Dedicated second UI/UX assessment

After recurrence, revisit palettes, semantic tokens, density, usability and personalization across the whole app.

## Planned: Habit Tracker MVP

After the second UI pass, evaluate whether Habits is a distinct domain. Preserve recurrence rules, actual completion history and goal targets as separate information. Explore streaks, heatmaps and target progress.

## Exploratory: Calendar versus whiteboard

Evaluate calendar/time-blocking against cross-project visual planning based on user needs after Habit Tracker work.

## Planned: Broader invited beta only after readiness

Invite trusted friends/family with explicit data-access disclosures, support/cost expectations and practical feedback channels. No surprise charges.

## Longer horizon / not currently authorized

- **Sections within projects**, distinct from nested projects.
- Subtasks or checklists; priorities; search/filtering; reminders/notifications.
- Project archiving, duplication, reusable templates and recurring projects.
- PWA/home screen, offline behavior and potential external calendar integration.
- Incremental custom Angular component library replacing selected PrimeNG pieces.
- Travel, fitness and scoped collaboration modules.
- Portable CSV and versioned JSON export/import; optional self-hosting or perpetual-use approaches.
- Restricted administrator diagnostics and possible client-side encryption after considering search/recovery tradeoffs.

## Continuous discipline

Every phase requires proportionate tests, accurate docs, migrations, authorization, recovery, reliability, accessibility, performance and cost awareness. Follow `AGENTS.md`; confirm actual branch/PR state rather than assuming this roadmap is the deployment ledger.
