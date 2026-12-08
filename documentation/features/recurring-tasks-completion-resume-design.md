# Recurring tasks — Phase 6B4A completion-based Resume design

December 7, 2026. Main `092d245`, after PR #121 merged. Branch `codex/recurring-tasks-completion-resume-design`.

**Design/source audit only:** no SQL, frontend, worker, RPC grants, hosted access or runtime configuration changes. The [product specification](recurring-tasks-spec.md#completion-based-resume--owner-approved-provisional-contract) records the owner's approved immediate-activation decision. Technical recommendations below require implementation review in Phase 6B4B. This document refines the older [architecture](recurring-tasks-architecture.md) and [implementation plan](recurring-tasks-implementation-plan.md) where noted; it does not authorize implementation.

**Phase 6B4B update, December 7, 2026:** the reviewed design was merged in PR #122 (`159eaf7`). The [implementation verification](../verification/recurring-tasks-completion-resume.md) records local tests, the approved today/future restart policy, and the narrow durable-origin refinement below. Original source findings describe the pre-implementation baseline; this update does not authorize hosted deployment or client activation.

## 1. Current source findings

| Source and exact object | Finding |
| --- | --- |
| [Schema](../../supabase/migrations/20261203000000_add_recurring_task_schema.sql): recurring_series, tasks_recurrence_metadata, tasks_recurrence_slot_unique, tasks_recurrence_successor_unique, recurring_series_head_fk | Nullable advancing_task_id, owned last-generated rule/index, immutable occurrence origins, nullable predecessor, unique non-null predecessor and series/rule/slot identity. Existing FKs can represent another root in the same series. |
| [Conversion](../../supabase/migrations/20261203010000_add_recurring_task_conversion.sql): convert_task_to_recurring, request_owner | Retains the original task UUID; establishes version 1/slot 0 and head/cursor. Identity comes from the existing auth.uid bridge. |
| [Outcomes](../../supabase/migrations/20261203020000_add_recurring_task_outcomes.sql): recurrence_advanced_at, completion_successor_date | The finite handled marker cannot be cleared, including when no successor was created. Restored historical tasks remain independently actionable. Complete uses persisted completed_at; Skip uses nominal date/affinity. |
| [Rescheduling](../../supabase/migrations/20261203030000_add_recurring_task_rescheduling.sql): reschedule_occurrence | Changes current dates without original provenance or series-revision changes; takes the series lock first. |
| [Reconciliation](../../supabase/migrations/20261203040000_add_recurring_task_reconciliation.sql): guard_task_recurrence, role policies | Latest task guard: the outcome actor inserts successors only, while the worker inserts fixed-policy rows. Neither is an appropriate completion-root constructor. Quarantine/progress are private. |
| [Pause/End](../../supabase/migrations/20261203050000_add_recurring_series_state.sql): apply_series_state, guard_ended_series | Pause closes the current open window once; End remains terminal even under privileged state UPDATE. Tasks are preserved. |
| [Closed windows](../../supabase/migrations/20261203070000_reconcile_closed_recurring_windows.sql): series_next_work, reconcile_batch | Old fixed windows remain eligible for catch-up; completion series get no automatic missing-occurrence chain. |
| [Fixed Resume](../../supabase/migrations/20261203080000_add_fixed_recurring_series_resume.sql): resume_fixed_series, resume_recurring_series | Future first activation, new rule, zero tasks, completion mode rejected. Reuse locking/receipts, not its activation date semantics. |
| [Completion editing](../../supabase/migrations/20261203090000_add_completion_recurring_rule_revision.sql): normalize_completion_revision, revise_completion_rule, apply_occurrence_outcome | A head retains its originating rule. The current applicable rule governs its next advancement after series locking. Cross-version Skip uses the prospective rule anchor. Complete derives its anchor from actual completion in the selected timezone. |

The latest apply_occurrence_outcome sets the head to a successor or NULL when advancement is handled without one. It changes last_generated_rule_id/index only after inserting a successor. Conversion initializes those fields too. That cursor can identify the last materialized head; NULL advancing_task_id alone cannot establish legitimate exhaustion.

The rule editor has metadata reads but no task writes. The outcome executor has outcome UPDATE and successor INSERT; the worker has cross-account reconciliation authority. Do not expand either into arbitrary root creation. Current client EXECUTE remains disabled.

Earlier local evidence: [schema](../verification/recurring-tasks-schema.md), [conversion](../verification/recurring-tasks-conversion.md), [outcomes](../verification/recurring-tasks-outcomes.md), [rescheduling](../verification/recurring-tasks-rescheduling.md), [reconciliation](../verification/recurring-tasks-reconciliation.md), [state](../verification/recurring-tasks-series-state.md), [fixed editing](../verification/recurring-tasks-fixed-rule-editing.md), [closed windows](../verification/recurring-tasks-closed-window-catchup.md), [fixed Resume](../verification/recurring-tasks-fixed-resume.md), [completion editing](../verification/recurring-tasks-completion-rule-editing.md). Phase 6B3 reports 136 groups per PostgreSQL version and native local acceptance. These are not tests of the proposed completion Resume.

## 2. Approved provisional product contract

**Owner-approved:** completion-based Resume activates the new rule immediately at the authoritative server cutoff. Retain a valid pending head with zero occurrence changes, or require an explicit restart date and create one new head following legitimate headless history. Activation and nominal date remain separate. Preserve early completion and all history; invent no paused-period obligations.

Example: Resume December 7 with a retained or new head nominally December 20. The rule starts at the Resume cutoff. Complete December 8 advances from actual December 8 in the new timezone; Skip advances from nominal December 20 with compatible affinity. Original availability is not falsified to December 7.

This is deliberately provisional and will be reassessed after practical use in the post-recurring-tasks UI/UX refinement phase. Fixed Resume retains its future-first-activation contract.

| Alternative | Assessment |
| --- | --- |
| Immediate rule activation, independent nominal date | Approved initial behavior; fits existing applicability checks. |
| Future activation with existing checks | Blocks early outcomes before generation_from; conflicts with approval. |
| Future activation with queued outcomes, bypasses or new states | Additional semantics/infrastructure, deferred. Do not weaken applicability. |
| Reopen old windows/reuse a handled task | Violates history and non-rewind guarantees; reject. |

Keep generation_from, original_scheduled_date and original_available_at conceptually separate. That preserves room for a later reviewed workflow without adding activation flags, extra states, scheduling abstractions or scheduled functionality now.

## 3. Eligibility and structural classification

**Recommend Paused after_completion only.** All historical windows must already be closed. Reject unclosed windows and nonempty still-future closures; allow legitimate empty closures. Never repair windows or clear quarantine implicitly.

| State under lock | Proposed result |
| --- | --- |
| Paused, valid pending advancing head | A: retain exact task, create new rule/window and activate now; restart date forbidden. |
| Paused, legitimate headless inactive advancement | B: explicit restart date, new root/head. |
| Paused after inclusive end exhaustion | B only with the same valid headless evidence and a definition permitting the restart date. |
| Active with valid head | Reject Resume; use completion-rule editing. |
| Active, legitimately exhausted/headless | Reject direct Resume; recommend explicit Pause then Resume initially. A separately named Restart can wait. |
| Non-null pointer to missing/foreign/terminal/handled/successor-bearing task | Inconsistent: reject, never reinterpret as B. |
| NULL pointer with an unhandled pending task or no coherent witness | Inconsistent/insufficient evidence: reject. |
| Ended | Reject new Resume; retain terminal database guard. |
| Quarantined | Reject without changing marker/cursor/history. Receipt replay of an older committed effect is not another activation. |
| Fixed | Reject here; retain fixed Resume unchanged. No mode switching. |

A valid A head must be owned, Pending, unadvanced, successor-free and match the last-generated slot. No other unhandled pending task may exist. Already-handled/restored Pending tasks are independent obligations, not alternative heads. Do not require the head's originating rule to equal current_rule_id.

For B require: explicitly NULL head; non-null last-generated rule/index resolving through the unique owned slot to one task; a non-null immutable handled marker on that task; no successor; and no unhandled pending candidate elsewhere in the series. The witness may be Completed, Skipped or restored Pending with its marker intact. Validate ownership/mode/cursor/rule links and closed windows. Contradictory available history/receipts must fail. Do not infer a head from maximum date or any arbitrary completed task.

These are structural guarantees within the trusted database-write model, not detection of arbitrary privileged forgery. Missing legacy markers/cursors or unverifiable manual imports require separately reviewed repair. Ordinary receipt retention must not be the sole authority: pruning an acknowledgement cannot erase a handled marker or manufacture exhaustion.

**Phase 6B4B.1 review correction:** the owned last-generated slot must be the greatest **materialized** `(rule.version_no, task.recurrence_index)` pair in the series, for both retained and headless Resume. Do not compare nominal/current task dates, and do not require the cursor rule to equal current_rule_id: prospective edits and retained-head Resume create newer rules without tasks. The schema makes version/slot identity unique and immutable; authorized rule creation uses max(version_no)+1 under the series lock, while advancement uses the current rule and max(index)+1. Conversion starts at version 1/slot 0; intentional restart materializes slot 0 of a new version. Thus early completion may move calendar dates backward without reversing materialization order.

A headless witness must also be unconsumed by any permanent restart origin. The private origin table has a unique handled_witness_id as independent database protection. Its insert policy requires the witness to be the latest materialized task and the new root rule to follow the witness rule; historical validation checks that strict witness-to-root version ordering as well. These constraints remain valid after receipt pruning. The original 9cc98a9 validator lacked the latest/consumption checks; a trusted cursor rewind reproduced an extra restart both with receipts and after pruning. See the [follow-up verification](../verification/recurring-tasks-completion-resume.md#phase-6b4b1--historical-witness-hardening) for corrected evidence. No general graph validator or public property is added.

## 4. Dates and affinity

Reuse normalize_completion_revision: explicit after_completion definition, positive daily/weekly/monthly/yearly interval, IANA zone, Planned/Due and optional inclusive end; no selected weekdays or unfinished policy.

For A, validate the supplied prospective anchor against the unchanged original nominal date using Phase 6B3's evaluator. Preserve the already intended Skip affinity by default: use the stored head anchor when its originating rule equals the current rule; otherwise the prospective current rule's anchor already governs cross-version Skip. This refines the previous report's shorthand about preferring the head anchor. Do not discard an intentional intervening edit or blindly copy a stale rule anchor after actual completion rebased a chain. Explicit compatible changes are allowed; incompatible input fails without rewriting the head.

For B, require a real finite restart civil date in the new zone, within the inclusive end. Recommend a fresh anchor equal to that date; explicit compatible retained month/year affinity remains allowed (January 31 affinity with February 28 restart, for example). Root and rule anchors agree. Validate compatibility independently of whether a later successor would exhaust the range.

**Owner-approved Phase 6B4B date policy:** newly created restarts must be today or future in the new rule's timezone, checked against the authoritative post-lock server cutoff. Reject past dates and invent no date. This deliberately provisional restriction will be reassessed during post-recurring-tasks UI/UX refinement. It does not restrict an existing overdue retained head or change occurrence rescheduling.

Rule generation_from is the cutoff; root original_available_at is resolve_boundary(restart_date, zone), possibly later. Existing outcome applicability uses the post-lock cutoff, not task availability, so early completion works unchanged. completed_at still comes from statement_timestamp, not commit time, a forced activation time or the client. Preserve that distinction for a statement that began before waiting. Skip uses original nominal date, independently of current rescheduling. Existing task timezone provenance stays attached to its old rule.

## 5. Restart identity and lineage

Recommend an intentional new root in the same series: server UUID, new rule, slot 0, NULL generated_from_task_id; Pending/todo, false is_done/Keep override, revision 1, NULL completion/outcome timestamps, handled marker, expiry and policy. Preserve every older occurrence and marker.

Existing nullable lineage and owned slot/head FKs represent the task itself without new task/series columns. An after_completion root at version 1 is conversion; a later-version root/slot 0 is explicitly authorized restart. A normal successor at a later version's slot 0 still has a predecessor. The new constructor must enforce the distinction. Record original classification, prior witness and created task ID in the Resume acknowledgement, not as a substitute for immutable provenance.

**Phase 6B4B integrity refinement:** the implementation adds one private append-only completion_restart_origins registry. The final requirement explicitly distinguishes authorized later roots from unexplained roots even after retry receipts are pruned; version/slot/NULL predecessor alone cannot supply that proof. Each certificate binds the new task, series, rule, owner, request, handled prior witness and activation cutoff through owned FKs, constrained insertion and immutable history. It survives receipt pruning and cascades with the account; no generic lineage framework or analytics subsystem is added. Linking the consumed predecessor remains rejected: it can collide with successor uniqueness and falsely describe an intentional restart as normal advancement.

Before implementation accepts this representation, audit unexplained existing later-version completion roots and contradictory metadata; abort rather than adopt or repair them. Receipts remain bounded acknowledgements, not an event log. Future pruning must retain idempotency within its approved window and stale-revision safety afterward; the narrow durable origin certificate is independent of those acknowledgements. No receipt pruning is implemented in the inspected recurrence migrations; the architecture's proposed seven-day retention remains later operational work. No retention job is added.

## 6. Proposed RPC and receipt contract

Use a separate name, preserving fixed Resume:

```text
resume_completion_recurring_series(
    p_series_id uuid,
    p_request_id uuid,
    p_expected_series_revision bigint,
    p_expected_head_id uuid,
    p_restart_date date,
    p_rule jsonb
) -> jsonb
```

All arguments are explicit. A requires the expected existing head ID and restart_date NULL. B requires expected_head_id NULL and a restart date. Revision must match before classification: a concurrent inactive completion must not silently turn a retain-head request into a restart. No task revision is required because existing tasks are never written and occurrence-only rescheduling must survive.

Canonical request: shared operation resume, completion-mode discriminator, series ID/revision, expected head ID, restart date and normalized rule. No caller activation timestamp, user ID, output UUID, template, state or privileged flag. Normalize null/numeric representations. Keep server effect metadata outside the compared input: applied rule/head IDs, retained/restarted result, cutoff, prior witness, created task ID and applied revision.

Response: operation/mode, series_id, applied rule_id/version, activation_at, applied_revision, applied_head_id, retained_head, created_task_id (NULL for A), affected_task_ids ([] for A, [new ID] for B), plus fresh current_rule_id, current_advancing_task_id, current_series_revision/current_state and refresh_required true. Return no stale whole-task snapshots. Acknowledging an existing head does not claim its row changed. The receipt's owned task FK can reference the applied head in either scenario; Auth deletion still cascades it.

Same-ID replay compares canonical input before state/head/clock-relative eligibility and returns original effect IDs with fresh metadata after later completion/edit/Pause/End. Changed parameters or collisions with other operations/fixed Resume fail. An originally valid restart date passing must not invalidate an already committed retry. Uncertain retry preserves every original argument; a fresh intent refreshes and uses a new request ID. After any separately approved receipt pruning, the old expected revision must prevent duplicate root creation.

Use the established error categories: 42501 for unauthenticated/foreign access, 40001 for stale revision or expected-head conflict, 23514 for ineligible state/mode, 22023 for invalid intent/reused-ID parameters, and 55000 with a diagnostic prefix for quarantine/inconsistent history. Preserve shared civil-date validation errors and unrelated database failures rather than catching and suppressing them.

## 7. Atomic transaction sequence

1. Verify request owner using request_owner, scalar shape and canonical definition. Acquire the existing account/request advisory transaction lock, then check receipts first. A replay performs no new writes.
2. Lock the owned series FOR UPDATE. Check revision **before classifying the head**, then Paused/completion mode, explicit expected-head intent, quarantine and closed history. Validate A/B evidence and restart date against an authoritative post-lock cutoff. Reject ambiguity/corruption.
3. Read head/witness after the series lock. Existing authorized lifecycle/reschedule operations take that lock too; do not grant task UPDATE just to SELECT FOR UPDATE. Ordinary content/order edits remain independent because no existing task is overwritten. Any additional task locks require series-first order and justified authority.
4. Insert max(version_no)+1 under that lock, generation_from cutoff, generation_until NULL. Leave all old windows, tasks and per-rule progress intact; no calendar catch-up.
5. Install the new current-rule pointer but keep Paused inside the transaction. B still has a NULL head while its restricted constructor inserts one root under this current rule; A retains its existing head and inserts nothing. Intermediate state never commits independently.
6. B copies the series template title/description/project; populate only selected Planned/Due, leaving the companion NULL. Reuse existing max(project_position)+1024 within owner/project and max(planned_position)+1024 within owner/effective-date conventions; never renumber existing rows. Run normal completion/update triggers.
7. Set Active, retained/new head, coordination revision +1, updated_at cutoff and next_work_at NULL for event-driven completion recurrence. A preserves last-generated cursor; B records new rule/slot 0 as last materialization. Preserve generation_progress, reconciled_through and quarantine. An unexpected existing slot/root is not automatically adopted as success for a fresh request.
8. Write the receipt. Rule, pointer, state, root, cursor and acknowledgement commit together. Injected error, FK failure, lock timeout, deadlock or serialization failure rolls back all effects. No autonomous helper, automatic retry or destructive rollback.

Use VOLATILE PL/pgSQL and separate post-lock statements for the established fresh-snapshot behavior. READ COMMITTED contenders re-read state; stronger isolation may raise 40001. Retain bounded installation/lock conventions and caller statement deadlines. Budget is one rule, zero/one task, one receipt. Classify by indexed owned series/slot metadata, never calendar-date enumeration. Resource-limited/inconclusive history checks must not truncate evidence or silently declare success. No worker scheduling changes follow from Resume.

## 8. Authorization recommendation

Create a dedicated recurrence_completion_resumer: NOLOGIN, NOINHERIT, NOSUPERUSER, NOBYPASSRLS, NOCREATEDB/NOCREATEROLE/NOREPLICATION. Do not give the general editor task insertion. Reusing the outcome executor would relax its successor-only restriction and add rule creation; the cross-account worker is inappropriate. A postgres-owned definer creation helper would unnecessarily broaden the trust boundary.

| Object | Proposed minimum authority |
| --- | --- |
| Schemas | USAGE public/recurrence_private; no permanent CREATE, managed Auth/Realtime grants or private Data API exposure. |
| Series | Owner-scoped SELECT for template/coordination; UPDATE only state, current_rule_id, advancing_task_id, generation_revision, last_generated_rule_id/index, next_work_at, updated_at. No INSERT/DELETE, mode or template editing. |
| Rules | Owner SELECT and minimal definition-column INSERT like existing editors, only after_completion/version > 1. No UPDATE/DELETE or generation_until reopening. |
| Existing tasks | Owner SELECT of head/lineage metadata and project/date/position columns needed by allocation. Derive the exact list from final SQL; no SELECT * or task title/description reads. No UPDATE/DELETE/TRUNCATE/REFERENCES/TRIGGER. |
| Restart tasks | Column INSERT only for server identity, copied template/project, selected date/order and required provenance; strict root policy/guard below. No completed or handled metadata. |
| Receipts | Owner SELECT/INSERT of bounded existing columns; no UPDATE/DELETE. |
| Quarantine/progress | SELECT only owned blocked-state fields; no diagnostic/progress/budget writes or worker entry EXECUTE. |
| Helpers | Explicit EXECUTE on request_owner and necessary pure validators/evaluator/boundary helpers plus private mutator; no generic SQL or task-write helper exposed. |

Add a distinct root INSERT RLS policy for this actor and an isolated INSERT branch in the **latest Phase 5 task guard**. Require owned Paused completion series with NULL head, new owned current completion rule/version > 1/open window, slot 0, NULL predecessor/handled marker/policy/expiries and normal Pending flags, with no other unhandled pending task in the series. Preserve existing boundary/ownership checks. Slot uniqueness prevents two roots under that rule even before final head installation. The public routine also checks structural eligibility before installing the new pointer; RLS is defense in depth, not a replacement for that check.

Do not add this actor to UPDATE/DELETE, conversion, successor or worker bypass branches. Identify it by trusted SQL current_user, never a client-set flag. Preserve every other actor's permissions and the terminal End guard. No API role gets SET/inherited membership.

Explicit helper EXECUTE candidates are request_owner(), normalize_completion_revision(jsonb), completion_successor_date(public.recurring_rule_versions,date,date), resolve_boundary(date,text), valid_timezone(text), valid_weekdays(smallint[]) and the new private mutator. Validate the final call graph and CHECK/trigger dependencies; omit any function not actually needed. No managed Auth grant or generalized creation helper is required.

Public wrapper: SECURITY DEFINER owned by this role, empty search_path, row_security on, UTC, bounded lock wait. Private mutator/validators/guard remain SECURITY INVOKER where appropriate. Use the proven temporary SET-only/non-inherited membership and schema CREATE for ownership transfer; revoke before COMMIT. Set restrictive helper defaults and explicitly revoke new EXECUTE from PUBLIC, anon, authenticated and service_role. Grant only required private calls to the actor. Audit effective column privileges and creator ADMIN-only membership without SET/inheritance. Real non-superuser Supabase installation is required; superuser fixture success is insufficient.

## 9. Required additive changes

One new migration, no historical edits: role, owned policies, closed public/private functions, the narrow permanent origin registry described in section 5, and an isolated root INSERT guard delta. No task/series columns are added. Abort unexpected collisions or inconsistent legacy data instead of repairing it in installation.

Reuse completion normalization/evaluation and outcome applicability unchanged. Compare the replacement guard against the final Phase 5 body and demonstrate only the authorized INSERT delta. Keep fixed Resume/completion-edit signatures, completed_at trigger, delete_project, worker budgets and API-only configuration unchanged. No extra states, activation flags, generic command framework, worker/RPC activation or frontend implementation.

## 10. Concurrency outcomes to establish

| Competitor | Resume first | Competitor first |
| --- | --- | --- |
| Resume | At most one new rule/root; distinct old-token request conflicts; same-ID replay identifies the same effect. | Symmetric; a fresh request cannot adopt another request's root. |
| Pause / End | Old token conflicts; fresh Pause can close the new window, fresh End stays terminal. | Paused no-op may preserve revision, allowing Resume afterward. End increments revision; stale Resume conflicts and fresh Resume rejects Ended. |
| Complete / Skip | Old outcome token conflicts; refreshed action advances under the resumed rule, including early completion. | Paused outcome handles the head without successor and increments revision. Original A request conflicts, with no restart row. A deliberate new B request after refresh needs a date. |
| Restore | Stale action conflicts; fresh restoration remains independent of retained/new head. | Revision advances, so stale Resume conflicts. A restored handled witness stays non-advancing alongside any intentional new root. |
| Reschedule | May succeed with unchanged series token after waiting; modifies only current dates. | Usually no series revision change; Resume preserves committed dates. Stronger isolation can still require retry. |
| Rule edit | Stale edit conflicts; refreshed Active edit may modify the future schedule against a valid head. | Completion editing is ineligible while Paused; it cannot install a competing rule. |
| Reconciliation | Healthy completion heads have no automatic generation work; no worker-created restart or rollback of Resume. | Same; fixed work elsewhere continues. Quarantine rejects Resume either way. Do not manufacture worker work merely to claim blocking. |
| Project deletion | Deletion clears assignments/template or fails atomically. | Resume copies cleared template into Inbox; child promotion remains. No stale supplied project can resurrect it. |
| Auth deletion | Deletion can wait at owner FK/series locks, then cascades the whole graph and receipt. | Missing owned series/FK/serialization failure aborts Resume; no resurrection. Intermediate FK schedules may deadlock; require full rollback, not deadlock freedom. |

Use independent connections and observed blockers/barriers, not sleeps. Capture an A request before a paused head completion race and assert zero roots after it loses. Test B versus re-completing an already-handled historical obligation: no duplicate successor and no promotion of history into head.

## 11. Verification matrix and final-installed-stack gate

Proposed disposable PostgreSQL 17.6/17.11 plus actual local Supabase tests, synthetic A/B and anonymous only. Committed grants stay closed; disposable-only activation is a separate test step.

| Case | Required observable result |
| --- | --- |
| A retained head | One new rule; same task count and byte-for-byte existing rows, windows/cursors preserved; Active now. |
| A future/overdue head, early/late Complete | Persisted completed_at in new zone determines successor, never nominal/activation/client date. |
| A cross-version pending head | Preserve previously prospective affinity by default; explicit compatible change works; no historical anchor mutation. |
| B inactive Complete/Skip/exhaustion | New UUID/rule/slot-0 root, NULL predecessor, valid head, original markers retained; no paused-gap chain. |
| Active exhaustion | Direct Resume denies; explicit Pause then approved B succeeds with valid evidence. |
| Restored witness/history | Handled Pending tasks remain independent; re-completion cannot advance twice or affect new head. |
| Root constructor | Deny raw roots by API/outcome/worker actors; deny malformed or extra roots even under the dedicated actor. Root/normal successor remain distinguishable. |
| Activation vs nominal date | True nominal availability retained for a future root while rule starts now; early completion works without bypass. Include post-lock cutoff vs statement timestamp. Restart date-policy assertions await review below. |
| Calendar | Every N day/week/month/year, Jan 31 clamp/recovery, leap recovery, timezone/DST, Apia missing-date atomic failure; no weekday patterns or mode switch. |
| Planned/Due/end | Only selected field on new root; A companion dates retained. Inclusive last date allowed, after-end restart rejected; exhaustion creates no phantom. |
| Inconsistent history | Missing/foreign/terminal/handled pointer, NULL pointer with unhandled Pending, cursor/witness mismatch, successor contradiction or unclosed history all fail unchanged. |
| Quarantine / End | Marker/cursor preserved; terminal guard rejects privileged reactivation too. |
| Idempotency | Original effect plus fresh metadata after later actions; changed date/head/rule/series denied. Same-ID concurrency one root/receipt, distinct stale IDs conflict; any future pruning cannot enable old-token duplication. |
| Races | Both orders from section 10 at all three isolation levels where meaningful; observed waits and honest nonblocking/no-op cases. Independently audit committed roots/slots/heads/lineage after each schedule. |
| Failures | Inject after rule, intermediate pointer, root, final state/cursor and before receipt. Full rollback and safe same-ID retry; add FK/lock timeout, real serialization and controlled deadlock where feasible. |
| Security | Real A token success; B/anonymous/table/helper denial. No helper SET/inheritance or editor task DML. Service-role writes still encounter guards. Restrictive defaults and non-superuser ownership transfer. |
| Project/Auth cleanup | Both orders, Inbox root, child promotion, no dangling FKs/receipts, unrelated account retained. |
| Legacy | One-off CRUD/completed_at, fixed and completion outcomes/edits, Pause/End, fixed Resume, closed-window catch-up, ordering and immutable lineage unchanged. |

**Require a consolidated pass against the fully installed stack.** Keep prefix harnesses for historical reproductions but do not count their pre-candidate assertions as final-guard regressions. Install the whole selected chain once as non-superuser postgres, excluding deferred #75, and run reused legacy contracts plus A/B against that schema. Separate installation-progress expectations (old role privilege sets, for example) from final-contract assertions. Do not reinstall an old migration over the final guard to reuse a test. Reuse fixture/case functions where practical, without introducing a testing framework. Record prefix, final-stack and native counts/skips separately.

Extend the existing [native harness](../../scripts/test-recurring-conversion-supabase.mjs) with a completion-Resume mode installing exact full-chain bytes before all API cases. Use real GoTrue sessions, PostgREST schema reload/authoritative reads, closed-grant assertions before disposable activation, A/B/anonymous clients and owned-stack cleanup. No hosted tests/accounts, cron, Realtime or frontend activation. Backend acceptance cannot certify browser/device UX.

## 12. Resolved policy and Phase 6B4B sequence

Immediate activation and the two preservation/early-completion scenarios are **owner-approved for the initial implementation**, deliberately provisional for later practical usability reassessment. Root representation, dedicated role, expected-head parameter, structural classification and Paused-only workflow were technical recommendations in the 6B4A review. Phase 6B4B implements them with the durable-origin refinement documented above; local verification is separate from product usability and hosted deployment approval.

**Resolved in the Phase 6B4B assignment:** newly created restart occurrences must be today/future in the chosen timezone at the post-lock cutoff. Immediate activation and this date restriction remain provisional for usability reassessment. Future scheduled reactivation, other restart UX and independent restart analytics can safely wait.

After review:

1. Apply the approved date policy and reviewed eligibility/provenance/authority; define deterministic A/B/corruption fixtures first.
2. Add one migration with dedicated actor, strict root constructor and closed RPCs; preserve historical files and guard branches. Rehearse native non-superuser ownership transfer.
3. Implement receipt replay, series-first A flow and affinity validation, then explicit B root/final pointers. No task rewriting or catch-up loop.
4. Run injected failures, meaningful independent-transaction races, consolidated final-stack regressions on both PostgreSQL versions and native acceptance. Independently review effective grants, guard delta, counts and cleanup.
5. Commit a focused implementation/report for review. Hosted installation, RPC/UI/job activation need separate authorization; production remains API-only and Broadcast deferred.

Phase 6B4A performed documentation/source review and link/diff checks only. Phase 6B4B implementation and actual local test results are recorded separately in its verification report. Independent database/security review is required before deployment. This design does not authorize the next phase.
