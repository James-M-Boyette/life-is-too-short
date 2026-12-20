# Task priorities — Phase 1 MVP

**Status:** Implemented on `codex/task-priorities` for independent review; not merged or enabled in production.

## Product contract

- Each owner has server-provisioned High, Normal, and Low definitions. Normal is the default for newly inserted ordinary tasks.
- Existing tasks and recurring series stay unassigned. `priority_id = NULL` means No priority and is distinct from an explicit Normal assignment.
- Users can assign, change, or clear one task's priority through the existing More actions menu. The compact task-row indicator shows an assigned priority.
- Priority sorting is opt-in and applies only inside each current task list/date group. Smaller `sort_order` comes first; unassigned tasks use the active Normal rank, and existing order is stable among ties.
- Priority remains independent of planned date, due date, completion, and manual ordering. The initial sort preference is page-local and is not persisted.
- Conversion copies the source task's priority, including NULL, to the series template. Newly generated task rows inherit the template. An explicit change to a linked occurrence records an occurrence-local override and does not update the series template or other occurrences.
- The existing recurrence evaluator reads template priority as projection metadata. Projection is not converted to a persisted task until exact-slot materialization succeeds.

## Data and access

The additive migration `20261217000000_add_task_priorities.sql` creates an owner-scoped catalog with same-owner composite foreign keys, immutable client-visible definitions, authenticated owner SELECT under RLS, and server-side seeding for current and future Auth users. Authenticated clients retain the existing task table write path for `priority_id`; the database validates ownership and controls `priority_overridden`. No priority catalog write grants or privileged client RPCs are introduced.

An ordinary INSERT with no priority receives the active Normal definition. A recurring INSERT uses its owned series template instead, including NULL. Existing rows are not backfilled with a priority. The conversion trigger copies the linked source task value to the newly associated series. A linked-task priority change sets `priority_overridden` according to the actual value change. The migration is additive and is not applied to hosted Supabase by this assignment.

## Explicit non-goals

No priority creation, editing, archiving, deletion, onboarding, generalized styles, filters, custom fields, persistent sort preference, or series-wide priority edit is included. Series template changes and historical occurrence changes remain governed by existing recurrence lifecycle operations.

See [Phase 1 verification](../verification/task-priorities-phase-1.md), [backup coverage](../operations/backup-and-recovery.md), and [production deployment runbook](../operations/recurring-tasks-production-deployment.md).
