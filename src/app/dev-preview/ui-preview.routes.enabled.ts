import type { Routes } from '@angular/router';

export const uiPreviewRoutes: Routes = [
    {
        path: '__ui-preview/recurring-tasks',
        loadComponent: () =>
            import('@/dev-preview/recurring-tasks-preview.component').then(
                (module) => module.RecurringTasksPreviewComponent,
            ),
    },
    {
        path: '__ui-preview/task-priorities',
        loadComponent: () =>
            import('@/dev-preview/task-priorities/task-priorities-preview.component').then(
                (module) => module.TaskPrioritiesPreviewComponent,
            ),
    },
];
