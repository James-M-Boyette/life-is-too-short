# Tabler Icons integration

Prepared December 2, 2026 on `codex/tabler-icons-integration`, based on main `d6b7d95` (PR #107 merged). This is a local frontend change; no hosted operations, database/configuration changes, synchronization changes or deployment were performed.

The initial integration evidence below describes `672df4a`. The alignment/formatting follow-up at the end records the subsequent targeted correction and supersedes its stylesheet-size figure.

## Integration choice

Pinned `@tabler/icons-angular` **3.55.0** using pnpm 9.15.9 and the existing NVM Node 24.22.3. The installed package declares Angular common/core >=21 and the matching `@tabler/icons` peer, which pnpm resolved without upgrading Angular. All 24 selected icon exports were checked against the installed package; application compilation and rendered tests passed on Angular 21.1.4.

The official [Angular integration](https://github.com/tabler/tabler-icons/tree/main/packages/icons-angular) supports both explicit `provideTablerIcons()` registration and direct icon objects. This change uses named object imports, small component-local `icons` fields and `TablerIconComponent` imports. Template bindings refer to objects rather than registry strings. There is no wildcard import, dynamic icon loader, application-wide icon registry or wrapper component.

Direct imports keep dependencies discoverable beside the components and avoid registration/name mismatches in independently rendered components/tests. A provider registry would centralize reused names but add string-based coupling; the existing build already deduplicates the imported definitions. The global `provideTablerIconConfig()` sets 20px, stroke 1.75 and the package's default currentColor. Explicit sizes are 16px for compact metadata/chevrons/drag glyphs, 18px for menu icons and 32px for the existing confirmation-warning presentation.

One global `tabler-icon` rule supplies inline-flex alignment, non-shrinking layout and vertical alignment. Existing component SCSS, target sizes, responsive queries, focus outlines, semantic colors and PrimeNG style tokens remain unchanged. Every application Tabler SVG receives the supported `svgAttributes` with `aria-hidden="true"` and `focusable="false"`; accessible names remain on their original buttons/links.

## Replacements and PrimeNG boundaries

| Interface | Tabler replacements |
| --- | --- |
| Sidebar | Add task/project, independent expansion chevrons, More actions, Edit/Delete menu icons. |
| Top bar | Menu and Add task. |
| Task row | Drag glyph, edit, schedule, More actions, project chevron/clear, distinct Folder/Inbox, distinct Calendar/Flag for Planned/Due, task-menu Edit/Move/Delete. |
| TasksPage | Project actions, Focus/Plan controls, calendar bulk actions, Add task, Completed chevron and delete-confirmation warning. |
| Account controls | Anonymous identity glyph, disclosure chevrons, Appearance palette and logout. |
| Shell navigation rail | Collapse/expand and distinct Inbox/Today/Upcoming icons, included to keep the sidebar's desktop presentation coherent. |

PrimeNG Menu's supported `#item` template renders the custom icon and label using its documented link/icon/label classes. It leaves command dispatch, disabled state, active-descendant keyboard handling, overlay location and dismissal with PrimeNG. Existing item-local danger tokens remain, including hover/focus variants. No menu command or focus handler was replaced.

PrimeNG Button/Tag `#icon` slots and ConfirmDialog's `#icon` slot replace application-provided class icons without replacing the controls. Loading indicators remain PrimeNG-owned. These APIs were checked against installed PrimeNG 21.1.1 and its [Menu](https://primeng.org/menu), [Button](https://primeng.org/button), and [Tag](https://primeng.org/tag) documentation. No internal DOM manipulation or undocumented selector overrides were added.

PrimeIcons remains installed and its stylesheet import remains. The separate TaskContentEditor (help/save/cancel), TaskDescription (disclosure), TaskScheduler (dismiss/selected indicator), TaskCreate buttons and quick-date icon metadata were outside this focused component migration and remain unchanged. PrimeNG's own internal icons are also untouched. This is partial adoption, not a claim that all application or library icon rendering has migrated.

## Changed-file inventory

- Dependency: `package.json`, `pnpm-lock.yaml` (only the Tabler package/peer additions).
- Defaults/alignment: [app.config.ts](../../src/app/app.config.ts), [styles.scss](../../src/styles.scss).
- TypeScript and HTML for [AppSidebar](../../src/app/layout/app-shell/app-sidebar/app-sidebar.component.ts), [TopBar](../../src/app/layout/app-shell/top-bar/top-bar.component.ts), [TaskRow](../../src/app/features/tasks/components/task-row/task-row.component.ts), [TasksPage](../../src/app/features/tasks/pages/tasks.page.ts), [AccountControls](../../src/app/layout/app-shell/account-controls/account-controls.component.ts), and [AppShell](../../src/app/layout/app-shell/app-shell.component.ts).
- TopBar's focused accessible-name/decorative-SVG/output regression test; AccountControls' identity-panel assertion now checks semantic structure instead of obsolete font-icon classes.
- This report. Synthetic browser fixtures, screenshots and bundle statistics remain local/ignored under `tmp/tabler-icons-fixture` and `tmp/tabler-icons-baseline`.

## Verification and measurements

- `pnpm exec tsc --noEmit -p tsconfig.app.json` and `-p tsconfig.spec.json` passed.
- `pnpm testNoWatch`: **433 passed, two opt-in integration tests skipped**. Existing reactive-form disabled-state warnings remain. Sidebar, project-dialog, task-row, scheduling, completion, session and reconciliation regressions ran.
- `pnpm format:check` and `git diff --check` passed.
- `pnpm exec ng build --configuration production --stats-json` passed with no new compiler warnings. Existing component warnings remain TaskRow **7.15 kB** and AppSidebar **4.31 kB**, below the unchanged 8 kB error limit.
- TypeScript AST self-review compared 94 existing methods/constructors across the six components. Their implementations remain equivalent apart from removing the old confirmation icon configuration. Existing class-field declaration order is preserved; added icon fields have constant initializers and no lifecycle effects.

| Production output | Before | After | Change |
| --- | ---: | ---: | ---: |
| Initial raw bundle (rounded build output) | 467.80 kB | 477.41 kB | +9.61 kB |
| Initial estimated transfer | 108.47 kB | 111.06 kB | +2.59 kB |
| All emitted JS/CSS, exact bytes | 1,602,196 | 1,616,296 | +14,100 bytes |

Build metadata attributes **9,247 emitted bytes** to the Tabler module, whose input source is approximately 3.52 MB. Unselected icon sentinels were absent from emitted JS. These measurements support effective tree-shaking rather than bundling the whole catalog. Shared icons/runtime currently contribute to a shared initial chunk, so this visual migration increases initial download size; retaining PrimeIcons means it does not yet remove the font cost. No budget was raised.

## Browser evidence and limits

A synthetic, network-restricted Chromium fixture compared baseline/candidate at **1440px and 390px**, with light and `.app-dark` selectors. All four combinations passed native Space-key Completed disclosure, counts/order, completion/restoration, actual SVG pointer hits, task-menu Edit/Move/Delete labels and editor entry/cancel, scheduler opening, nested sidebar expansion, project menus/navigation/dialog opening, account Appearance expansion, and Today Plan selection. Desktop rail collapse/Inbox/expand also passed.

Measured representative task-row height stayed **139px desktop** and **206px mobile**; row width stayed equal. Initial page checks found no horizontal overflow. Planned/Due slots rendered distinct icons and retained the overdue warning. Mobile drag handles stayed absent. A desktop compact-column drag produced a body-appended preview containing the cloned SVGs and the existing rotated preview/placeholder presentation.

Decorative SVG attributes/currentColor were checked in rendered DOM. Destructive menu-icon stroke matched the semantic text color in both tested theme selectors. Actual disclosure focus was checked rather than inferred from screenshots. Screenshots were inspected for completed lists, compact date controls, project dialog and drag preview; additional account/menu/planning captures are retained locally.

The first extended overlay run clicked before PrimeNG transitions completed; the fixture was corrected to wait for browser animations, and the full sequence passed. No application timing/focus workaround was introduced. This does not close the existing intermittent mobile project-menu switching/focus defect.

Physical iPhone/Safari/VoiceOver/touch and live/hosted acceptance were not performed. `.app-dark` is a smoke test of the existing selector/PrimeNG theme integration, not a new full-app dark palette or contrast certification. Manually inspect those environments and the remaining mixed-library controls before release. Persistence in this browser fixture was synthetic; the icon migration did not retest or authorize a database release.

## Alignment and template-formatting follow-up

Manual review identified a date-tag alignment defect not covered by the initial row-dimension checks. Chromium computed geometry showed PrimeNG's `.p-tag-icon` wrapper at **12×12px**, centered within a **24px-high** tag. The Tabler host/SVG were **16×16px** and participated in an inline line box inside that smaller wrapper. SVG centers were **2.265625px below** the wrapper/text center. Changing the wrapper to flex without centering still left a 2px offset; the SVG itself was not incorrectly sized.

TaskRow now scopes an inline-flex/align-items-center/justify-content-center rule to `.expanded-date-tag ::ng-deep .p-tag-icon`. The prefix remains component-scoped; only the PrimeNG descendant crosses the encapsulation boundary. It retains the existing reserved wrapper size, tag size, font settings and global icon styles. There is no global PrimeNG height removal or icon-position override. The scoped anchor also survives CDK's body-appended clones without depending on an AppShell/TaskRow host ancestor.

The general convention is to center icons in their intended controls/containers. The task-card three-dot More Actions placement is an intentional exception and remains unchanged. Before/after Chromium checks compared both that button's box and its SVG's exact coordinates, including offsets within the row.

Prettier **3.8.1** reproduced the reported awkward output when the input had adjacent icon-only tags. With `htmlWhitespaceSensitivity: strict`, it preserves that adjacency by placing delimiters around line breaks. The same configuration preserves the preferred hierarchy when those icon-only container boundaries contain normal line breaks. This is input-whitespace sensitivity, rather than a requirement to change `bracketSameLine`.

A simulated global change to `css` whitespace sensitivity would reformat 8 of 16 templates; `ignore` would affect 11. Neither was applied. Instead, the correction introduces safe whitespace only inside icon-only containers in TaskRow, TasksPage, AppShell and TopBar. All four templates have equivalent Angular parsed node/text/binding structures with source-location metadata excluded. Meaningful text-bearing boundaries remain intact.

No shared formatter settings or ignore directives changed. Both `pnpm format` and two additional direct Prettier passes preserve the readable result. Under the retained `bracketSameLine: true`, `/>` stays on the final attribute line; text-bearing inline joins may still retain strict whitespace delimiters. This is the intentional formatting compromise.

Follow-up verification:

- **121 targeted tests passed** across TaskRow, TasksPage, TopBar and AppShell; no redundant CSS-mirroring unit tests were added. Actual geometry assertions ran in the local browser fixture.
- Application/spec TypeScript checks, `pnpm format`, `pnpm format:check`, formatter idempotence and `git diff --check` passed.
- Production build passed. TaskRow is now **7.25 kB** and AppSidebar remains **4.31 kB**; both warnings remain below the unchanged 8 kB error threshold. Initial raw bundle remains **477.41 kB** at the build's displayed precision.
- Baseline/candidate Chromium checks at **1440px and 390px**, light and `.app-dark`, verified SVG center offsets of **0px**, retained 16px SVG dimensions, unchanged tag/wrapper/text/row boxes, preserved overdue colors, unchanged mobile compact-date geometry and unchanged More Actions coordinates. Other visible icon controls were checked for centering while excluding the intentional More Actions placement.
- Screenshots and computed display/line-height/alignment/rectangle evidence are retained locally in ignored `tmp/tabler-icons-corrections/`. Physical Safari/touch/screen-reader and hosted acceptance remain unperformed.

Follow-up changed files are TaskRow HTML/SCSS; TasksPage, AppShell and TopBar HTML; and this report. No TypeScript implementation, global styles, package configuration, scheduling logic, database or deployment changed.
