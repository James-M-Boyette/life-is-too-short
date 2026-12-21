# Task priorities — Product specification

**Status:** Phase 1 is merged and in private use. Phase 2 customization is implemented on `codex/task-priority-customization` and awaits independent review; no Phase 2 migration has been applied to hosted Supabase.

## Shared product contract

- Each owner has stable priority UUIDs, names, relative order, text/background colors, optional curated Tabler icon, one active default, and an automatic-assignment preference.
- `priority_id = NULL` means No priority and remains distinct from an explicitly assigned default.
- Priority remains independent of planned dates, due dates, completion, and manual ordering. Optional priority sorting applies only inside existing list/date groups and preserves stable order for equal priorities.
- Conversion copies the source task priority, including NULL, into the series template. Generated, materialized, resumed, and projected occurrences inherit the series template. An occurrence-local change does not rewrite the series or other occurrences.
- Customization and automatic-assignment changes never rewrite task assignments, series templates, or occurrence overrides.

## Phase 1 — priority use

The additive `20261217000000_add_task_priorities.sql` migration provisions High, Normal, and Low for existing and future Auth users. Normal is initially the default for newly inserted ordinary tasks. Existing tasks and series remain unassigned. Same-owner references are enforced by composite foreign keys, and clients can read their own catalog under RLS but cannot write catalog definitions.

Owners can assign, change, or clear an individual persisted task priority through its existing task menu. Assigned priorities appear as compact indicators. Projected occurrences show inherited metadata without being cast into persisted tasks or gaining mutation capabilities.

## Phase 2 — customization and direct selection

The additive `20261220000000_customize_task_priorities.sql` migration adds a durable owner preference, enabled by default, and revision-checked `read_task_priority_settings` / `save_task_priority_settings` RPCs. The read RPC returns the catalog, preference and revision in one PostgreSQL snapshot. The save RPC updates only existing owner-defined priorities. It validates the complete catalog, stable IDs, unique names/order, curated icon, six-digit hexadecimal colors, exactly one active default, and the revision captured when the editor opened. WCAG AA contrast is calculated and shown as an advisory warning; it does not block saving. Direct catalog/preference writes remain closed. A per-user preference row lock serializes concurrent saves; an old editor draft is rejected with PostgREST's `PT409` / HTTP 409 Conflict instead of silently adopting a newer revision. This avoids using `40001` for an application conflict, which PostgREST 14 treats as a transient serialization failure. Genuine PostgreSQL serialization failures are not rewritten. Future Auth-user catalog seeding uses an existence check compatible with the newly deferrable name/order constraints and does not re-seed existing catalogs.

Settings exposes ordered definitions, drag and accessible button reordering, appearance editing, icon selection, a live preview, default designation, and **Automatically assign default priority**. When disabled, ordinary task inserts are unassigned; when enabled, the database selects the current default. The client does not send a cached default ID as authority. Recurring inserts continue inheriting the template, including NULL, regardless of this ordinary-task preference.

An assigned persisted-task badge opens a contextual priority picker with the configured catalog, selected checkmark, and No priority clearing option. Materialized occurrence edits remain occurrence-local. Projected occurrences and series templates do not gain priority editing.

The `priority-customized` backup schema mode represents the 24-migration state (8 predecessors + 14 recurrence + the Phase 1 priority migration + this customization migration) and includes `public.task_priorities` and `public.task_priority_preferences`. It remains separate from the historical 22-file recurrence acceptance manifest and the established 23-migration `priority-installed` mode.

## Non-goals

No priority creation, deletion, archiving, onboarding, generalized personalization, persistent priority-sort preference, series-wide priority edit, recurring ordering, or priority editing for projections is included.

See [Phase 1 verification](../verification/task-priorities-phase-1.md), [Phase 2 verification](../verification/task-priorities-phase-2.md), [backup coverage](../operations/backup-and-recovery.md), and [production deployment runbook](../operations/recurring-tasks-production-deployment.md).
