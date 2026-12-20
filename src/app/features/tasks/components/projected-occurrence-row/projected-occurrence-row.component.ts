import { CommonModule } from '@angular/common';
import { Component, computed, ElementRef, input, output, viewChild } from '@angular/core';
import {
    IconCalendarClock,
    IconChevronRight,
    IconDots,
    IconFolder,
    IconPencil,
    IconPlayerPause,
    IconRepeat,
    IconTrash,
    IconX,
    TablerIconComponent,
} from '@tabler/icons-angular';
import type { MenuItem } from 'primeng/api';
import { ButtonModule } from 'primeng/button';
import { TieredMenu, TieredMenuModule } from 'primeng/tieredmenu';
import { TooltipModule } from 'primeng/tooltip';

import type {
    ProjectedOccurrenceActionRequest,
    ProjectedSeriesActionRequest,
} from '@/features/tasks/models/recurring-task-action.model';
import type { TaskPriority } from '@/features/tasks/models/task-priority.model';
import type { ProjectedOccurrence } from '@/features/tasks/recurrence/recurrence-read.model';

@Component({
    selector: 'app-projected-occurrence-row',
    standalone: true,
    imports: [CommonModule, ButtonModule, TieredMenuModule, TablerIconComponent, TooltipModule],
    templateUrl: './projected-occurrence-row.component.html',
    styleUrl: './projected-occurrence-row.component.scss',
})
export class ProjectedOccurrenceRowComponent {
    readonly projection = input.required<ProjectedOccurrence>();
    readonly priorities = input<readonly TaskPriority[]>([]);
    readonly disabled = input(false);
    readonly canManageSeries = input(false);

    readonly actionRequested = output<ProjectedOccurrenceActionRequest>();
    readonly seriesActionRequested = output<ProjectedSeriesActionRequest>();

    protected readonly actionsMenu = viewChild<TieredMenu>('actionsMenuRef');
    private readonly menuButton = viewChild<ElementRef<HTMLButtonElement>>('menuButton');
    private restoreMenuFocus = true;

    protected readonly icons = {
        calendarClock: IconCalendarClock,
        chevronRight: IconChevronRight,
        dots: IconDots,
        repeat: IconRepeat,
    };
    protected readonly priority = computed(
        () => this.priorities().find((item) => item.id === this.projection().priorityId) ?? null,
    );
    protected readonly actionMenuId = computed(
        () => `projected-actions-${encodeURIComponent(this.projection().slotKey)}`,
    );
    protected readonly menuItems = computed<MenuItem[]>(() => {
        const blocked = this.disabled();
        const occurrence: MenuItem[] = [
            { label: 'This occurrence', tablerIcon: IconRepeat, disabled: true },
            {
                label: 'Edit task',
                tablerIcon: IconFolder,
                disabled: blocked,
                command: () => this.requestAction('edit'),
            },
            {
                label: 'Move to project',
                tablerIcon: IconPencil,
                disabled: blocked,
                command: () => this.requestAction('move-project'),
            },
            {
                label: 'Reschedule occurrence',
                tablerIcon: IconCalendarClock,
                disabled: blocked,
                command: () => this.requestAction('reschedule'),
            },
            {
                label: 'Skip occurrence',
                tablerIcon: IconX,
                disabled: blocked,
                command: () => this.requestAction('skip'),
            },
        ];
        if (!this.canManageSeries()) return occurrence;
        return [
            ...occurrence,
            { separator: true },
            { label: 'Repetition', tablerIcon: IconRepeat, disabled: true },
            {
                label: 'Pause repetition',
                tablerIcon: IconPlayerPause,
                disabled: blocked,
                command: () => this.requestSeriesAction('pause'),
            },
            {
                label: 'End repetition',
                tablerIcon: IconTrash,
                disabled: blocked,
                command: () => this.requestSeriesAction('end'),
            },
        ];
    });

    protected requestAction(
        action: ProjectedOccurrenceActionRequest['action'],
        event?: Event,
    ): void {
        const trigger = event?.currentTarget ?? this.menuButton()?.nativeElement;
        if (!(trigger instanceof HTMLButtonElement) || this.disabled()) return;
        this.actionRequested.emit({ projection: this.projection(), action, trigger });
    }

    protected requestSeriesAction(
        action: ProjectedSeriesActionRequest['action'],
        event?: Event,
    ): void {
        const trigger = event?.currentTarget ?? this.menuButton()?.nativeElement;
        if (!(trigger instanceof HTMLButtonElement) || this.disabled() || !this.canManageSeries())
            return;
        this.seriesActionRequested.emit({ projection: this.projection(), action, trigger });
    }

    protected openActions(event: MouseEvent): void {
        if (!this.disabled()) {
            this.restoreMenuFocus = true;
            this.actionsMenu()?.toggle(event);
        }
    }

    protected openActionsWithKeyboard(event: Event): void {
        event.preventDefault();
        if (!this.disabled()) {
            this.restoreMenuFocus = true;
            this.actionsMenu()?.show(event);
        }
    }

    protected onMenuHide(): void {
        if (this.restoreMenuFocus && this.menuButton()?.nativeElement.isConnected)
            this.menuButton()?.nativeElement.focus();
    }
}
