import { Routes } from '@angular/router';
import { uiPreviewRoutes } from '@/dev-preview/ui-preview.routes';

export const routes: Routes = [
    ...uiPreviewRoutes,
    {
        path: 'login',
        loadComponent: () => import('@/features/auth/pages/login.page').then((m) => m.LoginPage),
    },
    {
        path: 'auth/callback',
        loadComponent: () =>
            import('@/features/auth/pages/auth-callback.page').then((m) => m.AuthCallbackPage),
    },

    {
        path: '',
        loadComponent: () =>
            import('@/layout/app-shell/app-shell.component').then((m) => m.AppShellComponent),
        children: [
            {
                path: 'tasks',
                data: {
                    view: 'all',
                },
                loadComponent: () =>
                    import('@/features/tasks/pages/tasks.page').then((m) => m.TasksPage),
            },
            {
                path: 'settings',
                loadComponent: () =>
                    import('@/features/settings/pages/settings.page').then((m) => m.SettingsPage),
            },
            {
                path: 'tasks/inbox',
                data: {
                    view: 'inbox',
                },
                loadComponent: () =>
                    import('@/features/tasks/pages/tasks.page').then((m) => m.TasksPage),
            },
            {
                path: 'tasks/today',
                data: {
                    view: 'today',
                },
                loadComponent: () =>
                    import('@/features/tasks/pages/tasks.page').then((m) => m.TasksPage),
            },
            {
                path: 'tasks/upcoming',
                data: {
                    view: 'upcoming',
                },
                loadComponent: () =>
                    import('@/features/tasks/pages/tasks.page').then((m) => m.TasksPage),
            },
            {
                path: 'tasks/recurring',
                data: {
                    view: 'recurring',
                },
                loadComponent: () =>
                    import('@/features/tasks/pages/tasks.page').then((m) => m.TasksPage),
            },
            {
                path: 'tasks/project/:projectId',
                data: {
                    view: 'project',
                },
                loadComponent: () =>
                    import('@/features/tasks/pages/tasks.page').then((m) => m.TasksPage),
            },
            {
                path: '',
                pathMatch: 'full',
                redirectTo: 'tasks',
            },
        ],
    },

    { path: '**', redirectTo: '' },
];
