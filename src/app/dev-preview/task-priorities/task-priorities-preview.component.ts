import { Component, inject, signal } from '@angular/core';

import { TaskListComponent } from '@/features/tasks/components/task-list/task-list.component';
import { SettingsPage } from '@/features/settings/pages/settings.page';
import type { TaskPriority } from '@/features/tasks/models/task-priority.model';
import type { Task } from '@/features/tasks/models/tasks.model';
import type { TaskPriorityDefinitionUpdate } from '@/features/tasks/state/task-priority.queries';
import { TasksStore } from '@/features/tasks/state/tasks.store';

const previewPriorities: TaskPriority[] = [
    {
        id: 'preview-priority-high',
        user_id: 'preview-owner',
        name: 'High',
        sort_order: 0,
        text_color: '#FFFFFF',
        background_color: '#AD3029',
        icon_identifier: 'flag',
        is_default: false,
        archived_at: null,
        created_at: '2026-12-20T00:00:00Z',
        updated_at: '2026-12-20T00:00:00Z',
    },
    {
        id: 'preview-priority-normal',
        user_id: 'preview-owner',
        name: 'Normal',
        sort_order: 1,
        text_color: '#FFFFFF',
        background_color: '#176C84',
        icon_identifier: null,
        is_default: true,
        archived_at: null,
        created_at: '2026-12-20T00:00:00Z',
        updated_at: '2026-12-20T00:00:00Z',
    },
    {
        id: 'preview-priority-low',
        user_id: 'preview-owner',
        name: 'Low',
        sort_order: 2,
        text_color: '#52666B',
        background_color: '#EAF2F1',
        icon_identifier: null,
        is_default: false,
        archived_at: null,
        created_at: '2026-12-20T00:00:00Z',
        updated_at: '2026-12-20T00:00:00Z',
    },
];

function createSyntheticStore() {
    const priorities = signal([...previewPriorities]);
    const autoAssignDefaultPriority = signal(true);
    const prioritySettingsRevision = signal(1);
    const prioritySettingsSaving = signal(false);
    const prioritySettingsError = signal<string | null>(null);
    const prioritySettingsStore = {
        priorities,
        prioritiesLoading: signal(false),
        prioritiesAvailable: signal(true),
        prioritiesError: signal<string | null>(null),
        autoAssignDefaultPriority,
        prioritySettingsRevision,
        prioritySettingsSaving,
        prioritySettingsError,
        retryTaskPriorities: async () => undefined,
        savePrioritySettings: async (
            updates: readonly TaskPriorityDefinitionUpdate[],
            automatic: boolean,
        ) => {
            prioritySettingsSaving.set(true);
            try {
                priorities.set(
                    updates.map((update) => ({
                        ...update,
                        user_id: 'preview-owner',
                        archived_at: null,
                        created_at: '2026-12-20T00:00:00Z',
                        updated_at: new Date().toISOString(),
                    })),
                );
                autoAssignDefaultPriority.set(automatic);
                prioritySettingsRevision.update((revision) => (revision ?? 0) + 1);
            } finally {
                prioritySettingsSaving.set(false);
            }
        },
    };
    return prioritySettingsStore as unknown as TasksStore;
}

@Component({
    selector: 'app-task-priorities-preview',
    standalone: true,
    imports: [TaskListComponent, SettingsPage],
    providers: [{ provide: TasksStore, useFactory: createSyntheticStore }],
    templateUrl: './task-priorities-preview.component.html',
    styleUrl: './task-priorities-preview.component.scss',
})
export class TaskPrioritiesPreviewComponent {
    protected readonly store = inject(TasksStore);
    protected readonly showingSettings = signal(true);
    protected readonly tasks = signal<Task[]>([
        {
            id: 'preview-task-high',
            user_id: 'preview-owner',
            project_id: null,
            title: 'Review launch checklist',
            description: 'Confirm the release steps.',
            status: 'todo',
            is_done: false,
            completed_at: null,
            planned_date: '2026-12-21',
            due_date: null,
            due_at: null,
            project_position: 1,
            planned_position: 1,
            priority_id: 'preview-priority-high',
            priority_overridden: false,
            created_at: '2026-12-20T00:00:00Z',
            updated_at: '2026-12-20T00:00:00Z',
        },
        {
            id: 'preview-task-normal',
            user_id: 'preview-owner',
            project_id: null,
            title: 'Prepare meeting notes',
            description: null,
            status: 'todo',
            is_done: false,
            completed_at: null,
            planned_date: null,
            due_date: null,
            due_at: null,
            project_position: 2,
            planned_position: 2,
            priority_id: 'preview-priority-normal',
            priority_overridden: false,
            created_at: '2026-12-20T00:00:00Z',
            updated_at: '2026-12-20T00:00:00Z',
        },
    ]);

    protected setPriority(event: { taskId: string; priorityId: string | null }): void {
        this.tasks.update((tasks) =>
            tasks.map((task) =>
                task.id === event.taskId ? { ...task, priority_id: event.priorityId } : task,
            ),
        );
    }
}
