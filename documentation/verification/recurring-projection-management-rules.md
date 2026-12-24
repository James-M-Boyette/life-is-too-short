# Recurrence projection validation — management-only current rules

**Status, December 24, 2026:** focused frontend correction on `codex/recurring-projection-management-rules`, synchronized with updated `main` at `19afba2` after PR #160. This work is not merged or deployed. No database changes or hosted access occurred.

## Finding and correction

The working-set RPC includes rules for the bounded management page in its top-level rule array. An ended fixed series can therefore contribute its current rule while being absent from the projection-relevant `series` array. The evaluator previously treated every rule without a projection-series row as an orphan and returned `inconsistent-metadata`. Two ended series with this shape caused Today and Upcoming to report the schedule unavailable despite a valid HTTP 200 snapshot.

Relationship validation now checks management series and their current rules together. A rule without a projection-series row is accepted only when it is the current rule of an owner-matching series in the same management page. Duplicate rows appearing in both arrays must match exactly. Management metadata must have one valid current rule per returned series. Projection enumeration, task/slot relationships, ownership checks, rule identity checks, horizon checks, and the unavailable result for unrelated orphan or mismatched metadata remain intact. Paused and ended management series do not enter projection enumeration.

Regression tests exercise the real evaluator with an active fixed series alongside paused and multiple ended management-only series, then pass the evaluated result into TasksPage. They assert a Today projection, Tomorrow and following-day projections, no unavailable message, and no projection from ended/paused series. Existing completed/skipped/missed slot suppression remains covered; malformed orphan rules and management owner/current-rule mismatches remain rejected.

## Verification

All commands ran in the isolated feature worktree with Node 22.16.0, pinned pnpm 9.15.9, and the repository frozen lockfile. The worktree was dependency-installed with `pnpm install --frozen-lockfile`; no manifest or lockfile changed.

- Focused evaluator and TasksPage suites: `ng test --watch=false --include=src/app/features/tasks/recurrence/recurrence-projection.util.spec.ts --include=src/app/features/tasks/pages/tasks.page.spec.ts` — **131 passed**.
- Full Angular suite after synchronizing with PR #160: `pnpm testNoWatch` — **931 passed, 3 skipped** across 49 files. The skips are the existing opt-in local database integration tests. This run includes the merged RPC conflict compatibility migration and its client/backup regressions.
- `pnpm format:check` — passed.
- Prettier check of both edited spec files — passed.
- `pnpm build:prod` — passed. Existing component-style budget warnings remain for RepeatEditor, preview, TaskRow, and AppSidebar; no budgets were changed.
- `pnpm exec ng build --configuration ui-preview` — passed.
- `git diff --check` — passed.

No hosted service or database was accessed. The recurring manager continues to show its existing Active/Paused controls; Ended series and their verified current rule remain in the bounded management snapshot, while ended series remain terminal under the existing lifecycle contract.
