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
| TasksPage integration | Passed | `node node_modules/@angular/cli/bin/ng.js test --watch=false --include='src/app/features/tasks/pages/tasks.page.spec.ts'`: 105 tests passed. |
| Full Angular tests | Passed | `node node_modules/@angular/cli/bin/ng.js test --watch=false`: 889 passed, three existing opt-in local tests skipped (892 total). |
| Formatting | Passed | `node node_modules/prettier/bin/prettier.cjs --check 'src/**/*.{ts,html,scss,css}'`. Existing installed workspace dependencies were used; pnpm 9.15.9 install was not rerun. |
| Production builds | Passed | `node node_modules/@angular/cli/bin/ng.js build --configuration production --progress=false` and the same command with `--configuration production,production-recurring`. TaskRow is 7.53 kB, below the 8 kB error threshold; existing style warnings remain and no budget was changed. |
| Windows PowerShell backup validation | Passed | `powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/test-backup-validation.ps1`: 66 checks passed, including the separately hashed priority migration and `priority-installed` table coverage. |
| Python recovery harness syntax | Passed | `py -3 -c "import ast,pathlib; ast.parse(pathlib.Path('scripts/test-auth-recovery.py').read_text(encoding='utf-8'))"`. The priority mode covers existing-user backfill, new-user seeding, Normal default, conversion copy, owner isolation/foreign-owner rejection, override/template separation, export inventory, and restoration hashes when Docker is available. |
| Isolated PostgreSQL / native Supabase DB acceptance | Blocked | `docker version` reached Docker Desktop but daemon access was denied on `npipe:////./pipe/dockerDesktopLinuxEngine`. No container was started or modified. Migration, RLS, trigger, conversion, generation and restore behavior remain unverified locally. |
| Hosted/production checks | Not run | Explicitly prohibited by assignment. |

## Review notes and remaining gate

The implementation keeps existing TasksStore and component architecture. Priority catalog read failures remain separate from the task working-set read so an unavailable priority migration does not break ordinary task loading. The read path validates exactly the three active definitions and a single active Normal default. The migration grants authenticated SELECT only on the catalog and relies on existing task table privileges/RLS for task changes; owner composite FKs prevent cross-owner assignment.

The critical server behavior is implemented in triggers, but requires execution against the exact disposable migration stack before merge: provisioning for existing/future users, RLS denial across owners, ordinary Normal default, conversion template copy, fixed/completion/Resume/materialization template inheritance (including NULL), and occurrence-only override. Docker Desktop's daemon denied access from this environment, so this is a concrete pre-merge verification limitation, not an accepted production result. Do not apply the migration to hosted Supabase until this behavior is verified and independently reviewed.

The task-priority migration is separately represented in backup provenance and the `priority-installed` exact table mode (23 installed schema migrations). The existing recurrence-only recovery rehearsal remains historical evidence for its 22-file chain and does not cover this new migration.
