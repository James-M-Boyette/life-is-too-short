import { Component, computed, signal } from '@angular/core';

import { TaskListComponent } from '@/features/tasks/components/task-list/task-list.component';
import { RepeatEditorComponent } from '@/features/tasks/components/repeat-editor/repeat-editor.component';
import type { TaskRepeatRequested } from '@/features/tasks/models/task-repeat-request.model';
import type { Task } from '@/features/tasks/models/tasks.model';
import type { RecurringTask } from '@/features/tasks/recurrence/recurrence-read.model';
import type { RecurringTaskConversionRule } from '@/features/tasks/recurrence/recurrence-conversion.model';

const initialTask: Task = {
    id: 'ui-preview-task-1',
    user_id: 'ui-preview-user',
    project_id: null,
    title: 'Clean garage',
    is_done: false,
    completed_at: null,
    description: 'Seasonal clean-up and donation sorting.',
    planned_date: '2026-12-08',
    due_date: '2026-12-11',
    due_at: null,
    project_position: 1,
    planned_position: 1,
    status: 'todo',
    created_at: '2026-12-08T12:00:00.000Z',
    updated_at: '2026-12-08T12:00:00.000Z',
};

@Component({
    selector: 'app-recurring-tasks-preview',
    standalone: true,
    imports: [TaskListComponent, RepeatEditorComponent],
    templateUrl: './recurring-tasks-preview.component.html',
    styleUrl: './recurring-tasks-preview.component.scss',
})
export class RecurringTasksPreviewComponent {
    private readonly taskState = signal<Task & Partial<RecurringTask>>({ ...initialTask });
    private readonly conversion = signal<RecurringTaskConversionRule | null>(null);

    protected readonly task = this.taskState.asReadonly();
    protected readonly tasks = computed(() => [this.taskState()]);
    protected readonly repeatEditorVisible = signal(false);
    protected readonly conversionSummary = computed(() => {
        const rule = this.conversion();
        if (!rule) return null;

        const frequency =
            rule.interval === 1 ? rule.frequency : `${rule.interval} ${rule.frequency}s`;
        const basis = rule.mode === 'fixed' ? 'Scheduled date' : 'Completed date';
        return `${basis} · Every ${frequency} · ${rule.dateField === 'due_date' ? 'Due' : 'Planned'} · starts ${rule.anchorDate}`;
    });

    protected openRepeat(request: TaskRepeatRequested): void {
        if (request.task.id === this.taskState().id && !this.taskState().recurring_series_id) {
            this.repeatEditorVisible.set(true);
        }
    }

    protected completeLocalConversion(rule: RecurringTaskConversionRule): void {
        this.taskState.update((task) => ({
            ...task,
            [rule.dateField]: rule.anchorDate,
            recurring_series_id: 'ui-preview-series-1',
        }));
        this.conversion.set(rule);
        this.repeatEditorVisible.set(false);
    }

    protected closeRepeatEditor(): void {
        this.repeatEditorVisible.set(false);
    }

    protected resetPreview(): void {
        this.taskState.set({ ...initialTask });
        this.conversion.set(null);
        this.repeatEditorVisible.set(false);
    }
}
