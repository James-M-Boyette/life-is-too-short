# Local UI preview

Run `pnpm start:ui-preview` to serve reusable UI acceptance fixtures on `127.0.0.1:4201`. Open <http://127.0.0.1:4201/__ui-preview/recurring-tasks>.

The preview build uses `environment.ui-preview.ts`, which contains a synthetic key and a loopback-only Supabase URL. The recurring task preview uses the actual `TaskListComponent`, `TaskRowComponent`, `RepeatEditorComponent`, global app styles and design tokens. It does not inject `TasksStore`, the Supabase client or any persistence service. Saving a rule updates only in-memory fixture state; reloading or selecting **Reset preview** returns to the synthetic ordinary task.

The preview route is registered only when the `ui-preview` build configuration replaces `ui-preview.routes.ts` with `ui-preview.routes.enabled.ts`. Normal development and production builds use the empty route list and do not bundle the preview page. Preview new task UI here by adding a page under `src/app/dev-preview/` and registering its route in the enabled preview route list; reuse the real feature components and confine persistence to in-memory synthetic state.
