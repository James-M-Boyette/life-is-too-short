# Recurring tasks — incremental implementation plan

**Status update, December 9, 2026:** Phase 8B merged in PR #140 on main `aa7a5c6`. Phase 8C Today/Upcoming projections and exact-slot action integration are implemented on `codex/recurring-tasks-projections` and await independent review; see the [Phase 8C verification report](../verification/recurring-tasks-projections-phase-8c.md). Production recurrence remains disabled and ungranted.

This current status supersedes the older phase-by-phase status paragraph below: Phase 8B is merged in PR #140, while Phase 8C is implemented and under review on `codex/recurring-tasks-projections`.

Implementation plan, originally drafted December 2, 2026; updated December 9 after Phase 8A merged in PR #139. Read the [product specification](recurring-tasks-spec.md) and [architecture](recurring-tasks-architecture.md) for contracts. Phases 1–6B4B.1 and Phases 7B.1–7E.2 are on main with local verification evidence; `b8f2788` adds materialization receipt reconciliation. Phase 8A's Repeat editor and conversion flow are merged. Phase 8B occurrence/series actions, prospective rule-edit and Resume entry points, and synthetic preview are implemented on `codex/recurring-tasks-management` for independent review; see the [Phase 8A report](../verification/recurring-tasks-repeat-editor-phase-8a.md) and [Phase 8B report](../verification/recurring-tasks-management-phase-8b.md). The owner-approved provisional UI direction is recorded in the specification. Targeted series lookup beyond the bounded management page, hosted activation and job scheduling retain separate gates. [Phase 7A report](../verification/recurring-tasks-read-contracts.md), [Phase 7B.1 report](../verification/recurring-tasks-coherent-read.md), [Phase 7B.2 report](../verification/recurring-tasks-store-snapshot.md), [Phase 7C.1 report](../verification/recurring-tasks-outcome-integration.md), [Phase 7C.2 report](../verification/recurring-tasks-rescheduling-integration.md), [Phase 7C.3A report](../verification/recurring-tasks-conversion-integration.md), [Phase 7C.3B report](../verification/recurring-tasks-series-state-integration.md), [Phase 7C.3C report](../verification/recurring-tasks-rule-revision-integration.md), [Phase 7C.3D report](../verification/recurring-tasks-resume-integration.md), the [Phase 7C.4 architecture assessment](../architecture/tasks-store-architecture-assessment.md), and the [Phase 7C.4A report](../verification/tasks-store-recurrence-coordination.md).

## Review gate and first slice

**Phase 1 implementation, December 3, 2026:** the pure date evaluator and disposable PostgreSQL golden comparison are implemented for review. D1/D2 and the date portion of D3 were approved separately. See [contracts, results and remaining persistence gates](../verification/recurring-tasks-date-engine.md). No UI, persistence or deployment is enabled; the remaining phases below still require authorization.

**Phase 2 implementation, December 3, 2026:** the additive schema, owner/lineage constraints, direct-write guards and boundary resolver are implemented and locally tested. See [verification and limits](../verification/recurring-tasks-schema.md). Lifecycle RPCs remain ungranted to API roles. Later restoration UI must show the approved dismissible information **after success**, explaining that other occurrences and the schedule remain unchanged; do not add a pre-restoration confirmation or a preferences system in this phase.

**Phases 3–6B4B.1 implementation, December 3–7, 2026:** conversion, outcomes, rescheduling, bounded reconciliation, pause/end, prospective fixed/completion rule editing, and fixed/completion Resume are implemented in additive migrations and locally verified. The latest [completion-based Resume report](../verification/recurring-tasks-completion-resume.md) supersedes earlier phase reports for the final installed migration stack. The [backend acceptance/readiness review](../verification/recurring-tasks-backend-acceptance.md) records integration gaps and release limits. Later Phase 7 work added coherent reads, projections and exact-slot materialization (now on main); current hosted installation, RPC grants and job activation remain closed.

Apply the accepted D1 (Planned/Due mapping), D2 (calendar clamping), D3 date and successor-preserving restoration contracts when reviewing persistence. The following design notes describe the original review gates; later implementation/verification reports record the resolved occurrence-only rescheduling override and pause/end contracts. Preset defaults, mode-edit limitations and beta limits remain bounded product questions for the UI/release work. Do not reopen settled architecture decisions without evidence of a conflict.

**Historical first implementation proposal:** a pure recurrence-date evaluator and deterministic golden cases, with matching disposable PostgreSQL evaluation tests. That slice is complete; see the Phase 1 report. Prove date contracts before adding UI or a production migration. Do not add recurrence fields to Add Task.

## Small implementation phases

| Phase | Focus and likely files | Acceptance / risk gate |
| --- | --- | --- |
| 1. Calendar contract | New feature-local recurrence model/date utilities and focused specs; isolated SQL test fixture, no hosted job. | D1/D2 approved; shared golden cases agree across TypeScript/PostgreSQL, including timezone anomalies. No existing scheduling utility semantics change. |
| 2. Additive schema and access | Reviewed new migration source for series/rules/task metadata, owned FKs, unique slot/lineage constraints, lifecycle guards and private receipts. | One-off CRUD/completed_at unchanged; direct bypasses denied; non-superuser Supabase migration role installs successfully. No feature activation yet. |
| 3. Conversion RPC | Atomic convert-existing-task contract, expected revision and idempotent request handling; ordinary authenticated integration tests. | Existing ID/content/date preview honored; two concurrent conversions yield one series; failed conversion leaves ordinary task intact. |
| 4. Outcome RPCs | Completion/skip/restore/reschedule and fixed expiry transactions, cursor/head logic, D3 override contract. | Concurrent multi-device tests, timestamp trigger integration, lineage and immutable provenance; no partial task/successor commits. |
| 5. Rule lifecycle | Prospective revise/pause/end/resume, old expiry preservation and cutover conflicts. | Existing completed/missed/skipped/pending/upcoming/rescheduled rows remain intact; overlapping-version tasks not silently deduplicated. |
| 6. Bounded server reconciliation | Private database worker entry, owner catch-up RPC and explicit cursor/budget results; local job harness. | Closed-app catch-up works without a browser; bounded transactions and durable progress; no silent history gaps on quota/errors. Cron authority/availability reviewed separately. |
| 7. Store read/write integration | Phase 7B.1's coherent read and Phase 7B.2's default-off TasksStore integration are on main. Phase 7C.1/7C.1B route persisted Complete/Skip/Restore through existing RPCs with explicit retries; Phase 7C.2/7C.2A integrate rescheduling; Phase 7C.3A/7C.3A.1 integrate conversion; Phase 7C.3B/7C.3B.1 integrate Pause/End and shared mutation-state cleanup. Phase 7C.3C integrates fixed/completion rule revisions using the same namespaced request registry, per-series guard, immutable retries and coherent receipts. Phase 7C.3D Resume is integrated; Phase 7C.4A coordination extraction merged in PR #136. Phase 7D.1 evaluator and Phase 7D.2 projection view merged in PR #137. Phase 7E.1/7E.2 merged in PR #138; commit `b8f2788` corrects materialization receipt reconciliation. | Focused/full Angular acceptance; task queues, request retries, coherent reconciliation, account isolation and stale-response protections retained. Rule revision preserves existing task rows and frozen metadata, does not switch recurrence mode, and accepts receipt replay after later rule/state changes without requiring lifetime rule metadata. Bounded page omission must not be treated as proof of nonexistence. Production and API grants remain disabled pending separate activation review. |
| 8. Repeat editor and conversion | Phase 8A merged in PR #139: typed Repeat menu intention, presentational editor, TasksPage-owned context/error/retry, existing TasksStore conversion and recurring indicator. | Add Task untouched; editor stays draft-only until confirmation; date-field choice, start/end/weekday validation, explicit retry, session-aware close/focus behavior and default-off/API-only gating. Automated verification passed; owner preview acceptance was reviewed before merge. |
| 9. Occurrence/series management | Phase 8B implements distinct recurring lifecycle menu actions, existing scheduler reuse, fixed/completion rule editing and Resume, confirmations and isolated synthetic preview on `codex/recurring-tasks-management`. | Existing TasksStore RPC boundaries remain authoritative; snapshot eligibility, explicit Keep and retry semantics remain intact. Owner visual and independent review pending. |
| 10. Projections and materialization presentation | Present bounded Upcoming projections and explicit exact-slot materialization using the existing evaluator and store APIs. | Stable projection keys, no duplicate persisted slots, no projection IDs in mutation/drag queues, and coherent snapshot publication after materialization. |
| 11. Isolated end-to-end acceptance | Full local Supabase, two devices/account A, account B and anonymous; later separately approved synthetic staging tests. | Actual API authorization, simultaneous actions, reopen/catch-up, resource budgets and browser acceptance demonstrated before release review. |

Each phase should be a focused reviewable PR or split further if SQL/security work grows. Backend phases may be combined only when they cannot be installed safely independently; do not leave runnable partially enforced RPCs exposed between phases. Use explicit grants to keep unfinished entry points unavailable.

Keep task persistence, canonical task state, task queues/revisions, session ownership and snapshot reconciliation in TasksStore. Phase 7C.4A's narrow feature-local coordinator owns recurring request identity and series execution only. Pure date/projection logic merits a feature utility. Introduce only the small Repeat editor justified by this interaction, not a general scheduling framework or dialog service.

## Deterministic product and date matrix

Unless marked pending D1–D3, outcomes follow the owner's requirements. Use explicit fixtures, dates and timezones; never wait for real midnight or depend on arbitrary sleeps.

| Scenario | Expected assertion |
| --- | --- |
| Fixed daily December 2, completed December 1 | That occurrence is completed with actual completed_at; next nominal date remains December 3. |
| Fixed late completion before next boundary | Complete that ID; no duplicate/out-of-pattern successor. At the boundary, reconciliation wins and completion reports a stale/outcome conflict. |
| After-completion monthly, expected December 20, completed December 10 / 27 | Next January 10 / 27 in the rule's timezone; persisted completion timestamp is the base. |
| Fixed daily Replace, app closed December 1–5 | Elapsed required slots recorded Missed with original effective boundaries; December 5 remains pending; no slot before series creation is invented. |
| Fixed Keep outstanding after the same absence | Distinct pending December 1–5 rows survive; completing December 2 changes only that task. |
| Fixed skip | Only that slot Skipped, is_done false/completed_at NULL; calendar sequence unchanged. |
| After-completion monthly skip of expected December 1 on December 20 | Next January 1, not January 20. If a skip calculates a past successor, show it overdue rather than auto-skipping it. |
| One occurrence moved past original next-slot expiry | D3: immutable original date/expiry retained; explicit Keep override protects the moved occurrence; no series rule change. |
| Rule changed while prior occurrence overdue | Old task retains ID/version/date/expiry; saving a new rule neither marks it missed now nor extends it. Old expiry still applies later unless independently overridden. |
| Change Mon/Wed every second week to Fri weekly | New version/window generates Fridays only going forward; persisted old-week tasks unchanged; old unmaterialized projections removed. |
| January 29/30/31 monthly | D2 golden cases clamp to February's valid day and recover original anchor in March; fixed interval 2 uses anchor-month arithmetic. |
| February 29 yearly | D2: February 28 on non-leap years, February 29 on leap years; end-date inclusion based on nominal date. |
| DST spring/fall, America/New_York | Date arithmetic remains calendar based through 23/25-hour days; expiry instants match saved rule zone, not browser timezone. |
| Nonexistent/ambiguous midnight or skipped civil date | Date-engine review defines deterministic behavior; no duplicate slot keys/activation effects. Test a real zone fixture rather than assuming all DST occurs at 02:00. |
| Viewer traveling Tokyo while series stays New York | Series basis uses New York; task dates remain all-day values; Completed Today/Earlier uses viewer-local completed_at grouping. |
| Optional end date | No new nominal slot after inclusive end; earlier task moved later is preserved; final pending task does not auto-complete or acquire invented expiry. |
| Two clients ensure/complete the same slot | One canonical task/one successor; both responses refer to committed identities or a clear conflict. |
| Early materialization of a fixed slot beyond the worker cursor | Same slot key/UUID reused later; intervening required slots still reconcile, with no cursor jump or duplicate. |
| Re-complete after restoration | D3: new completed_at, same occurrence ID, prior successor preserved, no second advancement. |
| Pause/end with outstanding tasks | Generation stops; pending rows and frozen contracts remain; no automatic bulk skip/completion. Resume explicitly restarts without paused-period history invention. |
| Rule edit versus completion or worker | Series revision/row lock yields one serialized result; no mixed version/cursor/head. |
| Recurring project deletion | Existing tasks go to Inbox, child projects promoted, future template project cleared; history retained. Competing operations commit consistently or roll back completely. |

## Database and authorization matrix

Use disposable PostgreSQL 17 and full local Supabase; no production data. Reuse the existing hierarchy/privilege fixture and concurrency technique with two independent connections and observed lock/barrier states. Preserve those suites; no migration-history rewrites or replacement with only unit mocks.

- Own-account conversion/reads/outcomes/lifecycle succeed through ordinary authenticated Data API/RPC requests. Missing auth and cross-account series/task/rule IDs fail without leaking another account's content or existence beyond the established error contract.
- Attempt forged recurring metadata on INSERT, direct completion/restoration/deletion, rule edits, revision/expiry changes and helper invocation. Ordinary roles and retained service-role table grants must not bypass integrity triggers accidentally.
- Verify composite ownership constraints, uniqueness, supported helper RLS and all effective privileges. API roles cannot SET/inherit the executor or access private receipts. Functions created after #71 receive only intended grants.
- Demonstrate simultaneous complete/complete, complete/skip, ensure/ensure, revise/revise, revise/reconcile, restore/complete, conversion/direct-write and delete_project/reconcile. Independently audit identities, outcomes, links and cursors after commit.
- Repeat relevant schedules under READ COMMITTED, REPEATABLE READ and SERIALIZABLE. Verify full rollback on deadlock/serialization failure and safe same-request retry; do not claim that a deadlock can never happen.
- Inject errors after outcome update/before successor INSERT, after rule INSERT/before pointer update, and after slot INSERT/before cursor advance. Each leaves either all intended effects or none. No half-created series or task remains.
- Preserve `completed_at` trigger semantics for one-off/recurring inserts, completion, ordinary edits, restoration, re-completion, missed and skipped. Test trigger order explicitly; never synthesize completion dates for missed/legacy rows.
- Test project and Auth account deletion cleanup, including helper guards and template/head/lineage references. Never weaken deletion/RLS to accommodate the new FKs.
- Test worker with no user JWT, least-privilege execution role, bounded work, job interruption, receipt pruning and a huge offline backlog. Cursor gaps, duplicate slots and silent history truncation fail acceptance.

## Frontend, asynchronous and accessibility matrix

- Keep existing task-store tests for optimistic creation ID, queued writes, rollback, deletion tombstones, before/during/after mutation refreshes, stale error/loading ownership, both 30-second snapshot deadlines and account switches. Extend meaningful cases to multi-row recurrence responses and projections.
- Refresh arrives during completion/rollover: no stale pending resurrection, no duplicate server successor, and no replacement of another task's pending local content edit. Partial metadata/task pages never publish as a coherent snapshot.
- API timeout after committed RPC: preserve uncertain-operation feedback, reuse the same request ID on retry, then obtain current canonical rows. A cancelled Data API read is not proof that a write was cancelled.
- An owner catch-up RPC never settles: manual/background snapshots still recover, and no unbounded stream of replacement write requests starts. A paused or ended series' old frozen expiries still reconcile through the worker's expiry candidate path.
- Account A operation completes after B login: no A task, series, projection, error, focus restoration or dialog draft appears in B. Also test logout and reauthentication as the same account.
- Repeat opens only after task creation; presets are first; Custom reveals advanced controls. Test conversion double-submit, form validation, failed draft preservation, and Cancel without writes.
- TaskCreate payload/form remain unchanged. Normal one-off completion/restoration/delete, Markdown editing, project assignment, scheduling and manual ordering retain current behavior.
- Preserve Completed counts and Today/Earlier groups by actual timestamp; Missed/Skipped appear in neither open nor completed lists. Each All/Inbox/Project/Today/Upcoming scope remains intentional.
- Occurrence-only schedule changes do not change a rule; rule edits preserve independently moved instances. Navigation while save pending must not reopen a stale overlay.
- Chromium at representative desktop/mobile widths covers repeat indicator, parent control sizes, More Actions placement, dialog/focus/keyboard, projections and date-group movement. Physical iPhone/Safari/VoiceOver/touch acceptance remains a separate manual gate; the known mobile project-menu defect is not implicitly fixed.

## Performance and operating evidence

Measure representative 100/1,000/5,000 working-set tasks, 1/10/50 series, multiple devices, one-day and multi-year catch-up, and duplicate resume calls. Record slot calculation cost, inserts per transaction, job duration, complete-pagination request/byte counts and 120-second API-only read load. Compare projected-date enumeration with materializing every future slot; do not implement indefinite future expansion.

The architecture proposes archival eligibility filtering so a decade of missed bodies is not fetched on every safety refresh. Verify it is a complete paginated working-set contract, not a result cap, and that a bounded history query can still retrieve all retained outcomes when requested. Lifetime retained history grows by design; budgets bound each action/job, not the existence of future history forever.

Keep beta limits explicit and adjustable only through trusted configuration. Report catch-up-needed/resource-limited states; do not drop prior history or reinterpret Keep as Replace to meet a performance target. No broad caching/virtualization/event-stream project is authorized by this feature.

## Release dependencies and approval checkpoints

1. Approve the product/date contracts and independent database/security review. Source migration creation is not hosted authorization.
2. Rehearse the complete selected chain with the actual non-superuser Supabase migration role, current default grants and full API services. Confirm the existing completed_at migration is installed in the intended environment; source/merge status alone is insufficient evidence.
3. Preserve production API-only and the deliberately unapplied `20261109060000` Broadcast migration. Prepare an isolated exact-manifest release set with only genuinely installed predecessors and approved recurrence migrations; exclude #75. Do not run a general repository db push, repair its gap or mark it applied.
4. Obtain separate read-only hosted preflight/backup/recovery approval, including schema drift, extension/job authority, lock/load effects, grants and migration history. Native Cron availability and privileges are unresolved environment facts, not reasons to request credentials during design.
5. Install additive database objects with unfinished/activation RPC grants withheld until their full integrity contract is available. Keep ordinary task behavior working. Verify schema cache and read-compatible clients before exposing conversion. No current assignment authorizes these steps.
6. Deploy a compatible frontend before enabling recurrence creation; verify both beta users' active clients and handle cached tabs. Old clients may misrender archived outcomes and their direct recurring lifecycle writes must fail safely. Do not claim backward-compatible recurrence UX for unknown cached builds.
7. Separately approve job installation and RPC/UI activation after synthetic staging functional/security acceptance. Verify closed-app reconciliation and multiple devices in API-only mode. UI hiding is not server authorization.
8. Rollback first disables new conversions/series edits and pauses the server worker through separately approved operations; retain rows/rules/receipts. A compatible read/occurrence-management client must remain available. Reverting to a pre-recurrence client cannot safely manage existing series. Do not drop columns, restore over newer writes, rewrite history or enable raw Realtime as a rollback.

## Historical design-slice completion criteria

The original December 2 design assignment delivered only its three documents. Its source-link and consistency review did not authorize SQL, runtime code, credentials, hosted settings, migration-ledger changes, or feature-priority changes. This historical gate is complete and does not replace the current implementation and release gates above.

Historical December 2 design-review gate: authorize the date-engine/golden-case slice before implementation. This gate has been completed and is superseded by the phase reports above. The next planned implementation slice is Phase 7, TasksStore read/write integration, subject to the review and release gates in the current backend-readiness report; do not treat this plan as authorization for hosted installation or activation.
