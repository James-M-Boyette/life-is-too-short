# Task priorities — Phase 1 verification

**Status:** Implementation under review on `codex/task-priorities`, based on updated main `4c08c8c`. The branch is not merged. No hosted Supabase access, production migration, grants, or deployment occurred.

## Implemented

- Added the separately hashed additive priority migration. It provisions High/Normal/Low for existing and future users; leaves existing tasks and series unassigned; defaults new ordinary tasks to Normal; enforces same-owner references; and provides linked-task occurrence override and series-template inheritance triggers.
- Added typed priority definitions, owner-scoped read validation, session-aware TasksStore loading and task-level assign/change/clear mutations.
- Added accessible More actions choices and a compact row indicator. Projected occurrences display the template value without being cast to persisted tasks.
- Added opt-in stable sorting within existing list/date groups. No priority sorts at the Normal rank. Manual same-list ordering is suppressed only while the opt-in sort is active; date-group movement remains available.
- Extended recurrence series metadata/projection mapping. The existing task insert trigger is the common inheritance point for fixed/completion generation, exact materialization and Resume-created rows.
- Added a `priority-installed` backup schema mode with an exact migration hash and `public.task_priorities` table coverage. The historical 22-migration recurrence manifest remains unchanged; priority is a separate migration. Existing conversion-control exclusions remain intact.

## Verification matrix

| Check | Result | Evidence / limitation |
| --- | --- | --- |
| Priority sorting and read validation | Passed | `node node_modules/@angular/cli/bin/ng.js test --watch=false --include='src/app/features/tasks/utils/task-priority.util.spec.ts' --include='src/app/features/tasks/state/task-priority.queries.spec.ts' --include='src/app/features/tasks/state/tasks.store.spec.ts' --include='src/app/features/tasks/recurrence/recurrence-projection.util.spec.ts' --include='src/app/features/tasks/components/task-row/task-row.component.spec.ts' --include='src/app/features/tasks/components/task-list/task-list.component.spec.ts'`: 316 tests passed. |
| TasksStore priority mutation and recurrence projections | Passed | Included in the focused 316-test run; TasksStore and projection suites passed. |
| TaskRow menu and TaskList group sorting | Passed | Focused TaskRow suite: 34 tests; TaskList suite included in the 316-test run. Tests assert compact assigned indicator, menu event, stable within-group order, and Normal-neutral No priority. |
| Projected occurrence priority contrast | Passed | `ng test --watch=false --include='src/app/features/tasks/components/projected-occurrence-row/projected-occurrence-row.component.spec.ts'`: 5 tests passed. The regression checks both priority foreground and background colors. |
| TasksPage integration | Passed | `node node_modules/@angular/cli/bin/ng.js test --watch=false --include='src/app/features/tasks/pages/tasks.page.spec.ts'`: 105 tests passed. |
| Full Angular tests | Passed | `node node_modules/@angular/cli/bin/ng.js test --watch=false`: 890 passed, three existing opt-in local tests skipped (893 total). |
| Formatting | Passed | `node node_modules/prettier/bin/prettier.cjs --check 'src/**/*.{ts,html,scss,css}'`. Existing installed workspace dependencies were used; pnpm 9.15.9 install was not rerun. |
| Production builds after review corrections | Passed | `node node_modules/@angular/cli/bin/ng.js build --configuration production --progress=false` and `node node_modules/@angular/cli/bin/ng.js build --configuration production,production-recurring --progress=false`. TaskRow remains 7.53 kB, below the 8 kB error threshold; existing style warnings remain and no budget was changed. |
| Windows PowerShell backup validation | Passed | `powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/test-backup-validation.ps1`: 66 checks passed, including the separately hashed priority migration and `priority-installed` table coverage. |
| Python recovery harness syntax | Passed | `py -3 -c "import ast,pathlib; ast.parse(pathlib.Path('scripts/test-auth-recovery.py').read_text(encoding='utf-8'))"`. The owner/priority selection is schema-aware. Priority mode now includes existing/future owner provisioning, ordinary Normal default, conversion template copy, fixed worker generation with expired Replace handling, exact materialization, completion successor, headless completion Resume, NULL inheritance from a pre-priority series, same-owner enforcement, and occurrence-local override checks. |
| Isolated PostgreSQL / native Supabase DB acceptance | Blocked | `py -3 -B scripts/test-auth-recovery.py` was attempted and stopped when Docker could not connect to `npipe:////./pipe/dockerDesktopLinuxEngine` (permission denied); no network or container was created. The added database scenarios are harness coverage only and are not claimed as passed. |
| Hosted/production checks | Not run | Explicitly prohibited by assignment. |

## Review notes and remaining gate

The implementation keeps existing TasksStore and component architecture. Priority catalog read failures remain separate from the task working-set read so an unavailable priority migration does not break ordinary task loading. The read path validates exactly the three active definitions and a single active Normal default. The migration grants authenticated SELECT only on the catalog and relies on existing task table privileges/RLS for task changes; owner composite FKs prevent cross-owner assignment.

The critical server behavior is implemented in triggers. The expanded exact-chain harness now exercises provisioning for existing/future users, RLS denial across owners, ordinary Normal default, conversion template copy, fixed reconciliation generation, completion successors, completion Resume, exact materialization, NULL inheritance, and occurrence-only override. The headless Resume fixture uses the current UTC date for both its first occurrence and inclusive end date, so its completion-date successor falls after the end boundary. The synthetic worker fixture is inserted as `postgres`, matching the authorized role checked by the recurrence guard. Docker Desktop's daemon denied access from this environment, so these database scenarios remain a concrete pre-merge verification limitation, not an accepted production result. From the repository root in the owner's Windows VS Code terminal, run `docker version` and then `py -3 -B scripts/test-auth-recovery.py --report documentation/verification/auth-recovery-local.json`. The harness creates uniquely named internal-only disposable networks and containers and has no published ports or host mounts. Do not apply the migration to hosted Supabase until the harness passes and the behavior is independently reviewed.

The task-priority migration is separately represented in backup provenance and the `priority-installed` exact table mode (23 installed schema migrations). The existing recurrence-only recovery rehearsal remains historical evidence for its 22-file chain and does not cover this new migration.
