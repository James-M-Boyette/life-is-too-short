import type { Routes } from '@angular/router';

export const uiPreviewRoutes: Routes = [
    {
        path: '__ui-preview/recurring-tasks',
        loadComponent: () =>
            import('@/dev-preview/recurring-tasks-preview.component').then(
                (module) => module.RecurringTasksPreviewComponent,
            ),
    },
];
