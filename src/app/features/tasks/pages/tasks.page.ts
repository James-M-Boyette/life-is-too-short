import { BreakpointObserver } from '@angular/cdk/layout';
import { CommonModule } from '@angular/common';
import {
    Component,
    signal,
    inject,
    computed,
    input,
    effect,
    afterRenderEffect,
    viewChild,
    ElementRef,
    DestroyRef,
} from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { NavigationStart, Router } from '@angular/router';

import {
    IconAlertTriangle,
    IconCalendar,
    IconCalendarMinus,
    IconChevronDown,
    IconChevronRight,
    IconDots,
    IconLayoutGrid,
    IconListCheck,
    IconPencil,
    IconPlus,
    IconTrash,
    TablerIconComponent,
} from '@tabler/icons-angular';

import type { MenuItem } from 'primeng/api';
import { ConfirmationService } from 'primeng/api';
import { ButtonModule } from 'primeng/button';
import { ConfirmDialogModule } from 'primeng/confirmdialog';
import { Menu, MenuModule } from 'primeng/menu';
import { Popover, PopoverModule } from 'primeng/popover';
import { map } from 'rxjs';

import { TaskListComponent } from '@/features/tasks/components/task-list/task-list.component';
import { TaskSchedulerComponent } from '@/features/tasks/components/task-scheduler/task-scheduler.component';
import { RepeatEditorComponent } from '@/features/tasks/components/repeat-editor/repeat-editor.component';
import { TasksHeaderComponent } from '@/features/tasks/components/tasks-header/tasks-header.component';

import type { TaskCreateContext } from '../models/task-create-context.model';
import type {
    TaskContentChange,
    TaskContentFeedback,
} from '@/features/tasks/models/task-content.model';
import type { TaskListGroup } from '@/features/tasks/models/task-list-group.model';
import type { TaskReorder } from '@/features/tasks/models/task-reorder.model';
import type { TaskScheduleDrop } from '@/features/tasks/models/task-schedule-drop.model';
import type {
    TaskDateField,
    TaskDateSelection,
    TaskScheduleRequest,
} from '@/features/tasks/models/task-schedule.model';
import type { TaskView } from '@/features/tasks/models/task-view.model';
import type { Task } from '@/features/tasks/models/tasks.model';
import type { TaskRepeatRequested } from '@/features/tasks/models/task-repeat-request.model';
import type { RecurringTaskConversionRule } from '@/features/tasks/recurrence/recurrence-conversion.model';

import { ProjectDialogService } from '@/features/projects/services/project-dialog.service';
import { ProjectsStore } from '@/features/projects/state/projects.store';
import { TaskCreateDialogService } from '@/features/tasks/services/task-create-dialog.service';
import { TasksStore } from '@/features/tasks/state/tasks.store';
import { TASK_SYNC_CONFIG } from '@/features/tasks/state/task-sync.config';
import { CalendarClockService } from '@/shared/services/calendar-clock.service';
import { AuthStore } from '@/shared/supabase/auth.store';

import {
    calculateTaskPosition,
    sortTasksByPosition,
} from '@/features/tasks/utils/task-ordering.util';
import { getTaskDisplayDate, getTaskDateGroup } from '@/features/tasks/utils/task-scheduling.util';
import { groupCompletedTasks } from '@/features/tasks/utils/task-completion.util';
import { addLocalDays, parseLocalDate } from '@/shared/utils/date.util';
import { MOBILE_LAYOUT_QUERY } from '@/shared/utils/mobile-layout';

@Component({
    standalone: true,
    imports: [
        TablerIconComponent,
        CommonModule,
        MenuModule,
        ButtonModule,
        TasksHeaderComponent,
        TaskListComponent,
        ConfirmDialogModule,
        PopoverModule,
        TaskSchedulerComponent,
        RepeatEditorComponent,
    ],
    providers: [ConfirmationService],
    templateUrl: './tasks.page.html',
    styleUrls: ['./tasks.page.scss'],
})
export class TasksPage {
    private readonly projectDialogs = inject(ProjectDialogService);
    private readonly breakpoints = inject(BreakpointObserver);
    // One viewport subscription per page; rows/lists receive the effective capability.
    protected readonly draggingAvailable = toSignal(
        this.breakpoints.observe(MOBILE_LAYOUT_QUERY).pipe(map((state) => !state.matches)),
        { initialValue: !this.breakpoints.isMatched(MOBILE_LAYOUT_QUERY) },
    );
    private readonly destroyRef = inject(DestroyRef);
    private readonly element = inject<ElementRef<HTMLElement>>(ElementRef);
    protected readonly auth = inject(AuthStore);
    protected readonly tasksStore = inject(TasksStore);
    protected readonly projectsStore = inject(ProjectsStore);
    protected readonly calendarClock = inject(CalendarClockService);
    private readonly confirmationService = inject(ConfirmationService);
    private readonly taskCreateDialog = inject(TaskCreateDialogService);
    private readonly router = inject(Router);
    private readonly taskSyncConfig = inject(TASK_SYNC_CONFIG);

    readonly view = input<TaskView>('all');
    readonly projectId = input<string | undefined>();
    protected get recurrenceEnabled(): boolean {
        return this.taskSyncConfig.recurrenceReadEnabled && this.taskSyncConfig.mode === 'api-only';
    }

    private readonly projectMenu = viewChild<Menu>('projectPageMenu');
    private readonly schedulePopover = viewChild<Popover>('schedulePopover');

    protected readonly viewedProject = computed(() =>
        this.view() === 'project'
            ? (this.projectsStore
                  .projects()
                  .find(
                      (project) =>
                          project.id === this.projectId() && project.user_id === this.auth.userId(),
                  ) ?? null)
            : null,
    );
    private projectMenuContext: {
        projectId: string;
        userId: string;
        url: string;
        trigger: HTMLElement;
    } | null = null;
    protected readonly projectMenuOpen = signal(false);
    private restoreProjectMenuFocus = true;
    protected readonly projectMenuItems: MenuItem[] = [
        {
            label: 'Edit project',
            tablerIcon: IconPencil,
            command: () => this.requestProjectDialog('edit'),
        },
        {
            label: 'Delete project',
            tablerIcon: IconTrash,
            command: () => this.requestProjectDialog('delete'),
            style: {
                '--p-menu-item-color': 'var(--color-status-danger)',
                '--p-menu-item-icon-color': 'var(--color-status-danger)',
                '--p-menu-item-focus-color': 'var(--color-status-danger-hover)',
                '--p-menu-item-icon-focus-color': 'var(--color-status-danger-hover)',
                '--p-menu-item-focus-background': 'var(--color-status-danger-soft)',
            },
        },
    ];
    readonly pageHeader = computed(() => {
        if (this.view() === 'all') {
            return 'All Tasks';
        } else if (this.view() === 'inbox') {
            return 'Inbox';
        } else if (this.view() === 'today') {
            return 'Today';
        } else if (this.view() === 'upcoming') {
            return 'Upcoming';
        } else if (this.view() === 'project') {
            const projectId = this.projectId();
            const project = this.projectsStore.projects().find((p) => p.id === projectId);
            return project ? project.name : 'Project';
        } else {
            return 'Tasks';
        }
    });

    readonly error = signal<string | null>(null);
    protected readonly contentFeedback = signal<Partial<Record<string, TaskContentFeedback>>>({});
    private contentAttempt = 0;
    private actionVersion = 0;

    protected readonly scheduleEntryField = signal<{ field: TaskDateField }>({
        field: 'planned_date',
    });
    private scheduleTrigger: HTMLElement | null = null;
    private readonly scheduleContext = signal<{
        taskId: string;
        userId: string;
        location: string;
    } | null>(null);
    private readonly repeatContext = signal<{ taskId: string; userId: string; url: string } | null>(
        null,
    );
    private repeatTrigger: HTMLButtonElement | null = null;
    private repeatTriggerOwner: string | null = null;
    private repeatTriggerUrl: string | null = null;
    private restoreRepeatFocus = false;
    protected readonly repeatSaving = signal(false);
    protected readonly repeatError = signal<string | null>(null);
    private repeatAttempt = 0;
    protected readonly activeRepeatTask = computed(() => {
        const context = this.repeatContext();
        if (!context || context.userId !== this.auth.userId() || context.url !== this.router.url)
            return null;
        const task = this.tasksStore
            .tasks()
            .find((item) => item.id === context.taskId && item.user_id === context.userId);
        if (!task) return null;
        const hasPendingRequest = this.tasksStore.hasPendingRecurringTaskConversion(task.id);
        const isLinkedRecurringTask = !!(task as Partial<{ recurring_series_id: string | null }>)
            .recurring_series_id;
        if (
            !hasPendingRequest &&
            (task.is_done || task.status === 'done' || task.completed_at || isLinkedRecurringTask)
        ) {
            return null;
        }
        return task;
    });
    protected readonly activeScheduleTask = computed(() => {
        const context = this.scheduleContext();
        if (!context || context.userId !== this.auth.userId()) return null;
        return (
            this.tasksStore
                .tasks()
                .find((task) => task.id === context.taskId && task.user_id === context.userId) ??
            null
        );
    });
    protected readonly persistedScheduleTask = signal<Task | null>(null);
    protected readonly scheduleSaving = signal(false);
    protected readonly scheduleError = signal<string | null>(null);
    protected readonly failedSchedule = signal<{
        taskId: string;
        userId: string;
        selection: TaskDateSelection;
        editorVersion: number;
    } | null>(null);
    private editorVersion = 0;
    private saveVersion = 0;
    private pendingScheduleSnapshot: Task | null = null;
    private restoreScheduleFocus = false;

    protected readonly todayLayout = signal<'focus' | 'planning'>('focus');
    protected readonly isTodayPlanning = computed(() => this.todayLayout() === 'planning');
    protected readonly reschedulingOverdue = signal(false);
    protected readonly overdueRescheduleError = signal<string | null>(null);
    protected readonly reschedulingUnscheduled = signal(false);
    protected readonly unscheduledRescheduleError = signal<string | null>(null);
    protected readonly clearingToday = signal(false);
    protected readonly clearTodayError = signal<string | null>(null);
    protected readonly clearableTodayTasks = computed(() =>
        this.todayTasks().filter((task) => task.planned_date !== null),
    );
    protected readonly bulkScheduleBusy = computed(
        () => this.reschedulingOverdue() || this.reschedulingUnscheduled() || this.clearingToday(),
    );

    protected readonly showCompleted = signal(false);
    protected readonly visibleTasks = computed(() => {
        const tasks = this.tasksStore.tasks();
        const view = this.view();

        switch (view) {
            case 'inbox':
                return sortTasksByPosition(
                    tasks.filter((task) => task.project_id === null),
                    'project_position',
                );

            case 'project': {
                const projectId = this.projectId();

                if (!projectId) {
                    return [];
                }

                return sortTasksByPosition(
                    tasks.filter((task) => task.project_id === projectId),
                    'project_position',
                );
            }

            case 'all':
            default:
                return tasks;
        }
    });
    protected readonly openTasks = computed(() =>
        this.visibleTasks().filter((task) => !task.is_done),
    );
    protected readonly completedTasks = computed(() =>
        this.visibleTasks().filter((task) => task.is_done),
    );
    protected readonly completedGroups = computed(() =>
        groupCompletedTasks(this.completedTasks(), this.calendarClock.today()),
    );
    protected readonly todayTasks = computed(() =>
        sortTasksByPosition(
            this.tasksStore
                .tasks()
                .filter(
                    (task) =>
                        !task.is_done &&
                        getTaskDateGroup(task, this.calendarClock.today()) === 'today',
                ),
            'planned_position',
        ),
    );
    protected readonly todayTaskGroups = computed<TaskListGroup[]>(() => {
        const today = this.calendarClock.today();
        const tasks = this.todayTasks();
        return [
            {
                id: 'planned-today',
                label: 'Planned for today',
                tasks: tasks.filter((task) => task.planned_date === today),
            },
            {
                id: 'due-today-unplanned',
                label: 'Due today · Not planned',
                tasks: tasks.filter(
                    (task) => task.planned_date === null && task.due_date === today,
                ),
            },
        ];
    });
    protected readonly unscheduledTasks = computed(() =>
        sortTasksByPosition(
            this.tasksStore
                .tasks()
                .filter(
                    (task) =>
                        !task.is_done &&
                        getTaskDateGroup(task, this.calendarClock.today()) === 'unscheduled',
                ),
            'planned_position',
        ),
    );
    protected readonly overdueTasks = computed(() =>
        this.tasksStore
            .tasks()
            .filter(
                (task) =>
                    !task.is_done &&
                    getTaskDateGroup(task, this.calendarClock.today()) === 'overdue',
            ),
    );
    protected readonly upcomingDays = computed(() => {
        const today = this.calendarClock.today();
        const tasks = this.tasksStore.tasks().filter((task) => !task.is_done);

        return [
            { label: 'Today', date: today },
            { label: 'Tomorrow', date: addLocalDays(today, 1) },
            { label: '', date: addLocalDays(today, 2) },
        ].map((day) => ({
            ...day,
            displayDate: parseLocalDate(day.date),
            tasks: sortTasksByPosition(
                tasks.filter((task) => getTaskDisplayDate(task) === day.date),
                'planned_position',
            ),
        }));
    });

    protected readonly todayDropLists = ['board-today', 'board-unscheduled', 'board-overdue'];
    protected readonly upcomingDropLists = [
        'board-upcoming-0',
        'board-upcoming-1',
        'board-upcoming-2',
    ];

    protected readonly icons = {
        alertTriangle: IconAlertTriangle,
        calendarMinus: IconCalendarMinus,
        listCheck: IconListCheck,
        layoutGrid: IconLayoutGrid,
        plus: IconPlus,
        calendar: IconCalendar,
        chevronDown: IconChevronDown,
        chevronRight: IconChevronRight,
        dots: IconDots,
    };

    constructor() {
        this.router.events.pipe(takeUntilDestroyed()).subscribe((event) => {
            if (event instanceof NavigationStart) {
                this.dismissProjectMenu(false);
                this.projectMenuContext = null;
                this.actionVersion++;
                this.error.set(null);
                this.confirmationService.close();
                this.closeRepeat(false);
            }
        });
        effect(() => {
            const project = this.viewedProject();
            const userId = this.auth.userId();
            if (
                this.projectMenuContext &&
                (project?.id !== this.projectMenuContext.projectId ||
                    userId !== this.projectMenuContext.userId)
            ) {
                this.dismissProjectMenu(false);
                this.projectMenuContext = null;
            }
        });
        let previousUser = this.auth.userId();
        effect(() => {
            const userId = this.auth.userId();
            if (userId !== previousUser) {
                previousUser = userId;
                this.actionVersion++;
                this.error.set(null);
                this.confirmationService.close();
                this.saveVersion++;
                this.contentFeedback.set({});
                this.scheduleSaving.set(false);
                this.scheduleContext.set(null);
                this.closeRepeat(false);
                this.persistedScheduleTask.set(null);
                this.scheduleError.set(null);
                this.failedSchedule.set(null);
                this.editorVersion++;
                this.pendingScheduleSnapshot = null;
                this.schedulePopover()?.hide();
            }
        });
        effect(() => {
            const task = this.activeScheduleTask();
            const context = this.scheduleContext();
            if (context && (!task || this.scheduleLocation(task) !== context.location)) {
                this.dismissSchedule();
            }
            if (task && !this.scheduleSaving()) this.persistedScheduleTask.set(task);
        });
        effect(() => {
            const context = this.repeatContext();
            if (context && !this.activeRepeatTask()) this.closeRepeat(false);
        });
        afterRenderEffect(() => {
            // Dates and page-level feedback can change layout while the Due editor stays open.
            this.activeScheduleTask();
            this.scheduleError();
            const popover = this.schedulePopover();
            if (popover?.overlayVisible && popover.container && popover.target?.isConnected)
                popover.align();
        });
        let hadRepeatDialog = false;
        afterRenderEffect(() => {
            const open = !!this.repeatContext();
            if (hadRepeatDialog && !open && this.restoreRepeatFocus) {
                const trigger = this.repeatTrigger;
                if (
                    trigger?.isConnected &&
                    this.auth.userId() === this.repeatTriggerOwner &&
                    this.router.url === this.repeatTriggerUrl
                ) {
                    trigger.focus();
                }
                this.repeatTrigger = null;
                this.restoreRepeatFocus = false;
            }
            hadRepeatDialog = open;
        });
    }

    protected toggleProjectMenu(event: MouseEvent): void {
        const project = this.viewedProject();
        const userId = this.auth.userId();
        if (!project || !userId) {
            return;
        }

        if (this.projectMenuOpen()) {
            this.dismissProjectMenu();
            return;
        }
        this.projectMenuContext = {
            projectId: project.id,
            userId,
            url: this.router.url,
            trigger: event.currentTarget as HTMLElement,
        };
        this.restoreProjectMenuFocus = true;
        this.projectMenuOpen.set(true);
        this.projectMenu()?.show(event);
    }

    private dismissProjectMenu(restore = true): void {
        this.restoreProjectMenuFocus = restore;
        this.projectMenu()?.hide();
    }

    protected projectMenuHidden(): void {
        const context = this.projectMenuContext;
        const focused = this.element.nativeElement.ownerDocument.activeElement;
        if (
            this.restoreProjectMenuFocus &&
            context?.trigger.isConnected &&
            (focused === this.element.nativeElement.ownerDocument.body ||
                this.projectMenu()?.container?.contains(focused))
        ) {
            context.trigger.focus({ preventScroll: true });
        }
        this.projectMenuContext = null;
        this.projectMenuOpen.set(false);
    }

    private requestProjectDialog(action: 'edit' | 'delete'): void {
        const context = this.projectMenuContext;
        this.dismissProjectMenu(false);
        if (
            !context ||
            context.projectId !== this.viewedProject()?.id ||
            context.userId !== this.auth.userId() ||
            context.url !== this.router.url
        ) {
            return;
        }

        this.projectMenuContext = null;
        this.projectDialogs.open({
            action,
            projectId: context.projectId,
            userId: context.userId,
            trigger: context.trigger,
            sourceUrl: context.url,
        });
    }

    protected openTaskDialog(context: TaskCreateContext): void {
        this.taskCreateDialog.open(context);
    }

    protected async refreshTaskList(): Promise<void> {
        const owner = this.auth.userId();
        if (!owner || this.tasksStore.loading() || this.tasksStore.mutating()) {
            return;
        }

        const version = ++this.actionVersion;
        this.error.set(null);
        try {
            await this.tasksStore.refreshTasks();
        } catch {
            this.reportActionFailure(
                owner,
                version,
                this.tasksStore.error() ??
                    'Could not refresh tasks. Check your connection and try again.',
            );
        }
    }

    protected async toggleTask(task: Task): Promise<void> {
        const owner = this.auth.userId();
        if (!owner || task.user_id !== owner || this.tasksStore.mutating()) {
            return;
        }

        const version = ++this.actionVersion;
        this.error.set(null);
        try {
            await this.tasksStore.toggleDone(task);
        } catch {
            this.reportActionFailure(
                owner,
                version,
                this.tasksStore.error() ?? 'Could not update task completion. Please try again.',
            );
        }
    }

    protected async changeTaskProject(change: {
        task: Task;
        projectId: string | null;
    }): Promise<void> {
        const owner = this.auth.userId();
        if (!owner || change.task.user_id !== owner || this.tasksStore.mutating()) {
            return;
        }

        const version = ++this.actionVersion;
        this.error.set(null);
        try {
            await this.tasksStore.updateProject(change.task, change.projectId);
        } catch {
            this.reportActionFailure(
                owner,
                version,
                this.tasksStore.error() ?? 'Could not move the task. Please try again.',
            );
        }
    }

    protected confirmDeleteTask(taskId: string): void {
        const owner = this.auth.userId();
        const version = this.actionVersion;
        if (
            !owner ||
            !this.tasksStore.tasks().some((task) => task.id === taskId && task.user_id === owner)
        ) {
            return;
        }

        this.confirmationService.confirm({
            header: 'Delete task?',
            message: `Are you sure you want to delete this task? \n
            This action cannot be undone.`,
            acceptLabel: 'Delete',
            rejectLabel: 'Cancel',
            acceptButtonStyleClass: 'p-button-danger',
            rejectButtonStyleClass: 'p-button-text',
            accept: () => {
                if (
                    owner === this.auth.userId() &&
                    version === this.actionVersion &&
                    !this.destroyRef.destroyed
                )
                    void this.deleteTask(taskId);
            },
        });
    }

    private async deleteTask(taskId: string): Promise<void> {
        const owner = this.auth.userId();
        if (
            !owner ||
            !this.tasksStore.tasks().some((task) => task.id === taskId && task.user_id === owner)
        ) {
            return;
        }

        const version = ++this.actionVersion;
        this.error.set(null);
        try {
            await this.tasksStore.remove(taskId);
        } catch {
            this.reportActionFailure(
                owner,
                version,
                this.tasksStore.error() ?? 'Could not delete the task. Please try again.',
            );
        }
    }

    private reportActionFailure(owner: string | null, version: number, message: string): void {
        if (
            !this.destroyRef.destroyed &&
            owner === this.auth.userId() &&
            version === this.actionVersion
        ) {
            this.error.set(message);
        }
    }

    protected async saveContent(change: TaskContentChange): Promise<void> {
        const userId = this.auth.userId();
        const task = this.tasksStore
            .tasks()
            .find((task) => task.id === change.task.id && task.user_id === userId);
        if (!task || this.tasksStore.mutating() || this.contentFeedback()[task.id]?.pending) {
            return;
        }

        this.actionVersion++;
        this.error.set(null);
        const attemptId = ++this.contentAttempt;
        const pending: TaskContentFeedback = { attemptId, pending: true, error: null };
        this.contentFeedback.update((states) => ({ ...states, [task.id]: pending }));
        let error: string | null = null;
        try {
            await this.tasksStore.updateContent(task, {
                title: change.title,
                description: change.description,
            });
        } catch {
            error =
                'Could not save the task content. The previous title and description have been restored.';
        }
        if (this.auth.userId() === userId && this.contentFeedback()[task.id] === pending) {
            this.contentFeedback.update((states) => ({
                ...states,
                [task.id]: { attemptId, pending: false, error },
            }));
        }
    }

    protected openSchedule(request: TaskScheduleRequest): void {
        const userId = this.auth.userId();
        const task = this.tasksStore
            .tasks()
            .find((task) => task.id === request.taskId && task.user_id === userId);
        if (!userId || !task) {
            return;
        }

        request.event.stopPropagation();
        const popover = this.schedulePopover();
        if (popover?.overlayVisible && this.scheduleContext()?.taskId === task.id) {
            if (request.field) {
                this.scheduleEntryField.set({ field: request.field });
                this.scheduleTrigger = request.anchor;
                popover.show(request.event, request.anchor);
                if (popover.container) popover.align();
            } else this.closeSchedule(request.event);
            return;
        }
        this.scheduleEntryField.set({ field: request.field ?? 'planned_date' });
        this.scheduleTrigger = request.anchor;
        const location = this.scheduleLocation(task);
        if (!location) {
            return;
        }

        this.editorVersion++;
        this.scheduleContext.set({ taskId: task.id, userId, location });
        this.persistedScheduleTask.set(
            this.pendingScheduleSnapshot?.id === task.id ? this.pendingScheduleSnapshot : task,
        );
        this.scheduleError.set(null);
        this.failedSchedule.set(null);
        this.restoreScheduleFocus = false;
        popover?.show(request.event, request.anchor);
        if (popover?.container) popover.align();
    }

    protected closeSchedule(event: Event): void {
        event.preventDefault();
        event.stopPropagation();
        this.dismissSchedule();
    }

    private dismissSchedule(): void {
        this.restoreScheduleFocus = true;
        this.schedulePopover()?.hide();
    }

    // Describe visibility, not placement: keep the board's planned_date ?? due_date rules intact.
    private scheduleLocation(task: Task): string | null {
        const view = this.view();
        const projectId = this.projectId();
        if (view === 'inbox' && task.project_id !== null) return null;
        if (view === 'project' && (!projectId || task.project_id !== projectId)) return null;
        const scope = `${view}:${projectId ?? ''}`;
        if (task.is_done) return this.showCompleted() ? `${scope}:completed` : null;
        if (view === 'today') {
            const group = getTaskDateGroup(task, this.calendarClock.today());
            if (group === 'future' || (!this.isTodayPlanning() && group !== 'today')) return null;
            return `${scope}:${this.todayLayout()}:${group}`;
        }
        if (view === 'upcoming') {
            const date = getTaskDisplayDate(task);
            return this.upcomingDays().some((day) => day.date === date) ? `${scope}:${date}` : null;
        }
        return `${scope}:open`;
    }

    protected onScheduleHidden(): void {
        if (this.schedulePopover()?.overlayVisible) {
            return;
        }

        const context = this.scheduleContext();
        const document = this.element.nativeElement.ownerDocument;
        const focused = document.activeElement;
        if (
            context?.userId === this.auth.userId() &&
            (this.restoreScheduleFocus ||
                focused === document.body ||
                focused?.closest('app-task-scheduler'))
        ) {
            const available = (button: HTMLElement) =>
                !(button as HTMLButtonElement).disabled &&
                getComputedStyle(button).display !== 'none';
            const trigger =
                this.scheduleTrigger?.isConnected && available(this.scheduleTrigger)
                    ? this.scheduleTrigger
                    : Array.from(
                          this.element.nativeElement.querySelectorAll<HTMLButtonElement>(
                              '[data-schedule-task-id]',
                          ),
                      ).find(
                          (button) =>
                              button.dataset['scheduleTaskId'] === context.taskId &&
                              available(button),
                      );
            (
                trigger ?? this.element.nativeElement.querySelector<HTMLElement>('.tasks-page')
            )?.focus();
        }
        this.scheduleContext.set(null);
        this.persistedScheduleTask.set(null);
        this.restoreScheduleFocus = false;
        this.scheduleTrigger = null;
    }

    protected openRepeat(request: TaskRepeatRequested): void {
        const userId = this.auth.userId();
        if (!this.recurrenceEnabled || !userId) return;
        const current = this.tasksStore
            .tasks()
            .find(
                (task) =>
                    task.id === request.task.id &&
                    task.user_id === userId &&
                    !task.is_done &&
                    task.status !== 'done' &&
                    !task.completed_at,
            );
        if (
            !current ||
            (current as Partial<{ recurring_series_id: string | null }>).recurring_series_id
        ) {
            return;
        }

        this.repeatAttempt++;
        this.repeatTrigger = request.trigger;
        this.repeatTriggerOwner = userId;
        this.repeatTriggerUrl = this.router.url;
        this.restoreRepeatFocus = false;
        this.repeatError.set(null);
        this.repeatContext.set({ taskId: current.id, userId, url: this.router.url });
    }

    protected async makeRecurring(rule: RecurringTaskConversionRule): Promise<void> {
        const context = this.repeatContext();
        const task = this.activeRepeatTask();
        if (
            !context ||
            !task ||
            this.tasksStore.hasPendingRecurringTaskConversion(task.id) ||
            (task as Partial<{ recurring_series_id: string | null }>).recurring_series_id ||
            task.is_done ||
            task.status === 'done' ||
            task.completed_at ||
            this.repeatSaving() ||
            this.tasksStore.mutating()
        )
            return;
        const attempt = ++this.repeatAttempt;
        this.repeatSaving.set(true);
        this.repeatError.set(null);
        try {
            await this.tasksStore.convertTaskToRecurring(task.id, rule);
            if (this.ownsRepeatAttempt(context, attempt)) this.closeRepeat(true);
        } catch (error: unknown) {
            if (this.ownsRepeatAttempt(context, attempt)) {
                this.repeatError.set(
                    error instanceof Error ? error.message : 'Could not make this task recurring.',
                );
            }
        } finally {
            if (this.ownsRepeatAttempt(context, attempt)) this.repeatSaving.set(false);
        }
    }

    protected async retryRecurringConversion(): Promise<void> {
        const context = this.repeatContext();
        if (
            !context ||
            !this.tasksStore.hasPendingRecurringTaskConversion(context.taskId) ||
            this.repeatSaving() ||
            this.tasksStore.mutating()
        ) {
            return;
        }
        const attempt = ++this.repeatAttempt;
        this.repeatSaving.set(true);
        this.repeatError.set(null);
        try {
            await this.tasksStore.retryRecurringTaskConversion(context.taskId);
            if (this.ownsRepeatAttempt(context, attempt)) this.closeRepeat(true);
        } catch (error: unknown) {
            if (this.ownsRepeatAttempt(context, attempt)) {
                this.repeatError.set(
                    error instanceof Error
                        ? error.message
                        : 'Could not confirm the original recurrence request.',
                );
            }
        } finally {
            if (this.ownsRepeatAttempt(context, attempt)) this.repeatSaving.set(false);
        }
    }

    protected closeRepeat(restoreFocus = true): void {
        const context = this.repeatContext();
        if (!context) return;
        this.restoreRepeatFocus =
            restoreFocus &&
            context.userId === this.auth.userId() &&
            context.url === this.router.url;
        this.repeatAttempt++;
        this.repeatSaving.set(false);
        this.repeatError.set(null);
        this.repeatContext.set(null);
    }

    private ownsRepeatAttempt(
        context: { taskId: string; userId: string; url: string },
        attempt: number,
    ): boolean {
        const active = this.repeatContext();
        return (
            this.repeatAttempt === attempt &&
            active?.taskId === context.taskId &&
            active.userId === context.userId &&
            active.url === context.url &&
            this.auth.userId() === context.userId &&
            this.router.url === context.url
        );
    }

    protected retrySchedule(): void {
        const failure = this.failedSchedule();
        if (
            !failure ||
            failure.userId !== this.auth.userId() ||
            failure.editorVersion !== this.editorVersion
        ) {
            return;
        }

        const task = this.tasksStore
            .tasks()
            .find((task) => task.id === failure.taskId && task.user_id === failure.userId);
        if (!task) {
            this.failedSchedule.set(null);
            this.scheduleError.set(
                'This task is no longer available. Its scheduling change cannot be retried.',
            );
            return;
        }
        void this.persistSchedule(task, failure.selection);
    }

    protected async saveSchedule(selection: TaskDateSelection): Promise<void> {
        const task = this.activeScheduleTask();
        const context = this.scheduleContext();
        if (
            !task ||
            !context ||
            this.scheduleSaving() ||
            this.tasksStore.mutating() ||
            this.bulkScheduleBusy()
        ) {
            return;
        }

        const operation = this.persistSchedule(task, selection);
        const destination = { ...task, [selection.field]: selection.date };
        if (
            selection.field === 'planned_date' ||
            this.scheduleLocation(destination) !== context.location
        ) {
            this.dismissSchedule();
        }
        await operation;
    }

    private async persistSchedule(task: Task, selection: TaskDateSelection): Promise<void> {
        if (this.scheduleSaving() || this.tasksStore.mutating() || this.bulkScheduleBusy()) return;
        if (task.user_id !== this.auth.userId()) return;
        if (task[selection.field] === selection.date) {
            this.scheduleError.set(null);
            this.failedSchedule.set(null);
            return;
        }
        this.actionVersion++;
        this.error.set(null);
        const version = ++this.saveVersion;
        const editorVersion = this.editorVersion;
        this.pendingScheduleSnapshot = task;
        this.scheduleSaving.set(true);
        this.scheduleError.set(null);
        this.failedSchedule.set(null);
        try {
            if (selection.field === 'planned_date') {
                await this.tasksStore.updatePlannedDate(task, selection.date);
            } else {
                await this.tasksStore.updateDueDate(task, selection.date);
            }
        } catch {
            if (
                version === this.saveVersion &&
                editorVersion === this.editorVersion &&
                this.auth.userId() === task.user_id
            ) {
                const field = selection.field === 'planned_date' ? 'planned' : 'due';
                if (
                    !this.tasksStore
                        .tasks()
                        .some(
                            (current) => current.id === task.id && current.user_id === task.user_id,
                        )
                )
                    return;
                this.scheduleError.set(
                    `Could not save the ${field} date for “${task.title}”. Your previous date has been restored.`,
                );
                this.failedSchedule.set({
                    taskId: task.id,
                    userId: task.user_id,
                    selection,
                    editorVersion,
                });
            }
        } finally {
            if (version === this.saveVersion) {
                this.pendingScheduleSnapshot = null;
                this.scheduleSaving.set(false);
            }
        }
    }

    protected setTodayLayout(layout: 'focus' | 'planning'): void {
        this.todayLayout.set(layout);
    }

    protected async rescheduleOverdueToToday(): Promise<void> {
        await this.updateGroupSchedule('overdue');
    }

    protected async rescheduleUnscheduledToToday(): Promise<void> {
        await this.updateGroupSchedule('unscheduled');
    }

    protected async clearTodaySchedule(): Promise<void> {
        await this.updateGroupSchedule('today');
    }

    private async updateGroupSchedule(group: 'overdue' | 'unscheduled' | 'today'): Promise<void> {
        if (
            this.view() !== 'today' ||
            !this.isTodayPlanning() ||
            this.bulkScheduleBusy() ||
            this.tasksStore.mutating()
        ) {
            return;
        }

        const tasks = [
            ...(group === 'today'
                ? this.clearableTodayTasks()
                : group === 'overdue'
                  ? this.overdueTasks()
                  : this.unscheduledTasks()),
        ];
        const rescheduling =
            group === 'today'
                ? this.clearingToday
                : group === 'overdue'
                  ? this.reschedulingOverdue
                  : this.reschedulingUnscheduled;
        const rescheduleError =
            group === 'today'
                ? this.clearTodayError
                : group === 'overdue'
                  ? this.overdueRescheduleError
                  : this.unscheduledRescheduleError;
        const plannedDate = group === 'today' ? null : this.calendarClock.today();
        const userId = this.auth.userId();
        this.actionVersion++;
        this.error.set(null);
        rescheduling.set(true);
        rescheduleError.set(null);
        let updated = 0;

        try {
            // Save in sequence so each task receives its own position in its destination list.
            for (const task of tasks) {
                if (this.auth.userId() !== userId) return;
                await this.tasksStore.updatePlannedDate(task, plannedDate);
                updated++;
            }
        } catch {
            if (this.auth.userId() === userId) {
                rescheduleError.set(
                    group === 'today'
                        ? `Cleared planned dates for ${updated} of ${tasks.length} tasks. Could not save the next task. Please try again.`
                        : `Rescheduled ${updated} of ${tasks.length} tasks. Could not save the next task. Please try again.`,
                );
            }
        } finally {
            rescheduling.set(false);
        }
    }

    protected async onTaskDropped(event: TaskScheduleDrop): Promise<void> {
        if (!this.draggingAvailable()) return;
        if (event.placement && this.tasksStore.mutating()) return;
        if (event.task.planned_date === event.plannedDate && !event.placement) {
            return;
        }

        const owner = this.auth.userId();
        if (event.task.user_id !== owner) return;
        const version = ++this.actionVersion;
        this.error.set(null);
        try {
            if (event.placement) {
                await this.tasksStore.updatePlannedDate(
                    event.task,
                    event.plannedDate,
                    event.placement,
                );
            } else {
                await this.tasksStore.updatePlannedDate(event.task, event.plannedDate);
            }
        } catch {
            this.reportActionFailure(
                owner,
                version,
                this.tasksStore.error() ?? 'Could not reschedule the task. Please try again.',
            );
        }
    }

    protected async onTaskReordered(event: TaskReorder): Promise<void> {
        if (!this.draggingAvailable()) return;
        const { task, previousIndex, currentIndex, tasks, field } = event;
        const owner = this.auth.userId();
        if (task.user_id !== owner) return;
        const version = ++this.actionVersion;
        this.error.set(null);
        let persisting = false;

        // Work on a copy. Never mutate a signal-derived input array.
        const reordered = [...tasks];

        const [movedTask] = reordered.splice(previousIndex, 1);
        reordered.splice(currentIndex, 0, movedTask);

        const previousTask = reordered[currentIndex - 1] ?? null;
        const nextTask = reordered[currentIndex + 1] ?? null;

        try {
            // A missing position is not a valid neighbor boundary.
            // We'll handle new-task position initialization separately.
            if (
                (previousTask && previousTask[field] === null) ||
                (nextTask && nextTask[field] === null)
            ) {
                throw new Error('Cannot reorder tasks with uninitialized positions');
            }

            const newPosition = calculateTaskPosition(
                previousTask?.[field] ?? null,
                nextTask?.[field] ?? null,
            );

            persisting = true;
            await this.tasksStore.updateTaskPosition(task, field, newPosition);
        } catch {
            this.reportActionFailure(
                owner,
                version,
                (persisting ? this.tasksStore.error() : null) ??
                    'Could not reorder tasks. Refresh the task list and try again.',
            );
        }
    }

    protected async signOut(): Promise<void> {
        await this.auth.signOut();
        await this.router.navigateByUrl('/login');
    }
}
