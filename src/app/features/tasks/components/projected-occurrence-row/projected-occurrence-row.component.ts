import { CommonModule } from '@angular/common';
import { Component, input, output } from '@angular/core';
import { ButtonModule } from 'primeng/button';
import { IconRepeat, TablerIconComponent } from '@tabler/icons-angular';

import type {
    ProjectedOccurrenceActionRequest,
    ProjectedSeriesActionRequest,
} from '@/features/tasks/models/recurring-task-action.model';
import type { ProjectedOccurrence } from '@/features/tasks/recurrence/recurrence-read.model';

@Component({
    selector: 'app-projected-occurrence-row',
    standalone: true,
    imports: [CommonModule, ButtonModule, TablerIconComponent],
    templateUrl: './projected-occurrence-row.component.html',
    styleUrl: './projected-occurrence-row.component.scss',
})
export class ProjectedOccurrenceRowComponent {
    readonly projection = input.required<ProjectedOccurrence>();
    readonly disabled = input(false);
    readonly canManageSeries = input(false);

    readonly actionRequested = output<ProjectedOccurrenceActionRequest>();
    readonly seriesActionRequested = output<ProjectedSeriesActionRequest>();

    protected readonly repeatIcon = IconRepeat;

    protected requestAction(
        action: ProjectedOccurrenceActionRequest['action'],
        event: Event,
    ): void {
        const trigger = event.currentTarget;
        if (!(trigger instanceof HTMLButtonElement) || this.disabled()) return;
        this.actionRequested.emit({ projection: this.projection(), action, trigger });
    }

    protected requestSeriesAction(
        action: ProjectedSeriesActionRequest['action'],
        event: Event,
    ): void {
        const trigger = event.currentTarget;
        if (!(trigger instanceof HTMLButtonElement) || this.disabled() || !this.canManageSeries())
            return;
        this.seriesActionRequested.emit({ projection: this.projection(), action, trigger });
    }
}
