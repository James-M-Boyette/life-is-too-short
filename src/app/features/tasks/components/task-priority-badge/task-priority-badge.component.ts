import { Component, input, output, viewChild, type ElementRef } from '@angular/core';
import { FocusTrapModule } from 'primeng/focustrap';
import { Popover, PopoverModule } from 'primeng/popover';
import { TablerIconComponent } from '@tabler/icons-angular';

import type { TaskPriority } from '@/features/tasks/models/task-priority.model';
import { taskPriorityIcon } from '@/features/tasks/utils/task-priority.util';
import { TaskPriorityPickerComponent } from '../task-priority-picker/task-priority-picker.component';

@Component({
    selector: 'app-task-priority-badge',
    standalone: true,
    imports: [FocusTrapModule, PopoverModule, TablerIconComponent, TaskPriorityPickerComponent],
    templateUrl: './task-priority-badge.component.html',
    styleUrl: './task-priority-badge.component.scss',
})
export class TaskPriorityBadgeComponent {
    readonly taskTitle = input.required<string>();
    readonly priority = input.required<TaskPriority>();
    readonly priorities = input<readonly TaskPriority[]>([]);
    readonly disabled = input(false);
    readonly prioritySelected = output<string | null>();

    protected readonly priorityPopover = viewChild<Popover>('popoverRef');
    private readonly trigger = viewChild<ElementRef<HTMLButtonElement>>('trigger');
    private restoreFocus = false;

    protected icon() {
        return taskPriorityIcon(this.priority().icon_identifier);
    }

    protected toggle(event: Event): void {
        if (this.disabled()) return;
        const picker = this.priorityPopover();
        if (!picker) return;
        if (picker.overlayVisible) {
            this.restoreFocus = true;
            picker.hide();
        } else {
            this.restoreFocus = false;
            picker.show(event, event.currentTarget as HTMLElement);
        }
    }

    protected focusCurrentChoice(): void {
        queueMicrotask(() => {
            const container = this.priorityPopover()?.container;
            const selected = container?.querySelector<HTMLElement>(
                '.priority-option[aria-pressed="true"]',
            );
            const first = container?.querySelector<HTMLElement>('.priority-option');
            (selected ?? first)?.focus({ preventScroll: true });
        });
    }

    protected afterHide(): void {
        if (this.restoreFocus && this.trigger()?.nativeElement.isConnected) {
            this.trigger()?.nativeElement.focus({ preventScroll: true });
        }
        this.restoreFocus = false;
    }

    protected dismiss(event: Event): void {
        event.preventDefault();
        event.stopPropagation();
        this.restoreFocus = true;
        this.priorityPopover()?.hide();
    }

    protected choose(priorityId: string | null): void {
        if (this.disabled()) return;
        this.restoreFocus = true;
        this.prioritySelected.emit(priorityId);
        this.priorityPopover()?.hide();
    }
}
