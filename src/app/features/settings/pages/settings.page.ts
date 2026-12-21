import { Component, computed, inject, signal } from '@angular/core';
import {
    CdkDrag,
    CdkDragDrop,
    CdkDragHandle,
    CdkDropList,
    moveItemInArray,
} from '@angular/cdk/drag-drop';
import { FormsModule } from '@angular/forms';
import { IconGripVertical, TablerIconComponent } from '@tabler/icons-angular';
import { ButtonModule } from 'primeng/button';
import { DialogModule } from 'primeng/dialog';
import { InputTextModule } from 'primeng/inputtext';
import { SelectModule } from 'primeng/select';
import { TooltipModule } from 'primeng/tooltip';

import type { TaskPriority } from '@/features/tasks/models/task-priority.model';
import type { TaskPriorityDefinitionUpdate } from '@/features/tasks/state/task-priority.queries';
import { TasksStore } from '@/features/tasks/state/tasks.store';
import {
    hasWcagAaContrast,
    TASK_PRIORITY_ICON_OPTIONS,
    taskPriorityIcon,
} from '@/features/tasks/utils/task-priority.util';

@Component({
    selector: 'app-settings-page',
    standalone: true,
    imports: [
        CdkDrag,
        CdkDragHandle,
        CdkDropList,
        FormsModule,
        TablerIconComponent,
        ButtonModule,
        DialogModule,
        InputTextModule,
        SelectModule,
        TooltipModule,
    ],
    templateUrl: './settings.page.html',
    styleUrl: './settings.page.scss',
})
export class SettingsPage {
    protected readonly store = inject(TasksStore);
    protected readonly gripIcon = IconGripVertical;
    protected readonly iconOptions = [...TASK_PRIORITY_ICON_OPTIONS];
    protected readonly orderedPriorities = computed(() =>
        this.store
            .priorities()
            .filter((priority) => priority.archived_at === null)
            .sort((left, right) => left.sort_order - right.sort_order),
    );
    protected readonly currentDefaultName = computed(
        () =>
            this.orderedPriorities().find((priority) => priority.is_default)?.name ?? 'Unavailable',
    );
    protected readonly editingPriorityId = signal<string | null>(null);
    protected readonly editingRevision = signal<number | null>(null);
    protected readonly dialogVisible = signal(false);
    protected readonly draftName = signal('');
    protected readonly draftTextColor = signal('#FFFFFF');
    protected readonly draftBackgroundColor = signal('#176C84');
    protected readonly draftIcon = signal<string | null>(null);
    protected readonly draftIsDefault = signal(false);
    protected readonly localValidationMessage = signal<string | null>(null);
    protected readonly nameValid = computed(() => {
        const name = this.draftName().trim();
        return (
            name.length >= 1 &&
            name.length <= 50 &&
            !this.orderedPriorities().some(
                (priority) =>
                    priority.id !== this.editingPriorityId() &&
                    priority.name.toLocaleLowerCase() === name.toLocaleLowerCase(),
            )
        );
    });
    protected readonly contrastValid = computed(() =>
        hasWcagAaContrast(this.draftTextColor(), this.draftBackgroundColor()),
    );
    protected readonly canSave = computed(
        () => this.nameValid() && this.contrastValid() && !this.store.prioritySettingsSaving(),
    );

    protected openEditor(priority: TaskPriority): void {
        this.editingPriorityId.set(priority.id);
        this.editingRevision.set(this.store.prioritySettingsRevision());
        this.draftName.set(priority.name);
        this.draftTextColor.set(priority.text_color);
        this.draftBackgroundColor.set(priority.background_color);
        this.draftIcon.set(priority.icon_identifier);
        this.draftIsDefault.set(priority.is_default);
        this.localValidationMessage.set(null);
        this.store.prioritySettingsError.set(null);
        this.dialogVisible.set(true);
    }

    protected closeEditor(): void {
        if (!this.store.prioritySettingsSaving()) {
            this.dialogVisible.set(false);
            this.editingRevision.set(null);
        }
    }

    protected iconFor(priority: TaskPriority) {
        return taskPriorityIcon(priority.icon_identifier);
    }

    protected draftIconView() {
        return taskPriorityIcon(this.draftIcon());
    }

    protected async saveEditor(): Promise<void> {
        const targetId = this.editingPriorityId();
        const expectedRevision = this.editingRevision();
        if (!targetId || expectedRevision === null || !this.canSave()) return;
        if (expectedRevision !== this.store.prioritySettingsRevision()) {
            this.store.prioritySettingsError.set(
                'Priority settings changed while you were editing. Reload the latest settings before saving again.',
            );
            return;
        }
        const updated = this.orderedPriorities().map((priority, index) => ({
            id: priority.id,
            name: priority.id === targetId ? this.draftName().trim() : priority.name,
            sort_order: index,
            text_color:
                priority.id === targetId
                    ? this.draftTextColor().toUpperCase()
                    : priority.text_color,
            background_color:
                priority.id === targetId
                    ? this.draftBackgroundColor().toUpperCase()
                    : priority.background_color,
            icon_identifier: priority.id === targetId ? this.draftIcon() : priority.icon_identifier,
            is_default: this.draftIsDefault() ? priority.id === targetId : priority.is_default,
        }));
        if (updated.filter((priority) => priority.is_default).length !== 1) {
            this.localValidationMessage.set('Choose one priority as the default.');
            return;
        }
        try {
            await this.store.savePrioritySettings(
                updated,
                this.store.autoAssignDefaultPriority(),
                expectedRevision,
            );
            this.dialogVisible.set(false);
            this.editingRevision.set(null);
        } catch {
            // TasksStore owns the current-session error signal; keep the draft open for retry.
        }
    }

    protected async setAutomaticAssignment(event: Event): Promise<void> {
        const checkbox = event.currentTarget as HTMLInputElement;
        const nextValue = checkbox.checked;
        try {
            await this.store.savePrioritySettings(this.currentDefinitions(), nextValue);
        } catch {
            // Restore the native checkbox because its click changed the DOM before persistence.
            checkbox.checked = this.store.autoAssignDefaultPriority();
        }
    }

    protected async reloadSettings(): Promise<void> {
        this.closeEditor();
        this.localValidationMessage.set(null);
        await this.store.retryTaskPriorities();
    }

    protected async movePriority(event: CdkDragDrop<TaskPriority[]>): Promise<void> {
        if (event.previousIndex === event.currentIndex || this.store.prioritySettingsSaving())
            return;
        const reordered = [...this.orderedPriorities()];
        moveItemInArray(reordered, event.previousIndex, event.currentIndex);
        try {
            await this.store.savePrioritySettings(
                reordered.map((priority, index) => ({
                    ...this.definition(priority),
                    sort_order: index,
                })),
                this.store.autoAssignDefaultPriority(),
            );
        } catch {
            // The store retains the last accepted server order and exposes the error below.
        }
    }

    protected async moveByButton(priorityId: string, direction: -1 | 1): Promise<void> {
        if (this.store.prioritySettingsSaving()) return;
        const reordered = [...this.orderedPriorities()];
        const index = reordered.findIndex((priority) => priority.id === priorityId);
        const nextIndex = index + direction;
        if (index < 0 || nextIndex < 0 || nextIndex >= reordered.length) return;
        moveItemInArray(reordered, index, nextIndex);
        try {
            await this.store.savePrioritySettings(
                reordered.map((priority, position) => ({
                    ...this.definition(priority),
                    sort_order: position,
                })),
                this.store.autoAssignDefaultPriority(),
            );
        } catch {
            // The store retains the last accepted server order and exposes the error below.
        }
    }

    protected async retry(): Promise<void> {
        await this.store.retryTaskPriorities();
    }

    private currentDefinitions(): TaskPriorityDefinitionUpdate[] {
        return this.orderedPriorities().map((priority, index) => ({
            ...this.definition(priority),
            sort_order: index,
        }));
    }

    private definition(priority: TaskPriority): TaskPriorityDefinitionUpdate {
        return {
            id: priority.id,
            name: priority.name,
            sort_order: priority.sort_order,
            text_color: priority.text_color,
            background_color: priority.background_color,
            icon_identifier: priority.icon_identifier,
            is_default: priority.is_default,
        };
    }
}
