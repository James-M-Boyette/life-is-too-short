import { CdkDrag } from '@angular/cdk/drag-drop';
import { CommonModule } from '@angular/common';
import {
    afterRenderEffect,
    Component,
    computed,
    effect,
    type ElementRef,
    EventEmitter,
    inject,
    input,
    output,
    Output,
    signal,
    viewChild,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';

import {
    IconCalendar,
    IconCalendarClock,
    IconCheck,
    IconChevronDown,
    IconChevronRight,
    IconDots,
    IconFlag,
    IconFolder,
    IconInbox,
    IconMenu2,
    IconPencil,
    IconPlayerPause,
    IconRepeat,
    IconTrash,
    IconX,
    type TablerIcon,
    TablerIconComponent,
} from '@tabler/icons-angular';

import type { MenuItem, TreeNode } from 'primeng/api';
import { ButtonModule } from 'primeng/button';
import { TieredMenu, TieredMenuModule } from 'primeng/tieredmenu';
import { TagModule } from 'primeng/tag';
import { TooltipModule } from 'primeng/tooltip';
import { TreeSelect, TreeSelectModule } from 'primeng/treeselect';

import type { Project, ProjectNode } from '@/features/projects/models/project.model';
import {
    findTreeNodeByKey,
    toProjectTreeNodes,
} from '@/features/projects/utils/project-tree-node.util';
import { TaskDescriptionComponent } from '@/features/tasks/components/task-description/task-description.component';
import type {
    TaskContent,
    TaskContentChange,
    TaskContentFeedback,
} from '@/features/tasks/models/task-content.model';
import type {
    TaskDateField,
    TaskScheduleRequest,
} from '@/features/tasks/models/task-schedule.model';
import type { Task } from '@/features/tasks/models/tasks.model';
import type { TaskPriority } from '@/features/tasks/models/task-priority.model';
import type { MaterializedTaskAction } from '@/features/tasks/models/recurring-task-action.model';
import type { TaskRepeatRequested } from '@/features/tasks/models/task-repeat-request.model';
import type { RecurringTask } from '@/features/tasks/recurrence/recurrence-read.model';
import type {
    RecurringTaskActionContext,
    RecurringTaskActionRequest,
} from '@/features/tasks/models/recurring-task-action.model';
import { isExpiredReplaceOccurrence } from '@/features/tasks/recurrence/recurrence-lifecycle.util';
import { taskPriorityIcon } from '@/features/tasks/utils/task-priority.util';
import { CalendarClockService } from '@/shared/services/calendar-clock.service';
import { parseLocalDate } from '@/shared/utils/date.util';

import { TaskContentEditorComponent } from '../task-content-editor/task-content-editor.component';
import { TaskPriorityBadgeComponent } from '../task-priority-badge/task-priority-badge.component';

interface TaskRowMenuItem extends MenuItem {
    readonly priorityBackgroundColor?: string;
    readonly priorityTextColor?: string;
    readonly priorityIcon?: TablerIcon | null;
    readonly selected?: boolean;
    readonly displayLabel?: string;
}

@Component({
    standalone: true,
    imports: [
        TablerIconComponent,
        CommonModule,
        RouterLink,
        ButtonModule,
        TieredMenuModule,
        TooltipModule,
        FormsModule,
        TagModule,
        TreeSelectModule,
        CdkDrag,
        TaskDescriptionComponent,
        TaskContentEditorComponent,
        TaskPriorityBadgeComponent,
    ],
    selector: 'app-task-row',
    templateUrl: './task-row.component.html',
    styleUrls: ['./task-row.component.scss'],
})
export class TaskRowComponent {
    protected readonly calendarClock = inject(CalendarClockService);

    readonly task = input.required<Task>(); // The current task
    readonly priorities = input<readonly TaskPriority[]>([]);
    readonly project = input<Project | null>(null); // The project that the current task belongs to (if any)
    readonly projects = input<ProjectNode[]>([]); // The list of all *possible* projects (for the project dropdown)
    disabled = input<boolean>(false);
    readonly contentFeedback = input<TaskContentFeedback | null>(null);
    readonly draggable = input(false);
    readonly recurrenceEnabled = input(false);
    readonly recurrenceActionContext = input<RecurringTaskActionContext | null>(null);
    readonly hasPendingSeriesOperation = input<((seriesId: string) => boolean) | null>(null);
    readonly materializedAction = input<MaterializedTaskAction | null>(null);

    @Output() toggleDone = new EventEmitter<Task>();
    @Output() remove = new EventEmitter<string>();
    readonly scheduleRequested = output<TaskScheduleRequest>();
    readonly contentSaved = output<TaskContentChange>();
    readonly priorityChange = output<{ taskId: string; priorityId: string | null }>();
    readonly projectChange = output<{
        task: Task;
        projectId: string | null;
    }>();
    readonly repeatRequested = output<TaskRepeatRequested>();
    readonly recurringActionRequested = output<RecurringTaskActionRequest>();
    readonly materializedActionHandled = output<string>();

    private readonly pencilButton = viewChild<ElementRef<HTMLButtonElement>>('pencilButton');
    private readonly scheduleButton = viewChild<ElementRef<HTMLButtonElement>>('scheduleButton');
    private readonly titleButton = viewChild<ElementRef<HTMLButtonElement>>('titleButton');
    private readonly moreActionsButton =
        viewChild<ElementRef<HTMLButtonElement>>('moreActionsButton');
    private readonly projectSelect = viewChild<TreeSelect>('projectSelect');
    private readonly projectSelector = viewChild<ElementRef<HTMLElement>>('projectSelector');
    protected readonly actionsMenu = viewChild<TieredMenu>('actionsMenu');

    protected readonly editing = signal(false);
    protected readonly initialFocus = signal<'title' | 'description'>('title');
    private restoreFocus: 'title' | 'pencil' | 'actions' = 'actions';
    private restoreMenuFocus = true;
    private configuredActionsMenu: TieredMenu | null = null;
    private originalActionsMenuMouseEnter: TieredMenu['onItemMouseEnter'] | null = null;
    private readonly contentEditBaseline = signal(0);
    protected readonly movingProject = signal(false);

    // Keep CDK's movement threshold. A short touch hold lets an ordinary swipe scroll first.
    protected readonly dragStartDelay = { mouse: 0, touch: 200 };

    protected readonly contentError = computed(() => {
        const result = this.contentFeedback();
        return result && result.attemptId > this.contentEditBaseline() ? result.error : null;
    });

    protected readonly projectOptions = computed(() => toProjectTreeNodes(this.projects()));
    protected readonly recurring = computed(
        () => !!(this.task() as Partial<RecurringTask>).recurring_series_id,
    );

    protected readonly selectedProjectNode = computed(() => {
        const projectId = this.task().project_id;

        if (!projectId) {
            return null;
        }

        return findTreeNodeByKey(this.projectOptions(), projectId);
    });

    protected readonly projectName = computed(() => {
        const id = this.task().project_id;
        if (!id) return 'Inbox';
        return this.project()?.id === id
            ? this.project()!.name
            : (this.selectedProjectNode()?.label ?? 'Project unavailable');
    });

    protected readonly isDueOverdue = computed(() => {
        const task = this.task();
        const dueDate = task.due_date;

        return !task.is_done && dueDate !== null && dueDate < this.calendarClock.today();
    });

    protected readonly plannedDate = computed(() => parseLocalDate(this.task().planned_date));

    protected readonly dueDate = computed(() => parseLocalDate(this.task().due_date));

    protected readonly priority = computed(
        () => this.priorities().find((item) => item.id === this.task().priority_id) ?? null,
    );

    protected readonly menuItems = computed<MenuItem[]>(() => [
        ...(this.recurring() && this.recurrenceEnabled() && this.recurrenceActionContext()
            ? this.recurringMenuItems()
            : this.ordinaryMenuItems()),
    ]);

    protected onPrioritySelected(priorityId: string | null): void {
        this.priorityChange.emit({ taskId: this.task().id, priorityId });
        if (priorityId === null) {
            setTimeout(
                () => this.moreActionsButton()?.nativeElement.focus({ preventScroll: true }),
                0,
            );
        }
    }

    private ordinaryMenuItems(): MenuItem[] {
        return [
            ...this.priorityMenuItems(),
            {
                label: 'Edit task',
                tablerIcon: IconPencil,
                disabled: this.disabled() || !!this.contentFeedback()?.pending || this.editing(),
                command: () => this.startEdit('title'),
            },
            {
                label: 'Move to project',
                tablerIcon: IconFolder,
                disabled: this.disabled() || this.editing(),
                command: () => {
                    if (!this.disabled() && !this.editing()) this.movingProject.set(true);
                },
            },
            ...(this.recurrenceEnabled() &&
            !this.task().is_done &&
            this.task().status !== 'done' &&
            !this.task().completed_at &&
            !this.recurring()
                ? [
                      {
                          label: 'Repeat…',
                          tablerIcon: IconRepeat,
                          disabled: this.disabled() || this.editing(),
                          command: () => {
                              if (!this.disabled() && !this.editing()) {
                                  this.restoreMenuFocus = false;
                                  this.repeatRequested.emit({
                                      task: this.task(),
                                      trigger: this.moreActionsButton()
                                          ?.nativeElement as HTMLButtonElement,
                                  });
                              }
                          },
                      },
                  ]
                : []),
            ...(!this.recurring()
                ? [
                      {
                          label: 'Delete task',
                          tablerIcon: IconTrash,
                          // PrimeNG applies these item-local tokens to both pointer and active-descendant focus states.
                          // Inline item styling follows the popup when it is appended to body.
                          style: {
                              '--p-tieredmenu-item-color': 'var(--color-status-danger)',
                              '--p-tieredmenu-item-icon-color': 'var(--color-status-danger)',
                              '--p-tieredmenu-item-focus-color': 'var(--color-status-danger-hover)',
                              '--p-tieredmenu-item-icon-focus-color':
                                  'var(--color-status-danger-hover)',
                              '--p-tieredmenu-item-focus-background':
                                  'var(--color-status-danger-soft)',
                          },
                          disabled: this.disabled() || this.editing(),
                          command: () => {
                              if (!this.disabled() && !this.editing()) {
                                  this.moreActionsButton()?.nativeElement.focus();
                                  this.remove.emit(this.task().id);
                              }
                          },
                      },
                  ]
                : []),
        ];
    }

    private recurringMenuItems(): MenuItem[] {
        const context = this.recurrenceActionContext();
        if (!context) return this.ordinaryMenuItems();
        const disabled = this.disabled() || this.editing();
        const taskItems: MenuItem[] = [
            { label: 'This occurrence', tablerIcon: IconRepeat, disabled: true },
            ...this.priorityMenuItems(),
            {
                label: 'Edit task',
                tablerIcon: IconPencil,
                disabled: disabled || !!this.contentFeedback()?.pending,
                command: () => this.startEdit('title'),
            },
            {
                label: 'Move to project',
                tablerIcon: IconFolder,
                disabled,
                command: () => {
                    if (!disabled) this.movingProject.set(true);
                },
            },
        ];
        const task = this.task() as Partial<RecurringTask>;
        if (task.recurrence_outcome === 'pending' && !isExpiredReplaceOccurrence(this.task())) {
            taskItems.push({
                label: 'Skip occurrence',
                tablerIcon: IconX,
                disabled,
                command: () => this.emitRecurringAction('skip'),
            });
        }
        const seriesActions: MenuItem[] = [
            ...(this.hasPendingSeriesOperationAvailable()
                ? [
                      {
                          label: 'Retry pending repetition change',
                          tablerIcon: IconRepeat,
                          disabled,
                          command: () => this.emitRecurringAction('retry-series'),
                      },
                  ]
                : []),
            ...(context.series.state === 'active'
                ? [
                      {
                          label: 'Edit repetition',
                          tablerIcon: IconRepeat,
                          disabled,
                          command: () => this.emitRecurringAction('edit-repetition'),
                      },
                      {
                          label: 'Pause repetition',
                          tablerIcon: IconPlayerPause,
                          disabled,
                          command: () => this.emitRecurringAction('pause'),
                      },
                  ]
                : context.series.state === 'paused'
                  ? [
                        {
                            label: 'Resume repetition',
                            tablerIcon: IconRepeat,
                            disabled,
                            command: () => this.emitRecurringAction('resume'),
                        },
                    ]
                  : []),
            ...(context.series.state !== 'ended'
                ? [
                      {
                          label: 'End repetition',
                          tablerIcon: IconTrash,
                          disabled,
                          command: () => this.emitRecurringAction('end'),
                          style: {
                              '--p-tieredmenu-item-color': 'var(--color-status-danger)',
                              '--p-tieredmenu-item-icon-color': 'var(--color-status-danger)',
                              '--p-tieredmenu-item-focus-color': 'var(--color-status-danger-hover)',
                              '--p-tieredmenu-item-icon-focus-color':
                                  'var(--color-status-danger-hover)',
                              '--p-tieredmenu-item-focus-background':
                                  'var(--color-status-danger-soft)',
                          },
                      },
                  ]
                : []),
        ];
        if (seriesActions.length === 0) return taskItems;
        return [
            ...taskItems,
            { separator: true },
            { label: 'Repetition', tablerIcon: IconRepeat, disabled: true },
            ...seriesActions,
        ];
    }

    private priorityMenuItems(): MenuItem[] {
        const priorities = [...this.priorities()]
            .filter((priority) => !priority.archived_at)
            .sort((left, right) => left.sort_order - right.sort_order);
        if (!priorities.length) return [];
        const current = this.task().priority_id ?? null;
        const disabled = this.disabled() || this.editing();
        const options: TaskRowMenuItem[] = [
            ...priorities.map((priority) => ({
                label: `${priority.name}${current === priority.id ? ', selected' : ''}`,
                displayLabel: priority.name,
                priorityBackgroundColor: priority.background_color,
                priorityTextColor: priority.text_color,
                priorityIcon: taskPriorityIcon(priority.icon_identifier),
                selected: current === priority.id,
                disabled,
                command: () => this.setPriority(priority.id),
            })),
            { separator: true },
            {
                label: `No priority${current === null ? ', selected' : ''}`,
                displayLabel: 'No priority',
                priorityIcon: IconX,
                selected: current === null,
                disabled,
                command: () => this.setPriority(null),
            },
        ];
        return [
            {
                label: 'Priority',
                tablerIcon: IconFlag,
                items: options,
            },
        ];
    }

    private setPriority(priorityId: string | null): void {
        if (this.disabled() || this.editing()) return;
        this.priorityChange.emit({ taskId: this.task().id, priorityId });
    }

    private emitRecurringAction(action: RecurringTaskActionRequest['action']): void {
        const context = this.recurrenceActionContext();
        if (!context || this.disabled() || this.editing()) return;
        this.restoreMenuFocus = false;
        this.recurringActionRequested.emit({
            action,
            taskId: this.task().id,
            seriesId: context.series.id,
            trigger: this.moreActionsButton()?.nativeElement as HTMLButtonElement,
        });
    }

    protected outcomeMutationDisabled(): boolean {
        return isExpiredReplaceOccurrence(this.task());
    }

    private hasPendingSeriesOperationAvailable(): boolean {
        const seriesId = this.recurrenceActionContext()?.series.id;
        return !!seriesId && this.hasPendingSeriesOperation()?.(seriesId) === true;
    }

    protected readonly icons = {
        menu2: IconMenu2,
        calendarClock: IconCalendarClock,
        check: IconCheck,
        chevronRight: IconChevronRight,
        dots: IconDots,
        x: IconX,
        folder: IconFolder,
        inbox: IconInbox,
        calendar: IconCalendar,
        flag: IconFlag,
        repeat: IconRepeat,
        pencil: IconPencil,
        chevronDown: IconChevronDown,
    };

    constructor() {
        let handledActionId: string | null = null;
        effect(() => {
            const action = this.materializedAction();
            const task = this.task();
            if (!action || action.taskId !== task.id || action.requestId === handledActionId)
                return;

            const recurring = task as Partial<RecurringTask>;
            const context = this.recurrenceActionContext();
            if (
                !this.recurrenceEnabled() ||
                !context ||
                context.series.id !== action.seriesId ||
                context.originRule?.id !== action.ruleVersionId ||
                recurring.recurring_series_id !== action.seriesId ||
                recurring.recurrence_rule_id !== action.ruleVersionId ||
                recurring.recurrence_index !== action.slotIndex ||
                recurring.original_scheduled_date !== action.originalScheduledDate ||
                recurring.recurrence_outcome !== 'pending' ||
                task.is_done ||
                task.status === 'done' ||
                task.completed_at !== null ||
                this.disabled()
            ) {
                handledActionId = action.requestId;
                this.materializedActionHandled.emit(action.requestId);
                return;
            }

            if (action.action === 'edit') {
                this.startEdit('title', 'pencil');
            } else if (action.action === 'reschedule') {
                const anchor = this.scheduleButton()?.nativeElement;
                if (!anchor) return;
                this.scheduleRequested.emit({
                    taskId: task.id,
                    event: new Event('click'),
                    anchor,
                    field: action.dateField,
                });
            } else {
                this.movingProject.set(true);
            }
            handledActionId = action.requestId;
            this.materializedActionHandled.emit(action.requestId);
        });

        let editingOwner: string | null = null;
        effect(() => {
            const task = this.task();
            const owner = task.user_id + ':' + task.id;
            if (editingOwner !== null && editingOwner !== owner) {
                this.editing.set(false);
                this.projectSelect()?.hide();
                this.movingProject.set(false);
            }
            editingOwner = owner;
            const result = this.contentFeedback();
            if (
                this.editing() &&
                result &&
                result.attemptId > this.contentEditBaseline() &&
                !result.pending &&
                !result.error
            ) {
                this.editing.set(false);
            }
        });

        let wasMovingProject = false;
        afterRenderEffect(() => {
            const moving = this.movingProject();
            const select = this.projectSelect();
            if (moving && !wasMovingProject && select) {
                this.projectSelector()
                    ?.nativeElement.querySelector<HTMLElement>('[role="combobox"]')
                    ?.focus();
                select.show();
            }
            if (!moving && wasMovingProject) this.moreActionsButton()?.nativeElement.focus();
            wasMovingProject = moving;
        });

        let wasEditing = false;
        afterRenderEffect(() => {
            const editing = this.editing();
            const button = this.moreActionsButton();
            if (!editing && wasEditing) {
                const target =
                    this.restoreFocus === 'title'
                        ? this.titleButton()
                        : this.restoreFocus === 'pencil'
                          ? this.pencilButton()
                          : button;
                const destination = target?.nativeElement;
                (destination && getComputedStyle(destination).display !== 'none'
                    ? destination
                    : button?.nativeElement
                )?.focus();
            }
            wasEditing = editing;
        });
    }

    protected protectCardInteraction(event: Event): void {
        if (!this.draggable() || this.disabled() || this.editing() || this.movingProject()) {
            return;
        }
        const target = event.target;
        if (!(target instanceof Element) || target.closest('.task-drag-handle')) {
            return;
        }
        if (
            target.closest(
                'button, a, input, textarea, select, [role="button"], [role="combobox"], [contenteditable], p-treeselect, app-task-description',
            )
        ) {
            // This listener is on a child of cdkDrag, so interactive starts never reach its root listener.
            // Do not preventDefault: native focus, clicks, selection, and scrolling stay available.
            event.stopPropagation();
        }
    }

    protected startEdit(
        focus: 'title' | 'description' = 'title',
        restoreFocus: 'title' | 'pencil' | 'actions' = 'actions',
    ): void {
        if (this.disabled() || this.contentFeedback()?.pending || this.editing()) {
            return;
        }
        this.initialFocus.set(focus);
        this.restoreFocus = restoreFocus;
        this.contentEditBaseline.set(this.contentFeedback()?.attemptId ?? 0);
        this.editing.set(true);
    }

    protected cancelEdit(): void {
        if (!this.contentFeedback()?.pending) this.editing.set(false);
    }

    protected saveContent(content: TaskContent): void {
        if (this.disabled() || this.contentFeedback()?.pending || !this.editing()) {
            return;
        }
        if (
            content.title === this.task().title &&
            content.description === this.task().description
        ) {
            this.editing.set(false);
            return;
        }
        this.contentSaved.emit({ task: this.task(), ...content });
    }

    protected openSchedule(event: Event, field?: TaskDateField): void {
        if (this.disabled() || this.editing()) {
            return;
        }
        this.restoreMenuFocus = false;
        this.scheduleRequested.emit({
            taskId: this.task().id,
            event,
            anchor: event.currentTarget as HTMLElement,
            ...(field ? { field } : {}),
        });
    }

    protected openActions(event: Event): void {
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

    protected onActionsMenuShow(): void {
        const menu = this.actionsMenu();
        if (menu) {
            const hoverAvailable =
                window.matchMedia('(hover: hover) and (pointer: fine)').matches &&
                !menu.queryMatches();
            if (this.configuredActionsMenu !== menu) {
                this.configuredActionsMenu = menu;
                this.originalActionsMenuMouseEnter = menu.onItemMouseEnter.bind(menu);
                menu.onItemMouseEnter = (event) => {
                    // Touch browsers can dispatch mouseenter before click. PrimeNG's mobile path
                    // updates its focused item without opening the submenu, so the following tap
                    // sees that item as selected and closes it. Keep hover handling for fine
                    // pointers and let touch input use the click path only.
                    if (
                        window.matchMedia('(hover: hover) and (pointer: fine)').matches &&
                        !menu.queryMatches()
                    ) {
                        this.originalActionsMenuMouseEnter?.(event);
                    }
                };
            }
            // PrimeNG gates hover until the first submenu interaction; enable it for mouse users.
            menu.dirty = hoverAvailable;
        }
    }

    protected onActionsMenuHide(): void {
        if (this.restoreMenuFocus && this.moreActionsButton()?.nativeElement.isConnected) {
            this.moreActionsButton()?.nativeElement.focus();
        }
    }

    protected onProjectChange(project: TreeNode | null): void {
        if (this.disabled() || this.editing()) {
            return;
        }
        this.projectChange.emit({
            task: this.task(),
            projectId: project?.key ?? null,
        });
        if (this.movingProject()) {
            this.projectSelect()?.hide();
            this.finishProjectMove();
        }
    }

    protected finishProjectMove(): void {
        this.movingProject.set(false);
    }
}
