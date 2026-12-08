# Current Status — Life Is Too Short

*Reviewed December 8, 2026 against updated main `c0e3278` (Phase 7C.3A/7C.3A.1 merged in PR #131) and the Phase 7C.3B Pause/End integration branch `codex/recurring-tasks-series-state-integration`. Hosted status below is attributed to existing reports or operator confirmation; this work performed no hosted operations.*

## Implemented and merged

### Tasks and projects

- Task and nested-project CRUD, project reparenting checks, manual task ordering, and project deletion through the existing RPC. Deleting a project preserves assigned tasks by moving them to Inbox and promotes immediate child projects to root.
- Project sidebar navigation and actions are complete in PR #61. Names navigate, separate chevrons expand children, and one shared menu emits Edit/Delete intentions to AppShell.
- Project-page More actions is complete in PR #63. TasksPage requests the same shell-owned dialogs through ProjectDialogService. [Project-page verification](../verification/project-page-actions.md)
- Title and Markdown description share one editor and one atomic save. Drafts survive failed saves; project-editor drafts survive option refreshes.
- Planned dates express intention and due dates express obligations. Today includes planned-today and unplanned due-today tasks. Focus/Planning layouts, bulk planning, overdue indicators, and date-specific Upcoming columns are implemented. A later planned date does not erase an overdue obligation.

### Recurring tasks

- The backend lifecycle through completion-based Resume (Phase 6B4B.1) is merged on main and has disposable PostgreSQL 17.11/17.6 plus native local Supabase verification. This is local source/test evidence only; no hosted installation, client RPC grants, worker/job activation, or recurrence UI is established. [Backend acceptance and integration readiness](../verification/recurring-tasks-backend-acceptance.md), [latest lifecycle verification](../verification/recurring-tasks-completion-resume.md)
- Phase 7B.2's coherent owner-authorized read integration merged in PR #128. Phase 7C.1/7C.1B merged in PR #129: persisted occurrence Complete, Skip and Restore use existing RPCs with explicit receipt retries, default-off non-production/API-only gating, and coherent snapshot reconciliation. Phase 7C.2/7C.2A merged in PR #130: recurring rescheduling uses the existing RPC, authoritative no-op reconciliation, and explicit Keep confirmation behind the same default-off gate. Phase 7C.3A/7C.3A.1 conversion integration merged in PR #131. Phase 7C.3B Pause/End store integration is in progress on its review branch; the existing RPCs remain ungranted and the client path remains disabled by default. Projections, exact projected-slot materialization, a targeted read for arbitrary series outside the bounded management page, archived-history presentation, and workload/security release approval remain open. [Phase 7A read-contract report](../verification/recurring-tasks-read-contracts.md), [Phase 7B.1 coherent-read report](../verification/recurring-tasks-coherent-read.md), [Phase 7B.2 snapshot-integration report](../verification/recurring-tasks-store-snapshot.md), [Phase 7C.1 outcome-integration report](../verification/recurring-tasks-outcome-integration.md), [Phase 7C.2 rescheduling report](../verification/recurring-tasks-rescheduling-integration.md), [Phase 7C.3A conversion integration report](../verification/recurring-tasks-conversion-integration.md), [Phase 7C.3B series-state integration report](../verification/recurring-tasks-series-state-integration.md)

### Responsive navigation and accessibility

- TaskRow uses container queries for compact/expanded cards. Mobile viewport layout below 768px disables dragging, while compact desktop columns retain dragging.
- Desktop sidebar resizing and the collapsed rail coexist with one sidebar instance relocated into the mobile drawer through CDK DomPortal.
- Sidebar account navigation provides identity, Appearance, and logout. Routine Realtime diagnostics use development mode only, which grants no privileges.
- PR #104 associates Login labels with native email/password inputs and names TaskCreate's title, description, project selector, and planned-date input. Rendered tests and local Chromium accessibility-tree, keyboard, and desktop/mobile visual checks passed. This is a focused correction, not a complete accessibility audit.
- Intermittent project-menu focus loss remains open: switching menus can leave focus on body and let Escape close the mobile drawer. Baseline and candidate reproduced it. The attempted correction was rejected after a failed 1-of-12 Chromium trial; no speculative fix remains.

### Reliability and code quality

- PRs #64–#69 added account/session isolation, task refresh/mutation consistency, stable creation identity, shell-dialog session protection, project-editor draft preservation, and asynchronous action feedback. [Session isolation](../verification/account-session-state-isolation.md), [refresh consistency](../verification/task-refresh-consistency.md), [creation identity](../verification/task-creation-identity-reconciliation.md), [dialog safety](../verification/shell-dialog-session-safety.md), [draft preservation](../verification/project-editor-draft-preservation.md), [error recovery](../verification/async-action-error-recovery.md)
- Pass 1 fixes are merged in PRs #83–#86: ProjectsStore stale-refresh protection, authentication initialization/callback correction, a 30-second foreground task-read deadline, and TaskRow CSS headroom.
- Pass 2A/2B formatting and scoped readability batches are merged through PR #102. Pinned Prettier, repeatable scripts, and the [readability standards](../development/readability-standards.md) are established. Historical [Pass 1](../reviews/codebase-review-pass-1.md) and [Pass 2](../reviews/codebase-review-pass-2.md) reports retain their original baselines.
- The latest accessibility-batch verification passed 416 Angular tests with two opt-in tests skipped and a production build. Test counts are dated evidence, not a permanent guarantee.
- Last verified component-style warnings remain TaskRow approximately 7.15 kB and AppSidebar 4.31 kB against 4 kB warning / 8 kB error thresholds.

## Synchronization and security evidence

- **Production:** API-only task synchronization is the effective production source setting. PR #80 deployed the bridge, with successful live checks reported by the operator. Complete paginated API reads, visible/online 120-second safety refresh, resume recovery, and bounded reads have local regression coverage. [Bridge](../verification/api-only-task-sync-bridge.md), [snapshot pagination](../verification/task-snapshot-pagination.md)
- **Production database, operator-reported:** hierarchy-integrity #70 and least-privilege #71 were deployed and verified. Raw task publication removal completed November 10, 2026; seven migrations were recorded, task RLS and native message infrastructure remained intact. These records do not establish current hosted state through a new inspection. [Cutover record](../verification/task-publication-cutover.md)
- **Local security verification:** isolated PostgreSQL concurrency/privilege tests and full local Supabase authorization/API tests passed within their documented environments. They establish the tested guarantees, not every hosted configuration. [Hierarchy integrity](../verification/project-hierarchy-db-integrity.md), [least privilege](../security/database-least-privilege-proposal.md), [local services](../verification/local-supabase-services.md)
- **Staging, operator-reported:** seven baseline/security migrations passed catalog, role, function, and live two-account task/project regression checks. Run `staging-regression-c7af62f6-bb86-4c63-a72f-c2c44b57cdd4` passed, synthetic rows were cleaned up, and both synthetic Auth users were manually deleted.
- **Broadcast deferred:** #75 installed on staging and passed post-install catalog verification. An earlier missing-partition issue was followed by successful partition creation. The subsequent owner-only test received CHANNEL_ERROR / Unauthorized with an open WebSocket; no task writes occurred during that final diagnostic. Hosted authorization compatibility remains unresolved without a confirmed root cause. Live acceptance and production readiness have not passed. #75 remains absent from production, and Angular stays API-only. Earlier [local Broadcast results](../verification/private-task-broadcast-migration.md) do not supersede this hosted failure.
- **Recovery:** the operator reported successful restoration of the November 9 application-data backup into disposable PostgreSQL 17.6, followed by a successful #70/#71 rehearsal. This establishes application-data recovery for that rehearsal, not full Supabase Auth, Storage, configuration, or platform recovery.
- **Secret hygiene:** PR #103 removed root `.env` tracking and retained its ignore rule. The operator reports database-password rotation. Neither rotation nor historical credential exposure was independently verified in this review. Earlier commits may still contain `.env`; a private historical secret review remains outstanding. No secret values were inspected.

The [deployment-readiness report](../verification/hosted-deployment-readiness.md) and older verification reports contain dated planning and test evidence. The later production and staging outcomes summarized above take precedence over earlier pending-deployment language.

## Outstanding investigations and release gates

- Invitation-only onboarding and hosted signup restrictions remain unverified. Visible frontend registration controls do not establish hosted Auth policy.
- Resource/count limits, creation-rate defenses, monitoring, cost alerts/caps, privacy and support disclosures remain gates before broader invitations.
- Physical iPhone/Safari/VoiceOver/touch acceptance and a broader accessibility review remain incomplete, including the known menu-focus defect.
- ProjectsStore project-list completeness and stalled reads, simultaneous same-project mutations, and the precise pre-auth-effect task-mutation boundary require focused reproduction before changes. They are investigation candidates, not newly confirmed incidents.
- Complete historical secret handling and full recovery requirements need separate private/operator review.
- Broadcast work is deferred. Feature development can resume independently; any future hosted work or activation needs separate authorization.

## Next steps

Review the Phase 7C.3B Pause/End integration before merge. Remaining recurrence slices include bounded projections/exact-slot materialization, targeted series lookup beyond the current management page, Resume/rule lifecycle routing, archived-history presentation, and independent UI work; keep RPC grants and production recurrence activation closed until deployment/security gates pass. The [backend readiness report](../verification/recurring-tasks-backend-acceptance.md), [Phase 7A read-contract report](../verification/recurring-tasks-read-contracts.md), [Phase 7C.1 report](../verification/recurring-tasks-outcome-integration.md), [Phase 7C.2 report](../verification/recurring-tasks-rescheduling-integration.md), [Phase 7C.3A report](../verification/recurring-tasks-conversion-integration.md), and current [Phase 7C.3B report](../verification/recurring-tasks-series-state-integration.md) record the boundaries. The dedicated second UI/UX assessment/polish, Habit Tracker, and later planning evaluation remain after recurring tasks. Exploratory features remain uncommitted, and wider beta expansion remains gated.
