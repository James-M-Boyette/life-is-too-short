# Recurring tasks — proposed architecture

Design only, December 2, 2026, source baseline `a230908`. No SQL migration, application change, job installation or hosted inspection is included. Product semantics and decisions D1–D3 are in the [UX specification](recurring-tasks-spec.md); ordered work is in the [plan](recurring-tasks-implementation-plan.md).

## Existing contracts inspected

- [Task](../../src/app/features/tasks/models/tasks.model.ts) has stable UUID identity, independent planned/due dates, two numeric ordering fields, `is_done`, status and nullable `completed_at`.
- [TasksStore](../../src/app/features/tasks/state/tasks.store.ts) owns persistence and optimism; per-task queues, creation promises/IDs, revisions/tombstones, session generations and latest-request ownership protect overlapping work. Complete ID-paginated snapshots apply atomically; foreground/background reads have 30-second deadlines.
- [TasksPage](../../src/app/features/tasks/pages/tasks.page.ts) owns route filtering, grouping, scheduling overlays and action feedback. Today is not simply “all due today”; [date utilities](../../src/app/features/tasks/utils/task-scheduling.util.ts) preserve planned-date precedence and overdue due warnings.
- [TaskCreate](../../src/app/features/tasks/components/task-create/task-create.component.ts) emits a simple create payload. [TaskScheduler](../../src/app/features/tasks/components/task-scheduler/task-scheduler.component.ts) emits occurrence date intentions. Neither should persist recurrence independently.
- The [completion trigger](../../supabase/migrations/20261202000000_add_task_completed_at.sql) owns completion timestamps and leaves legacy values unknown. [delete_project](../../supabase/migrations/20261008015654_add_delete_project_function.sql) promotes children and moves tasks to Inbox. [Least privileges](../../supabase/migrations/20261109040000_restrict_application_privileges.sql) prohibit broad API table powers and revoke default function execution.

Source contains `completed_at` and the merged icon work. Hosted completion-migration state is not established by this review. Production remains API-only; deferred Broadcast #75 must not become a prerequisite.

## Recommendation and alternatives

Use **materialized occurrences as existing tasks**, plus new `recurring_series` and immutable `recurring_rule_versions` tables. Treat projections as read-model values, not task rows. A small private request-receipt table supplies bounded idempotency; it is not a general event bus or event-sourcing system.

| Model | Benefit | Cost / decision |
| --- | --- | --- |
| Reuse one task row for the whole series | Minimal UI changes. | Overwrites identity/history on each completion; reject. |
| Independent occurrence table containing all task content | Strong conceptual separation. | Duplicates CRUD, ordering, completion and project flows; disproportionate initially. |
| Separate occurrence ledger plus task rows | Can keep historical metadata compact. | Adds one-to-one lifecycle consistency, joined read contracts and deletion complications; defer unless measured archive volume justifies it. |
| Tasks as materialized occurrences + versioned schedules + virtual projections | Reuses current cards, completion dates, owner/project checks and queues; conversion preserves task UUID. | Requires explicit recurring lifecycle guards, archived-outcome filtering and growth limits. Recommended. |

This choice does not make a scheduled slot's identity equal to its current date. Moving a task never changes its slot key. Different versions may legitimately have tasks on the same date.

## Concrete proposed schema

**Phase 2 implementation, December 3, 2026:** the [additive schema](../../supabase/migrations/20261203000000_add_recurring_task_schema.sql) is implemented for local review. See [actual choices, security boundary and tests](../verification/recurring-tasks-schema.md). The tables below remain the broader design reference; the implementation report takes precedence for this inactive foundation. No recurrence API, worker or hosted installation is enabled.

The [Phase 1 evaluator](../verification/recurring-tasks-date-engine.md) now implements the accepted date contracts without persistence. Its immutable boundaries are **calendar date plus IANA timezone**, not resolved instants. Later SQL must independently implement and verify these contracts; TypeScript cannot run inside PostgreSQL. Completion-based skip lineage must retain the calendar anchor so a February clamp can return to March 31. Proposed schema details and numeric beta limits below remain subject to the persistence review.

Names/types below are implementation contracts for review, not executable DDL. UUIDs use existing generation facilities; do not assume an additional extension is installed. Dates are calendar values; instants are `timestamptz`.

### `public.recurring_series`

| Column | Contract |
| --- | --- |
| `id uuid PRIMARY KEY`, `user_id uuid NOT NULL` | Stable series identity; owner references `auth.users` with account-delete cleanup. Add UNIQUE(id,user_id) for owner-composite FKs. |
| `state text NOT NULL` | CHECK active/paused/ended; lifecycle, not task outcome. |
| `mode text NOT NULL` | CHECK fixed/after_completion; initially fixed for this series after conversion, per proposed mode-edit deferral. |
| `current_rule_id uuid` | Composite owned FK to a version in this same series; deferred during initial creation. |
| `template_title text`, `template_description text`, `template_project_id uuid NULL` | Defaults copied on conversion, not live links to an occurrence's editable text. Nonblank title required. |
| `generation_revision bigint NOT NULL` | Nonnegative server counter advanced on every serialized series state/generation operation. |
| `last_generated_rule_id uuid`, `last_generated_index bigint`, `reconciled_through timestamptz` | Server-owned durable cursor; never advance past an unrecorded required slot. |
| `advancing_task_id uuid NULL` | Current after-completion head; owned same-series FK/constraint, never arbitrary client-selected cross-series task. |
| `next_work_at timestamptz NULL`, `created_at`, `updated_at` | Worker scheduling hint and audit timestamps. Hint is repairable, not sole correctness evidence. |

The template project uses the existing owner-composite project key and `ON DELETE SET NULL (template_project_id)`, retaining the nonnull owner. The current project-deletion RPC's task reassignment remains unchanged; deleting a project also clears the future default through this FK. Test this with the actual PostgreSQL/Supabase role fixture before accepting DDL.

Indexes: PK/owner-composite unique keys; `(user_id,state)` for scoped series reads; a partial `(next_work_at,id)` index on active series for bounded worker selection. No per-frequency or speculative search indexes.

### `public.recurring_rule_versions`

| Column | Contract |
| --- | --- |
| `id uuid PRIMARY KEY`, `user_id`, `series_id` | Owned composite FK to series. UNIQUE(id,series_id,user_id); UNIQUE(series_id,version_no). |
| `version_no integer`, `definition_version smallint` | Positive server sequence and evaluator contract version, initially 1. |
| `frequency text`, `interval integer` | CHECK day/week/month/year; interval proposed 1–365, with no sub-day recurrence. |
| `weekdays smallint[] NULL` | Fixed weekly rules only; unique sorted ISO weekdays 1–7, nonempty when supplied. Single-day weekly default derives from anchor. |
| `anchor_date date`, `end_date date NULL` | Retain original day/month for clamping; end >= anchor. End inclusive by nominal date. |
| `date_field text` | CHECK planned_date/due_date; no automatic equivalence or companion offsets. |
| `timezone text` | Validated IANA zone identifier; validated against PostgreSQL's installed zone catalog, not a fixed UTC offset. |
| `unfinished_policy text NULL`, `calendar_policy text` | Fixed: replace/keep; after-completion: policy NULL. Proposed calendar policy clamp; no hidden RRULE interpretation. |
| `generation_from timestamptz`, `generation_until timestamptz NULL`, `created_at` | Generation window; closure allowed exactly once, schedule fields otherwise immutable. |

Changing dates/frequency/interval/weekdays/timezone/policy creates a new row and atomically moves the series pointer. Close the prior generation window, not its historical rule definition. New fixed slots must start after the cutover instant; the imported conversion occurrence is an explicit bootstrap exception. Do not rely on calendar-date uniqueness across versions.

### Existing `public.tasks` additions

All recurrence fields are NULL on ordinary tasks; do not infer a series or backfill historical one-off tasks.

| Columns | Contract |
| --- | --- |
| `recurring_series_id uuid NULL`, `recurrence_rule_id uuid NULL`, `recurrence_index bigint NULL` | Owner-composite FKs to the same series/version; nonnegative slot index. UNIQUE(series,rule,index) WHERE series IS NOT NULL supplies natural idempotency. |
| `original_scheduled_date date NULL`, `original_available_at timestamptz NULL` | Immutable slot provenance, including the zone-resolved activation instant. Current planned/due fields remain separately editable. |
| `original_expires_on date NULL`, `original_expires_at timestamptz NULL` | Frozen next-slot boundary of the originating fixed rule, even if a later edit closes that generation window. NULL for Keep/after-completion/final unbounded slot. |
| `recurrence_policy text NULL`, `keep_outstanding_override boolean NULL` | Policy snapshot plus explicit occurrence-only override, subject to D3 approval. Original expiry is retained when overridden. |
| `recurrence_outcome text NULL` | CHECK pending/completed/missed/skipped for linked tasks. Upcoming/overdue are derived. |
| `outcome_effective_at timestamptz NULL`, `outcome_recorded_at timestamptz NULL` | Completion uses authoritative `completed_at`; missed uses frozen expiry as effective time and actual reconciliation time as recorded time; skip uses server action time. |
| `recurrence_revision bigint NULL` | Positive server-owned row revision on linked tasks; increments for any linked-task update, including content/project edits. |
| `generated_from_task_id uuid NULL` | Completion/skip advancement lineage; partial UNIQUE on nonnull values ensures at most one successor per advancing occurrence. |

Add UNIQUE(id,user_id) and UNIQUE(id,recurring_series_id,user_id) to tasks for owned lineage/head references. The latter supports FK `(generated_from_task_id,recurring_series_id,user_id)` to the same three task columns; forbid self-lineage. The series head FK `(advancing_task_id,id,user_id)` references that same owned-series task key. The current-rule FK `(current_rule_id,id,user_id)` references the owned-series version key. Use deferred constraints only where creation needs to establish both sides within one transaction; do not leave dangling committed heads.

CHECK constraints require either all one-off recurrence metadata to be NULL or all mandatory linked metadata to be populated. For linked rows, `is_done` must equal `(recurrence_outcome = 'completed')`; completed requires status done and nonnull `completed_at`, other outcomes require false/null. Pending status is todo/in_progress/waiting/deferred; missed/skipped use cancelled as a compatibility value while their explicit outcome distinguishes them. UI eligibility must never depend on cancelled alone.

Database guards make identity/origin/expiry/lineage immutable, and reserve lifecycle/metadata writes for trusted recurrence operations. No client-supplied “trusted mutation” GUC or editable user metadata authorizes a bypass. Old direct is_done writes/deletes against linked tasks fail clearly; one-off operations retain existing permissions and behavior.

Initial indexes beyond the necessary unique/FK keys: `(user_id,recurring_series_id,recurrence_outcome,original_scheduled_date)` for owned catch-up/series tasks; partial `(original_expires_at,id)` for pending Replace rows without override. Measure before adding more. Existing project/planned numeric ordering fields retain their meaning; new occurrences append using current position conventions without renumbering existing tasks.

### `recurrence_private.action_receipts`

Private, non-Data-API table: PK `(user_id,request_id uuid)`, operation, owned series/task IDs, bounded canonical request JSON, applied series revision, affected IDs and creation time. Reject a reused ID with different parameters. Store acknowledgements/identities rather than stale whole-task snapshots. Proposed seven-day retention is an operational parameter, not indefinite event history.

Independent row revisions, unique slot/lineage constraints and terminal-state checks still prevent duplicate effects after receipt pruning. A very old retry with a mismatched expected revision returns a conflict instead of becoming a new action. Do not extend this into a generic mutation queue.

The Phase 2 table enforces owner FKs, request-ID uniqueness and bounded payload storage only. Canonical request comparison, revision-aware retries and retention enforcement belong to the later inaccessible lifecycle routines; storage alone does not implement idempotent execution.

## Atomic operations and concurrency

Public RPCs derive the owner from `auth.uid()`; none accepts a privileged owner ID from a browser. Proposed operations:

| Operation | Transactional effects |
| --- | --- |
| `convert_task_to_recurring` | Lock owned existing task; verify incomplete/one-off and expected updated-at state; create series/version, attach metadata to the same task ID, establish cursor/head and receipt. Any failure leaves it ordinary. |
| `ensure_recurring_occurrence` | Validate owned current projection/window, lock series, re-evaluate slot and insert-or-return the unique task. Materialize selected slot without skipping necessary earlier history. |
| `complete_recurring_occurrence` | Reconcile expired work, verify pending/expected revisions, update completion through the existing trigger, advance the after-completion head once if active, return affected IDs/current rows. Fixed completion does not add an off-schedule slot. |
| `skip_recurring_occurrence` | Record Skipped with is_done false/completed_at NULL; advance a completion head from its original nominal date once. |
| `reschedule_recurring_occurrence` / `restore_recurring_occurrence` | Apply D3's explicit override while preserving origin and existing lineage; restore clears completed_at through the current trigger. |
| `revise_recurring_rule` / pause / end / resume | Expected series revision; close generation window/create version as appropriate, preserve all persisted tasks and frozen boundaries. |
| Owned reconciliation RPC / private worker routine | Same bounded evaluator/slot logic; mark expired pending Replace rows Missed and generate due slots atomically with cursor updates. |

For existing series operations, lock the series row first, then affected task rows in stable ID order; perform an actual series revision UPDATE. Two devices completing one head then serialize: the first commits one successor, the second re-reads terminal state/receipt and returns an already-applied result or conflict. Two edits based on one series revision cannot both overwrite the active rule pointer.

A conversion discovers a not-yet-existing series by locking the original task first. If it discovers the task already converted, abort/retry through the existing series path rather than acquiring a series lock while holding a task lock in reverse order. Conversion must physically update the task's marker, so an old concurrent direct task UPDATE sees the new classification or encounters a serialization conflict.

Use READ COMMITTED row-write serialization as the primary contract. REPEATABLE READ/SERIALIZABLE can raise serialization failures; deadlocks can also occur with project deletion/foreign-key locking. Those failures roll back the complete transaction and require a bounded retry with the same request ID after state inspection. Do not claim deadlock freedom. Prove committed invariants with independent connections at all three isolation levels before release. PostgreSQL's [locking](https://www.postgresql.org/docs/17/explicit-locking.html) and [transaction isolation](https://www.postgresql.org/docs/17/sql-set-transaction.html) document these mechanisms and retry conditions.

After locking, use a server cutoff for expiry checks; expired Replace work cannot be completed as though reconciliation had not happened. At the exact expiry boundary, expiry wins. Completion-based advancement always reads the timestamp actually returned by the current completion trigger, which uses statement_timestamp, not commit time or the browser's estimate.

Unknown network outcome is not a failed transaction proof. Retrying with the same request ID checks the receipt before rejecting an obsolete expected revision. Return the original effect acknowledgement plus current canonical state/revisions, or require a fresh read; never replay an old response snapshot over newer state. No automatic unbounded write retry.

## Security and deletion interactions

Enable owner-scoped SELECT RLS on series/rules/tasks. Authenticated users receive SELECT on the new public tables and explicit EXECUTE on approved RPCs, not direct series/rule DML. Anonymous receives no access. Keep the existing one-off task CRUD privileges, with database guards rejecting linked lifecycle/identity bypasses and physical linked-task deletion.

Recommend one dedicated NOLOGIN, NOBYPASSRLS recurrence executor owning hardened SECURITY DEFINER entry functions. Grant only necessary task/new-table columns and explicit RLS access for that trusted executor. Every public entry checks auth.uid, ownership and expected revisions; the worker-only private entry has no API EXECUTE. Schema-qualified SQL, empty search_path, no dynamic SQL and no API-role membership/SET/inherited helper rights are mandatory. A function owner can access rows through explicit trusted-role policies; NOBYPASSRLS alone is not an authorization proof. PostgreSQL [RLS](https://www.postgresql.org/docs/17/ddl-rowsecurity.html) supplements grants and does not constrain table owners by default.

Reuse the reviewed non-superuser role-ownership installation pattern rather than permanently elevating postgres or API roles. #71's function defaults cover the postgres creator, not automatically a newly introduced helper creator. Explicitly revoke PUBLIC/anon/API execution from every new function, establish restrictive helper defaults, and grant only intended authenticated RPC entry points when ready. The approved Cron principal gets private-schema USAGE and EXECUTE on the worker entry only, not SET/inherited executor rights. Database guards can identify the executor by trusted SQL current_user under an invoker guard, never by a client-set session flag. Independently test SECURITY DEFINER trigger/function interactions and all direct API bypasses.

The existing project RPC must still promote children and move all assigned task rows to Inbox, including archived occurrences. The series-template project FK clears future defaults. This is a real FK/deletion-race dependency, not permission to change deletion semantics. Test either transaction winning and complete rollback on deadlock. Account deletion needs tested complete owner-data cleanup, including helper guards and receipts; do not retain a history row with a dangling owner or break the existing Auth cascade.

## Frozen boundaries, reconciliation and limits

Persist an occurrence's next nominal date/activation instant when issuing it, using its originating definition and zone. A later version changes neither value. A manual override changes effective rollover eligibility, not original history. Old-rule closure stops uncreated future slots; it does not delete persisted rows or extend their obligations to a new rule's next date.

The evaluator addresses slots by `(series_id,rule_id,index)` and can jump to a date range without iterating from the start of time. No history is generated before the series/window existed. If the app was closed for a week, reconciliation records each elapsed Replace slot as Missed, each kept slot as pending, and the current slot as actionable, preserving identities. Completion-based recurrence has no automatic missed-chain expansion.

Use a bounded PostgreSQL job for closed-app work, plus an owner-scoped catch-up call on resume or explicit retry. Supabase documents [Cron](https://supabase.com/docs/guides/cron) backed by pg_cron; availability, execution role and installation authority remain deployment prerequisites, not verified hosted facts. Do not schedule HTTP requests containing service-role keys or put secrets in job definitions.

The worker has two bounded candidate sources: active-series generation work and expired pending Replace occurrences across **all** series states/versions. Paused/ended series and retired versions can still have frozen expiries to reconcile. Select candidate series IDs first, then lock each series before its tasks; do not lock expiry task rows first and reverse the normal order. A partial active-series index alone cannot supply this second work source.

Proposed beta budgets: 50 active series/account, intervals >=1 day, 100 required slots/transaction, 1,000 slots/job run, 90-day coherent metadata/read horizon and a 500-result evaluator safeguard. The current Today/Upcoming UI evaluates only the three visible civil dates (today through today+2); it still reads the full 90-day bounded slot/history metadata needed for archived-slot deduplication and materialization. Expanding the visible UI horizon requires remeasuring the projection budget rather than treating the 500-result cap as an account-wide allowance. These are reviewable safeguards, not previously agreed product limits. A worker selects due series with bounded SKIP LOCKED work and reschedules unfinished catch-up; it does not silently advance its cursor beyond recorded slots. A user action encountering a huge backlog returns catch-up-needed rather than doing unbounded work in its transaction.

Per-batch limits do not bound lifetime history. Daily retained records necessarily grow; monitor task count, read bytes, worker duration and storage. If a hard account storage limit is later needed, report a resource-limited state and preserve the cursor/history; do not silently label missing rows completed or skip historical dates. Keep-outstanding growth must remain visible, not be converted into Replace to save space.

Logical expiry is the frozen instant; stored Missed may be recorded later if the job is delayed. Reads/UI must distinguish catching-up state from reconciled history, and every outcome RPC rechecks expiry. Do not promise millisecond rollover or rely on a browser timer as authority. The unchanged CalendarClockService remains a UI clock, not the recurrence scheduler.

## Projection, data access and TasksStore integration

Project fixed dates only inside a version's valid generation window and the requested bounded horizon. Use a distinct DTO key such as `projection:<series>:<rule>:<index>`; do not cast it into Task.id or let it enter an existing queue/CDK drop list. The server checks the same slot and returns the persisted task UUID; conversion's bootstrap row keeps its preexisting UUID. Client-generated UUIDs may be proposed for new materialization, but the unique slot key decides the canonical winner under concurrency.

Materializing a future slot out of order must not advance the ordinary reconciliation cursor past earlier unprocessed slots. Insert that exceptional future row by its natural slot key; later sequential generation encounters it and preserves its outcome instead of creating another row. Generation-window validation distinguishes the imported initial occurrence from automatic future slots, not an exception to weekday validity.

Deduplicate materialized tasks and projections by slot identity, including tasks rescheduled out of that displayed date range. Fetch bounded materialized slot keys for the horizon as well as visible tasks, so a moved occurrence does not reappear as a second projection at its original date. Persisted rows take precedence; different rule versions are not collapsed merely because dates match.

After-completion descendants beyond the pending head are not definite. A conditional preview cannot be materialized/completed as a real obligation before its predecessor resolves; omit them from initial actionable Upcoming columns. Fixed future tasks may be materialized early and completed early; their frozen dates remain calendar-anchored.

Archive Missed/Skipped rows from ordinary open/completed selectors. Keep them queryable through a bounded owner history contract without adding a history UI now. Avoid retrieving all missed/skipped bodies every 120 seconds: extend the complete paginated task working-set query with an explicit eligibility filter, retaining all active and completed rows and all current pagination/ownership guarantees. This is a declared read-contract change requiring regression tests, not silent truncation of the account snapshot. One-off behavior and Completed Today/Earlier scope remain intact.

Series/rule snapshots and projection metadata must also be complete within explicit bounds. Read current generation_revision with the snapshot and recheck it before accepting projections if any component changed; do not merge partial pages or mix version metadata with an older task list. Materialized task state wins over predictions. A retryable inconsistent read preserves the previous coherent presentation. This is recurrence-generation validation, not a claim of a transactionally consistent snapshot of every unrelated one-off update across multiple HTTP reads.

Keep persistence in TasksStore. Add focused series/rule signals scoped to the current account and a pure projection/date utility; do not extract the existing store or add another global store for this feature. TaskRow emits intentions; a presentational Repeat editor owns its draft; TasksPage owns the dialog context and calls store operations. TaskCreate and AppShell's create flow remain unchanged.

Within the existing per-task mutation queue, route linked completion/restoration/skip/scheduling through the recurrence RPC instead of raw writes. Optimistically update only the initiating task's existing fields; do not optimistically manufacture successors or mark other tasks missed. Multi-row responses protect/advance revisions for all returned/removed IDs, preserve local writes on other tasks and request one authoritative catch-up where necessary. A per-series in-flight operation guard can prevent competing local confirmations; server serialization remains authoritative across devices.

RPC responses include affected task IDs/current row revisions, current series revision and whether more catch-up is needed. Server-created successor UUIDs may already have arrived through a refresh; merge by identity/slot rather than append. Do not treat an omitted ID in a bounded response as global deletion. A terminal archived row removed from the working set needs a local revision/tombstone so an older refresh cannot resurrect it.

Session generations/direct owner checks cover requests, returned task sets, series/rule reads and projection keys. On account switch clear all recurrence UI/store state; an obsolete remote action may commit but must never update the new account. Rejected Promises remain caught at smart boundaries. Existing read deadlines do not become mutation timeouts or proof that a timed-out write rolled back.

API-only transport and the existing 120-second visible/online interval remain. The owner catch-up RPC is a deliberate idempotent domain operation, separate from abortable Data API snapshot reads; cancellation of a read cannot cancel its already-started transaction. Coalesce owner catch-up with the server worker, bound its work/retries, and do not install another reconnect loop or activate Broadcast #75.

Never make existing snapshot recovery wait indefinitely on an owner catch-up HTTP request. Apply server lock/statement work limits and let ordinary reads continue if that request is pending/uncertain; the database worker remains independent. Reuse its request ID for an explicit retry, and do not turn a transport watchdog into evidence of rollback or automatic repeated write attempts.

## Date/time contract

Use calendar arithmetic on DATE for every-N units, anchored month/year calculation and selected-weekday enumeration. Convert activation/expiry boundaries through the immutable rule timezone. Never add 86,400 seconds to implement “tomorrow” across DST. Validate/clamp before constructing dates; PostgreSQL and TypeScript must share golden expected cases, not independent accidental library behavior.

Store both original local dates and resolved instants so later timezone-database updates or series edits do not rewrite already-issued boundaries. Define nonexistent/ambiguous local-midnight handling explicitly in the evaluator, using tested PostgreSQL zone conversion as authority; entire skipped civil dates must not create duplicate activation/slot identities. Include a skipped-date zone fixture in the date-engine review before promising arbitrary-zone compatibility. PostgreSQL's [date/time reference](https://www.postgresql.org/docs/17/functions-datetime.html) explains the distinction between calendar dates, intervals and timezone conversion.

Travel does not silently change a series timezone. An explicit zone edit creates a prospective version. Task Planned/Due DATE values still display as all-day dates under existing UI rules; completion grouping still uses the viewer's local date. A completion's recurrence base instead uses persisted completed_at in the series timezone. Show the series zone in its summary when these contexts differ.

## External reference boundaries

The proposed clamping policy differs from [RFC 5545 invalid-date omission](https://www.rfc-editor.org/rfc/rfc5545.html#section-3.3.10). We are specifying a limited product rule model, not claiming full iCalendar interoperability. Future import/export must map policies explicitly. No recurrence library has been selected or installed in this design task.

PostgreSQL/Supabase references establish available mechanisms, not that this proposed schema, role setup, job or concurrent schedule has been verified. Independent database/security review and disposable full-stack tests precede any hosted approval.
