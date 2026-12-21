import { Component, computed, input, output } from '@angular/core';
import { TablerIconComponent } from '@tabler/icons-angular';

import type { TaskPriority } from '@/features/tasks/models/task-priority.model';
import { taskPriorityIcon } from '@/features/tasks/utils/task-priority.util';

@Component({
    selector: 'app-task-priority-picker',
    standalone: true,
    imports: [TablerIconComponent],
    templateUrl: './task-priority-picker.component.html',
    styleUrl: './task-priority-picker.component.scss',
})
export class TaskPriorityPickerComponent {
    readonly priorities = input<readonly TaskPriority[]>([]);
    readonly selectedPriorityId = input<string | null>(null);
    readonly pending = input(false);
    readonly prioritySelected = output<string | null>();

    protected readonly activePriorities = computed(() =>
        [...this.priorities()]
            .filter((priority) => priority.archived_at === null)
            .sort((left, right) => left.sort_order - right.sort_order),
    );

    protected iconFor(priority: TaskPriority) {
        return taskPriorityIcon(priority.icon_identifier);
    }

    protected select(priorityId: string | null): void {
        if (!this.pending()) this.prioritySelected.emit(priorityId);
    }
}
