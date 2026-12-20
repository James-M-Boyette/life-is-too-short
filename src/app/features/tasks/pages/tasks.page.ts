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
import {
    NavigationCancel,
    NavigationEnd,
    NavigationError,
    NavigationStart,
    Router,
} from '@angular/router';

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
import { TaskRowComponent } from '@/features/tasks/components/task-row/task-row.component';
import { RecurringSeriesManagementComponent } from '@/features/tasks/components/recurring-series-management/recurring-series-management.component';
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
import type { RecurringTaskActionRequest } from '@/features/tasks/models/recurring-task-action.model';
import type {
    RecurringSeriesDraftBaseline,
    RecurringTaskRecovery,
    ProjectedOccurrenceActionRequest,
    ProjectedSeriesActionRequest,
    MaterializedTaskAction,
    RecurringSeriesManagementRequest,
    RecurringTaskActionContext,
} from '@/features/tasks/models/recurring-task-action.model';
import type { RecurringTaskConversionRule } from '@/features/tasks/recurrence/recurrence-conversion.model';
import type { RecurrenceAwareWorkingSet } from '@/features/tasks/recurrence/recurrence-read.model';
import type { ProjectedOccurrence } from '@/features/tasks/recurrence/recurrence-read.model';
import { RecurringRescheduleKeepConfirmationRequiredError } from '@/features/tasks/recurrence/recurrence-reschedule.model';
import type { CompletionRecurringSeriesResumeIntent } from '@/features/tasks/recurrence/recurrence-series-resume.model';
import {
    canOccurrenceAdvance,
    isExpiredReplaceOccurrence,
    isValidCompletionAdvancingHead,
} from '@/features/tasks/recurrence/recurrence-lifecycle.util';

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
        TaskRowComponent,
        RecurringSeriesManagementComponent,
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
    protected readonly materializedTaskAction = signal<MaterializedTaskAction | null>(null);
    private readonly materializedActionFallbackTaskId = signal<string | null>(null);
    private readonly materializingProjection = signal(false);
    protected readonly prioritySortEnabled = signal(false);
    private projectionActionAttempt = 0;
    protected readonly hasPendingSeriesOperation = (seriesId: string) =>
        this.tasksStore.pendingRecurringSeriesOperation(seriesId) !== null;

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
        } else if (this.view() === 'recurring') {
            return 'Recurring Tasks';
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
    private readonly repeatContext = signal<{
        taskId: string;
        userId: string;
        url: string;
        sessionGeneration: number;
    } | null>(null);
    private readonly managementContext = signal<{
        taskId: string | null;
        taskTitle: string;
        seriesId: string;
        task: Task | null;
        series: RecurrenceAwareWorkingSet['series'][number];
        rule: RecurrenceAwareWorkingSet['rules'][number];
        head: Task | null;
        headAvailable: boolean;
        headState: 'available' | 'headless' | 'invalid';
        baseline: RecurringSeriesDraftBaseline;
        userId: string;
        url: string;
        sessionGeneration: number;
        attemptId: number;
        action: 'edit-repetition' | 'resume';
        trigger: HTMLButtonElement;
    } | null>(null);
    protected readonly managementSaving = signal(false);
    protected readonly managementError = signal<string | null>(null);
    protected readonly restoreInformation = signal(false);
    private repeatTrigger: HTMLButtonElement | null = null;
    private repeatTriggerOwner: string | null = null;
    private repeatTriggerUrl: string | null = null;
    private repeatTriggerSessionGeneration: number | null = null;
    private restoreRepeatFocus = false;
    protected readonly repeatSaving = signal(false);
    protected readonly repeatError = signal<string | null>(null);
    private repeatAttempt = 0;
    private managementAttempt = 0;
    private seriesPageAttempt = 0;
    protected readonly seriesPageCursors = signal<readonly (string | null)[]>([null]);
    protected readonly seriesPageIndex = signal(0);
    protected readonly seriesPageLoading = signal(false);
    protected readonly seriesPageError = signal<string | null>(null);
    private readonly pageNavigationInProgress = signal(false);
    private readonly failedSeriesPage = signal<{
        cursor: string | null;
        index: number;
        cursors: readonly (string | null)[];
    } | null>(null);
    private recurringActionAttempt = 0;
    protected readonly pendingTaskRecoveries = computed<readonly RecurringTaskRecovery[]>(() => {
        this.tasksStore.mutating();
        if (!this.recurrenceEnabled || !this.auth.userId()) return [];
        return this.tasksStore.pendingRecurringTaskRecoveries();
    });
    protected readonly recurringManagementPage = computed(() => {
        const snapshot = this.tasksStore.recurrenceServerSnapshot();
        const ownerId = this.auth.userId();
        if (!this.recurrenceEnabled) return null;
        return snapshot?.ownerId === ownerId &&
            snapshot.consistency.status === 'consistent' &&
            this.tasksStore.recurringManagementPageCursor() ===
                (this.seriesPageCursors()[this.seriesPageIndex()] ?? null)
            ? snapshot.managementPage
            : null;
    });
    protected readonly activeMaterializedTaskAction = computed(() => {
        const action = this.materializedTaskAction();
        return action &&
            action.sessionGeneration === this.auth.sessionGeneration() &&
            action.route === this.router.url
            ? action
            : null;
    });
    protected readonly activeRepeatTask = computed(() => {
        const context = this.repeatContext();
        if (
            !context ||
            context.userId !== this.auth.userId() ||
            context.url !== this.router.url ||
            context.sessionGeneration !== this.auth.sessionGeneration()
        )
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
    protected readonly activeManagement = computed(() => {
        const context = this.managementContext();
        if (
            !context ||
            context.userId !== this.auth.userId() ||
            context.url !== this.router.url ||
            context.sessionGeneration !== this.auth.sessionGeneration()
        )
            return null;
        return {
            context,
            task: context.task,
            taskTitle: context.taskTitle,
            series: context.series,
            rule: context.rule,
            head: context.head,
            headAvailable: context.headAvailable,
            headState: context.headState,
        };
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
        sessionGeneration: number;
        url: string;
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
    protected readonly materializedActionTarget = computed(() => {
        const action = this.materializedTaskAction();
        const taskId = action?.taskId ?? this.materializedActionFallbackTaskId();
        if (!taskId) return null;
        const task = this.tasksStore
            .tasks()
            .find((item) => item.id === taskId && item.user_id === this.auth.userId());
        return task && !this.taskIsInCurrentList(task) ? task : null;
    });
    protected readonly materializedActionContext = computed<RecurringTaskActionContext | null>(
        () => {
            const task = this.materializedActionTarget();
            const snapshot = this.tasksStore.recurrenceServerSnapshot();
            if (
                !task ||
                !snapshot ||
                snapshot.ownerId !== task.user_id ||
                snapshot.consistency.status !== 'consistent'
            )
                return null;
            const recurring = task as Partial<{
                recurring_series_id: string;
                recurrence_rule_id: string;
            }>;
            const seriesId =
                this.materializedTaskAction()?.seriesId ?? recurring.recurring_series_id;
            const ruleId =
                this.materializedTaskAction()?.ruleVersionId ?? recurring.recurrence_rule_id;
            if (!seriesId || !ruleId) return null;
            const series = [...snapshot.series, ...snapshot.managementPage.series].find(
                (item) => item.id === seriesId && item.user_id === task.user_id,
            );
            const rules = [...snapshot.rules, ...snapshot.managementPage.currentRuleVersions];
            const currentRule = rules.find(
                (rule) => rule.id === series?.current_rule_id && rule.series_id === series?.id,
            );
            const originRule = rules.find(
                (rule) => rule.id === ruleId && rule.series_id === seriesId,
            );
            return series && currentRule && originRule ? { series, currentRule, originRule } : null;
        },
    );
    protected readonly openTasks = computed(() =>
        this.visibleTasks().filter((task) => !task.is_done),
    );
    protected readonly completedTasks = computed(() =>
        this.visibleTasks().filter((task) => task.is_done),
    );
    protected readonly completedGroups = computed(() =>
        groupCompletedTasks(this.completedTasks(), this.calendarClock.today()),
    );
    protected readonly fixedProjections = computed(() => {
        const evaluation = this.tasksStore.fixedOccurrenceProjections();
        return this.recurrenceEnabled && evaluation?.status === 'complete'
            ? evaluation.projections
            : [];
    });
    protected readonly projectionStatus = computed(() => {
        const status = this.tasksStore.fixedOccurrenceProjectionStatus();
        if (!this.recurrenceEnabled) return 'disabled' as const;
        return status;
    });
    protected readonly todayProjections = computed(() =>
        this.fixedProjections().filter(
            (projection) => projection.originalScheduledDate === this.calendarClock.today(),
        ),
    );
    protected readonly todayProjectionGroups = computed(() => {
        const projections = this.todayProjections();
        return [
            {
                id: 'planned-today',
                label: 'Planned for today · projected',
                projections: projections.filter((item) => item.dateField === 'planned_date'),
            },
            {
                id: 'due-today-unplanned',
                label: 'Due today · Not planned · projected',
                projections: projections.filter((item) => item.dateField === 'due_date'),
            },
        ];
    });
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
            projections: this.fixedProjections().filter(
                (projection) => projection.originalScheduledDate === day.date,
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
        this.destroyRef.onDestroy(() => {
            this.projectionActionAttempt++;
            this.materializingProjection.set(false);
            this.materializedTaskAction.set(null);
            this.materializedActionFallbackTaskId.set(null);
            this.seriesPageAttempt++;
            this.seriesPageLoading.set(false);
        });
        this.router.events.pipe(takeUntilDestroyed()).subscribe((event) => {
            if (event instanceof NavigationStart) {
                this.pageNavigationInProgress.set(true);
                this.dismissProjectMenu(false);
                this.projectMenuContext = null;
                this.actionVersion++;
                this.projectionActionAttempt++;
                this.materializingProjection.set(false);
                this.materializedTaskAction.set(null);
                this.materializedActionFallbackTaskId.set(null);
                this.seriesPageAttempt++;
                this.seriesPageCursors.set([null]);
                this.seriesPageIndex.set(0);
                this.seriesPageLoading.set(false);
                this.recurringActionAttempt++;
                this.managementAttempt++;
                this.seriesPageError.set(null);
                this.failedSeriesPage.set(null);
                this.error.set(null);
                this.confirmationService.close();
                this.closeRepeat(false);
                this.managementContext.set(null);
                this.managementSaving.set(false);
                this.managementError.set(null);
                this.restoreInformation.set(false);
            } else if (
                event instanceof NavigationEnd ||
                event instanceof NavigationCancel ||
                event instanceof NavigationError
            ) {
                this.pageNavigationInProgress.set(false);
            }
        });
        effect(() => {
            const action = this.materializedTaskAction();
            if (!action) return;
            const snapshot = this.tasksStore.recurrenceServerSnapshot();
            const task = this.tasksStore
                .tasks()
                .find((item) => item.id === action.taskId && item.user_id === this.auth.userId());
            if (
                action.route !== this.router.url ||
                action.sessionGeneration !== this.auth.sessionGeneration() ||
                !snapshot ||
                snapshot.ownerId !== this.auth.userId() ||
                snapshot.consistency.status !== 'consistent' ||
                !task ||
                !this.isSamePendingMaterializedTask(task, action) ||
                !snapshot.tasks.some(
                    (row) => row.id === task.id && this.isSamePendingMaterializedTask(row, action),
                )
            )
                this.materializedTaskAction.set(null);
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
        let previousSessionGeneration = this.auth.sessionGeneration();
        effect(() => {
            const userId = this.auth.userId();
            const sessionGeneration = this.auth.sessionGeneration();
            if (userId !== previousUser || sessionGeneration !== previousSessionGeneration) {
                previousUser = userId;
                previousSessionGeneration = sessionGeneration;
                this.actionVersion++;
                this.recurringActionAttempt++;
                this.managementAttempt++;
                this.seriesPageAttempt++;
                this.seriesPageCursors.set([null]);
                this.seriesPageIndex.set(0);
                this.seriesPageLoading.set(false);
                this.seriesPageError.set(null);
                this.failedSeriesPage.set(null);
                this.projectionActionAttempt++;
                this.materializingProjection.set(false);
                this.materializedTaskAction.set(null);
                this.materializedActionFallbackTaskId.set(null);
                this.error.set(null);
                this.confirmationService.close();
                this.saveVersion++;
                this.contentFeedback.set({});
                this.scheduleSaving.set(false);
                this.scheduleContext.set(null);
                this.closeRepeat(false);
                this.managementContext.set(null);
                this.managementSaving.set(false);
                this.managementError.set(null);
                this.restoreInformation.set(false);
                this.persistedScheduleTask.set(null);
                this.scheduleError.set(null);
                this.failedSchedule.set(null);
                this.editorVersion++;
                this.pendingScheduleSnapshot = null;
                this.schedulePopover()?.hide();
            }
        });
        effect(() => {
            const ownerId = this.auth.userId();
            const snapshot = this.tasksStore.recurrenceServerSnapshot();
            if (
                this.view() !== 'recurring' ||
                !this.recurrenceEnabled ||
                !ownerId ||
                !snapshot ||
                snapshot.ownerId !== ownerId ||
                snapshot.consistency.status !== 'consistent' ||
                this.seriesPageLoading() ||
                this.seriesPageError() ||
                this.pageNavigationInProgress() ||
                this.tasksStore.mutating()
            )
                return;

            const index = this.seriesPageIndex();
            const cursors = this.seriesPageCursors();
            const cursor = cursors[index] ?? null;
            if (this.tasksStore.recurringManagementPageCursor() !== cursor)
                void this.loadRecurringSeriesPage(cursor, index, cursors);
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
                    this.router.url === this.repeatTriggerUrl &&
                    this.auth.sessionGeneration() === this.repeatTriggerSessionGeneration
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

    protected async changeTaskPriority(change: {
        taskId: string;
        priorityId: string | null;
    }): Promise<void> {
        try {
            await this.tasksStore.setTaskPriority(change.taskId, change.priorityId);
        } catch {
            // TasksStore owns the user-facing mutation error and rollback.
        }
    }

    protected async toggleTask(task: Task): Promise<void> {
        const owner = this.auth.userId();
        if (!owner || task.user_id !== owner || this.tasksStore.mutating()) {
            return;
        }

        const version = ++this.actionVersion;
        const url = this.router.url;
        const sessionGeneration = this.auth.sessionGeneration();
        this.error.set(null);
        try {
            await this.tasksStore.toggleDone(task);
            if (
                this.recurrenceEnabled &&
                task.is_done &&
                (task as Partial<{ recurring_series_id: string | null }>).recurring_series_id &&
                version === this.actionVersion &&
                owner === this.auth.userId() &&
                url === this.router.url &&
                sessionGeneration === this.auth.sessionGeneration()
            ) {
                this.restoreInformation.set(true);
            }
        } catch {
            this.reportActionFailure(
                owner,
                version,
                this.tasksStore.error() ?? 'Could not update task completion. Please try again.',
            );
        }
    }

    protected requestRecurringAction(request: RecurringTaskActionRequest): void {
        const ownerId = this.auth.userId();
        const snapshot = this.tasksStore.recurrenceServerSnapshot();
        if (
            !this.recurrenceEnabled ||
            !ownerId ||
            !snapshot ||
            snapshot.ownerId !== ownerId ||
            snapshot.consistency.status !== 'consistent'
        )
            return;
        const task = snapshot.tasks.find(
            (item) => item.id === request.taskId && item.user_id === ownerId,
        );
        const series = [...snapshot.series, ...snapshot.managementPage.series].find(
            (item) => item.id === request.seriesId && item.user_id === ownerId,
        );
        const rule = [...snapshot.rules, ...snapshot.managementPage.currentRuleVersions].find(
            (item) => item.id === series?.current_rule_id && item.series_id === series?.id,
        );
        if (
            !task ||
            !series ||
            !rule ||
            (task as Partial<{ recurring_series_id: string }>).recurring_series_id !== series.id
        )
            return;
        if (request.action === 'retry-series') {
            void this.retrySeriesOperation(series.id, ownerId);
            return;
        }
        if (request.action === 'edit-repetition' || request.action === 'resume') {
            if (
                (request.action === 'edit-repetition' && series.state !== 'active') ||
                (request.action === 'resume' && series.state !== 'paused')
            )
                return;
            this.openRecurringManagementEditor(task, series, rule, request.action, request.trigger);
            return;
        }
        if (request.action === 'skip') {
            const metadata = task as Partial<{
                recurrence_outcome: string;
                recurrence_advanced_at: string | null;
            }>;
            if (metadata.recurrence_outcome !== 'pending' || isExpiredReplaceOccurrence(task))
                return;
            const eligibleToAdvance = canOccurrenceAdvance(task, series, snapshot.tasks);
            const mayNeedHead =
                series.mode === 'after_completion' &&
                metadata.recurrence_advanced_at === null &&
                !snapshot.tasks.some(
                    (candidate) =>
                        (candidate as Partial<{ generated_from_task_id: string | null }>)
                            .generated_from_task_id === task.id,
                );
            if (mayNeedHead && !eligibleToAdvance) {
                this.error.set(
                    'This occurrence cannot advance the completion-based repetition. Refresh tasks and try again.',
                );
                return;
            }
            const createsSuccessor = eligibleToAdvance && series.state === 'active';
            const explanation = createsSuccessor
                ? 'Skipping archives this occurrence. The active completion-based repetition may create a successor if its current rule has another eligible occurrence.'
                : series.mode === 'after_completion'
                  ? 'Skipping archives this occurrence without creating a successor. The completion-based repetition is paused, ended, or this occurrence has already advanced.'
                  : 'Skipping archives this occurrence without marking it complete.';
            const attempt = this.beginRecurringConfirmation(ownerId);
            this.confirmationService.confirm({
                header: 'Skip this occurrence?',
                message: explanation,
                acceptLabel: 'Skip occurrence',
                rejectLabel: 'Cancel',
                accept: () => void this.performRecurringTaskAction(request, ownerId, attempt),
            });
            return;
        }
        if (request.action === 'pause' && series.state === 'active') {
            const attempt = this.beginRecurringConfirmation(ownerId);
            this.confirmationService.confirm({
                header: 'Pause repetition?',
                message:
                    'Pause future occurrence generation. Existing occurrences, their schedule, and frozen Replace expiry dates will stay unchanged.',
                acceptLabel: 'Pause',
                rejectLabel: 'Cancel',
                accept: () => void this.performRecurringTaskAction(request, ownerId, attempt),
            });
        } else if (request.action === 'end' && series.state !== 'ended') {
            const attempt = this.beginRecurringConfirmation(ownerId);
            this.confirmationService.confirm({
                header: 'End repetition permanently?',
                message:
                    'Future occurrences will stop being generated. Ending is permanent; outstanding occurrences, their schedule, and frozen Replace expiry dates will stay unchanged.',
                acceptLabel: 'End repetition',
                rejectLabel: 'Cancel',
                acceptButtonStyleClass: 'p-button-danger',
                accept: () => void this.performRecurringTaskAction(request, ownerId, attempt),
            });
        }
    }

    protected requestManagedSeriesAction(request: RecurringSeriesManagementRequest): void {
        const ownerId = this.auth.userId();
        const snapshot = this.tasksStore.recurrenceServerSnapshot();
        if (
            !this.recurrenceEnabled ||
            !ownerId ||
            !snapshot ||
            snapshot.ownerId !== ownerId ||
            snapshot.consistency.status !== 'consistent' ||
            this.tasksStore.pendingRecurringSeriesOperation(request.seriesId)
        )
            return;
        const series = snapshot.managementPage.series.find(
            (item) => item.id === request.seriesId && item.user_id === ownerId,
        );
        const rule = [...snapshot.rules, ...snapshot.managementPage.currentRuleVersions].find(
            (item) => item.id === series?.current_rule_id && item.series_id === series?.id,
        );
        if (!series || !rule) return;
        const task =
            snapshot.tasks.find(
                (item) =>
                    item.user_id === ownerId &&
                    (item as Partial<{ recurring_series_id: string }>).recurring_series_id ===
                        series.id,
            ) ?? null;

        if (request.action === 'edit' || request.action === 'resume') {
            if (
                (request.action === 'edit' && series.state !== 'active') ||
                (request.action === 'resume' && series.state !== 'paused')
            )
                return;
            this.openRecurringManagementEditor(
                task,
                series,
                rule,
                request.action === 'edit' ? 'edit-repetition' : 'resume',
                request.trigger,
            );
            return;
        }

        if (
            (request.action === 'pause' && series.state !== 'active') ||
            (request.action === 'end' && series.state === 'ended')
        )
            return;
        const attempt = this.beginRecurringConfirmation(ownerId);
        const action = request.action;
        this.confirmationService.confirm({
            header: action === 'pause' ? 'Pause repetition?' : 'End repetition permanently?',
            message:
                action === 'pause'
                    ? 'Pause future occurrence generation. Existing occurrences, their schedule, and frozen Replace expiry dates will stay unchanged.'
                    : 'Future occurrence generation will stop. Ending is permanent; existing occurrences and frozen Replace expiry dates will stay unchanged.',
            acceptLabel: action === 'pause' ? 'Pause' : 'End repetition',
            rejectLabel: 'Cancel',
            ...(action === 'end' ? { acceptButtonStyleClass: 'p-button-danger' } : {}),
            accept: () =>
                void this.performManagedSeriesStateAction(
                    series.id,
                    action,
                    series.state === 'active' ? 'active' : 'paused',
                    ownerId,
                    attempt,
                ),
        });
    }

    protected async nextRecurringSeriesPage(): Promise<void> {
        const page = this.recurringManagementPage();
        const cursor = page?.nextCursor;
        const index = this.seriesPageIndex();
        if (!page?.hasMore || !cursor || this.tasksStore.mutating() || this.seriesPageLoading())
            return;
        const cursors = [...this.seriesPageCursors().slice(0, index + 1), cursor];
        await this.loadRecurringSeriesPage(cursor, index + 1, cursors);
    }

    protected async previousRecurringSeriesPage(): Promise<void> {
        const index = this.seriesPageIndex();
        if (index < 1 || this.tasksStore.mutating() || this.seriesPageLoading()) return;
        const cursor = this.seriesPageCursors()[index - 1];
        await this.loadRecurringSeriesPage(cursor, index - 1, this.seriesPageCursors());
    }

    protected retryRecurringSeriesPage(): void {
        const failed = this.failedSeriesPage();
        if (!failed || this.seriesPageLoading()) return;
        this.seriesPageError.set(null);
        void this.loadRecurringSeriesPage(failed.cursor, failed.index, failed.cursors);
    }

    private async loadRecurringSeriesPage(
        cursor: string | null,
        index: number,
        cursors: readonly (string | null)[],
    ): Promise<void> {
        const ownerId = this.auth.userId();
        if (!ownerId || !this.recurrenceEnabled) return;
        const attempt = ++this.seriesPageAttempt;
        const sessionGeneration = this.auth.sessionGeneration();
        const route = this.router.url;
        const ownsPageLoad = () =>
            !this.destroyRef.destroyed &&
            attempt === this.seriesPageAttempt &&
            ownerId === this.auth.userId() &&
            sessionGeneration === this.auth.sessionGeneration() &&
            route === this.router.url;
        this.seriesPageLoading.set(true);
        this.seriesPageError.set(null);
        this.failedSeriesPage.set({ cursor, index, cursors });
        try {
            const applied = await this.tasksStore.refreshRecurringManagementPage(cursor);
            if (!ownsPageLoad()) return;
            if (!applied) {
                this.seriesPageError.set(
                    'A newer task refresh replaced this schedule-page request. Retry to load the page.',
                );
                return;
            }
            this.seriesPageCursors.set(cursors);
            this.seriesPageIndex.set(index);
            this.failedSeriesPage.set(null);
        } catch {
            if (ownsPageLoad()) {
                this.seriesPageError.set(
                    this.tasksStore.error() ?? 'Could not load more repetition schedules.',
                );
            }
        } finally {
            if (ownsPageLoad()) this.seriesPageLoading.set(false);
        }
    }

    private openRecurringManagementEditor(
        task: Task | null,
        series: RecurrenceAwareWorkingSet['series'][number],
        rule: RecurrenceAwareWorkingSet['rules'][number],
        action: 'edit-repetition' | 'resume',
        trigger: HTMLButtonElement,
    ): void {
        const ownerId = this.auth.userId();
        const snapshot = this.tasksStore.recurrenceServerSnapshot();
        if (
            !ownerId ||
            !snapshot ||
            snapshot.ownerId !== ownerId ||
            snapshot.consistency.status !== 'consistent' ||
            series.user_id !== ownerId ||
            rule.user_id !== ownerId ||
            (action === 'edit-repetition' && series.state !== 'active') ||
            (action === 'resume' && series.state !== 'paused')
        )
            return;
        const head = series.advancing_task_id
            ? (snapshot.tasks.find(
                  (item) =>
                      item.id === series.advancing_task_id &&
                      item.user_id === ownerId &&
                      (item as Partial<{ recurring_series_id: string }>).recurring_series_id ===
                          series.id,
              ) ?? null)
            : null;
        const headAvailable = isValidCompletionAdvancingHead(ownerId, series, head, snapshot.tasks);
        const headState =
            series.mode !== 'after_completion'
                ? 'invalid'
                : headAvailable
                  ? 'available'
                  : action === 'resume' && series.advancing_task_id === null
                    ? 'headless'
                    : 'invalid';
        const attemptId = ++this.managementAttempt;
        this.managementError.set(null);
        this.managementContext.set({
            taskId: task?.id ?? null,
            taskTitle: task?.title ?? series.template_title,
            seriesId: series.id,
            task,
            series,
            rule,
            head,
            headAvailable,
            headState,
            baseline: {
                seriesId: series.id,
                ownerId,
                currentRuleId: series.current_rule_id,
                state: series.state,
                mode: series.mode,
                advancingTaskId: series.advancing_task_id,
                requireSameHead: series.mode === 'after_completion',
            },
            userId: ownerId,
            url: this.router.url,
            sessionGeneration: this.auth.sessionGeneration(),
            attemptId,
            action,
            trigger,
        });
    }

    private async performManagedSeriesStateAction(
        seriesId: string,
        action: 'pause' | 'end',
        expectedState: 'active' | 'paused',
        ownerId: string,
        attempt: { attemptId: number; sessionGeneration: number; url: string },
    ): Promise<void> {
        if (!this.ownsRecurringPageAttempt(ownerId, attempt)) return;
        const snapshot = this.tasksStore.recurrenceServerSnapshot();
        const series = snapshot?.managementPage.series.find(
            (item) => item.id === seriesId && item.user_id === ownerId,
        );
        if (
            !snapshot ||
            snapshot.ownerId !== ownerId ||
            snapshot.consistency.status !== 'consistent' ||
            !series ||
            series.state !== expectedState ||
            (action === 'pause' && series.state !== 'active')
        )
            return;
        const version = ++this.actionVersion;
        try {
            if (action === 'pause') await this.tasksStore.pauseRecurringSeries(seriesId);
            else await this.tasksStore.endRecurringSeries(seriesId);
        } catch {
            if (this.ownsRecurringPageAttempt(ownerId, attempt))
                this.reportActionFailure(
                    ownerId,
                    version,
                    this.tasksStore.error() ?? 'Could not update this repetition. Please retry.',
                );
        }
    }

    protected async requestProjectedOccurrenceAction(
        request: ProjectedOccurrenceActionRequest,
    ): Promise<void> {
        const ownerId = this.auth.userId();
        const snapshot = this.tasksStore.recurrenceServerSnapshot();
        if (
            !ownerId ||
            this.materializingProjection() ||
            this.tasksStore.mutating() ||
            !this.isCurrentProjection(request.projection, ownerId) ||
            !snapshot
        )
            return;

        const attemptId = ++this.projectionActionAttempt;
        const generation = this.auth.sessionGeneration();
        const route = this.router.url;
        this.materializingProjection.set(true);
        this.error.set(null);
        try {
            const result = await this.tasksStore.materializeRecurringOccurrence(request.projection);
            if (
                attemptId !== this.projectionActionAttempt ||
                this.destroyRef.destroyed ||
                ownerId !== this.auth.userId() ||
                generation !== this.auth.sessionGeneration() ||
                route !== this.router.url
            )
                return;
            if (!result.actionable) {
                this.error.set('This occurrence is no longer available for that action.');
                return;
            }

            const accepted = this.tasksStore.recurrenceServerSnapshot();
            const persisted = accepted?.tasks.find((task) => task.id === result.taskId);
            const visible = this.tasksStore
                .tasks()
                .find((task) => task.id === result.taskId && task.user_id === ownerId);
            if (
                !accepted ||
                accepted.ownerId !== ownerId ||
                accepted.consistency.status !== 'consistent' ||
                !persisted ||
                !visible ||
                persisted.user_id !== ownerId ||
                !this.isSamePendingOccurrence(persisted, request.projection) ||
                !this.isSamePendingOccurrence(visible, request.projection)
            ) {
                this.error.set('The occurrence changed before its action could be applied.');
                return;
            }

            if (request.action === 'complete') {
                const version = ++this.actionVersion;
                try {
                    await this.tasksStore.completeRecurringOccurrence(persisted.id);
                } catch {
                    this.reportActionFailure(
                        ownerId,
                        version,
                        this.tasksStore.error() ??
                            'The occurrence was created, but could not be completed. Retry the original action from pending recurring task changes.',
                    );
                }
            } else if (request.action === 'skip') {
                this.requestRecurringAction({
                    action: 'skip',
                    taskId: persisted.id,
                    seriesId: request.projection.seriesId,
                    trigger: request.trigger,
                });
            } else {
                if (!this.taskIsInCurrentList(visible))
                    this.materializedActionFallbackTaskId.set(visible.id);
                this.materializedTaskAction.set({
                    requestId: crypto.randomUUID(),
                    taskId: persisted.id,
                    seriesId: request.projection.seriesId,
                    ruleVersionId: request.projection.ruleVersionId,
                    slotIndex: request.projection.slotIndex,
                    originalScheduledDate: request.projection.originalScheduledDate,
                    sessionGeneration: generation,
                    route,
                    action: request.action,
                    dateField: request.projection.dateField,
                });
            }
        } catch {
            if (
                attemptId === this.projectionActionAttempt &&
                !this.destroyRef.destroyed &&
                ownerId === this.auth.userId() &&
                generation === this.auth.sessionGeneration() &&
                route === this.router.url
            ) {
                this.error.set(
                    this.tasksStore.error() ??
                        'Could not prepare this occurrence. Retry from pending recurring task changes.',
                );
            }
        } finally {
            if (attemptId === this.projectionActionAttempt && !this.destroyRef.destroyed)
                this.materializingProjection.set(false);
        }
    }

    protected requestProjectedSeriesAction(request: ProjectedSeriesActionRequest): void {
        const ownerId = this.auth.userId();
        if (
            !ownerId ||
            this.tasksStore.mutating() ||
            !this.isCurrentProjection(request.projection, ownerId)
        )
            return;
        const attempt = this.beginRecurringConfirmation(ownerId);
        const action = request.action;
        this.confirmationService.confirm({
            header: action === 'pause' ? 'Pause repetition?' : 'End repetition permanently?',
            message:
                action === 'pause'
                    ? 'Pause future occurrence generation. Existing occurrences, their schedule, and frozen Replace expiry dates will stay unchanged.'
                    : 'Future occurrences will stop being generated. Ending is permanent; outstanding occurrences, their schedule, and frozen Replace expiry dates will stay unchanged.',
            acceptLabel: action === 'pause' ? 'Pause' : 'End repetition',
            rejectLabel: 'Cancel',
            ...(action === 'end' ? { acceptButtonStyleClass: 'p-button-danger' } : {}),
            accept: () =>
                void this.performProjectedSeriesAction(
                    request.projection,
                    action,
                    ownerId,
                    attempt,
                ),
        });
    }

    protected clearMaterializedTaskAction(requestId: string): void {
        if (this.materializedTaskAction()?.requestId === requestId)
            this.materializedTaskAction.set(null);
    }

    protected recoveryKey(recovery: RecurringTaskRecovery): string {
        if (recovery.kind === 'task') return `task:${recovery.taskId}:${recovery.operation}`;
        if (recovery.kind === 'materialization')
            return `slot:${recovery.seriesId}:${recovery.ruleId}:${recovery.slotIndex}`;
        return `series:${recovery.seriesId}:${recovery.operation}`;
    }

    protected dismissRestoreInformation(): void {
        this.restoreInformation.set(false);
    }

    protected pendingTaskRecoveryDescription(recovery: RecurringTaskRecovery): string {
        const date = (value: string | null | undefined) => {
            if (!value) return null;
            const parsed = parseLocalDate(value);
            return parsed
                ? new Intl.DateTimeFormat(undefined, {
                      year: 'numeric',
                      month: 'long',
                      day: 'numeric',
                  }).format(parsed)
                : value;
        };
        if (recovery.kind === 'materialization') {
            const title = recovery.seriesTitle ? ` for “${recovery.seriesTitle}”` : '';
            const nominalDate = date(recovery.nominalDate);
            return `Retry preparing a projected occurrence${title}${nominalDate ? ` dated ${nominalDate}` : ''}.`;
        }
        if (recovery.kind === 'series') {
            const action =
                recovery.operation === 'state'
                    ? 'pause or end'
                    : recovery.operation === 'revision'
                      ? 'rule change'
                      : 'resume';
            return `Retry the original ${action}${recovery.seriesTitle ? ` for “${recovery.seriesTitle}”` : ' for this repetition'}.`;
        }
        const action =
            recovery.operation === 'complete'
                ? 'completion'
                : recovery.operation === 'skip'
                  ? 'Skip'
                  : recovery.operation === 'restore'
                    ? 'restoration'
                    : recovery.operation === 'reschedule'
                      ? 'reschedule'
                      : 'conversion';
        const subject = recovery.taskTitle
            ? `“${recovery.taskTitle}”`
            : recovery.seriesTitle
              ? `an occurrence of “${recovery.seriesTitle}”`
              : 'the original task or occurrence';
        const nominalDate = date(recovery.nominalDate);
        return `Retry the original ${action} for ${subject}${nominalDate ? ` dated ${nominalDate}` : ''}.`;
    }

    protected async retryPendingTaskRecovery(recovery: RecurringTaskRecovery): Promise<void> {
        const ownerId = this.auth.userId();
        if (!ownerId || this.tasksStore.mutating()) return;
        const attempt = this.beginRecurringConfirmation(ownerId);
        const version = ++this.actionVersion;
        this.error.set(null);
        try {
            if (recovery.kind === 'materialization') {
                await this.tasksStore.retryRecurringOccurrenceMaterialization(
                    recovery.seriesId,
                    recovery.ruleId,
                    recovery.slotIndex,
                );
                return;
            }
            if (recovery.kind === 'series') {
                if (recovery.operation === 'state')
                    await this.tasksStore.retryRecurringSeriesState(recovery.seriesId);
                else if (recovery.operation === 'revision')
                    await this.tasksStore.retryRecurringSeriesRuleRevision(recovery.seriesId);
                else await this.tasksStore.retryRecurringSeriesResume(recovery.seriesId);
                return;
            }
            if (
                recovery.operation === 'complete' ||
                recovery.operation === 'skip' ||
                recovery.operation === 'restore'
            ) {
                await this.tasksStore.retryRecurringOccurrenceOutcome(recovery.taskId);
            } else if (recovery.operation === 'reschedule') {
                await this.tasksStore.retryRecurringOccurrenceReschedule(recovery.taskId);
            } else {
                await this.tasksStore.retryRecurringTaskConversion(recovery.taskId);
            }
        } catch {
            if (this.ownsRecurringPageAttempt(ownerId, attempt) && version === this.actionVersion) {
                this.error.set(
                    this.tasksStore.error() ??
                        'Could not confirm the original recurring task action.',
                );
            }
        }
    }

    private beginRecurringConfirmation(ownerId: string): {
        readonly attemptId: number;
        readonly sessionGeneration: number;
        readonly url: string;
    } {
        return {
            attemptId: ++this.recurringActionAttempt,
            sessionGeneration: this.auth.sessionGeneration(),
            url: this.router.url,
        };
    }

    private ownsRecurringPageAttempt(
        ownerId: string,
        attempt: { attemptId: number; sessionGeneration: number; url: string },
    ): boolean {
        return (
            !this.destroyRef.destroyed &&
            ownerId === this.auth.userId() &&
            attempt.sessionGeneration === this.auth.sessionGeneration() &&
            attempt.url === this.router.url &&
            attempt.attemptId === this.recurringActionAttempt
        );
    }

    private async performRecurringTaskAction(
        request: RecurringTaskActionRequest,
        ownerId: string,
        attempt: { attemptId: number; sessionGeneration: number; url: string },
    ): Promise<void> {
        if (
            !this.ownsRecurringPageAttempt(ownerId, attempt) ||
            !this.isCurrentRecurringAction(request, ownerId)
        )
            return;
        const version = ++this.actionVersion;
        try {
            if (request.action === 'skip')
                await this.tasksStore.skipRecurringOccurrence(request.taskId);
            else if (request.action === 'pause')
                await this.tasksStore.pauseRecurringSeries(request.seriesId);
            else if (request.action === 'end')
                await this.tasksStore.endRecurringSeries(request.seriesId);
        } catch {
            this.reportActionFailure(
                ownerId,
                version,
                this.tasksStore.error() ??
                    'Could not update this recurring task. Please try again.',
            );
        }
    }

    private isCurrentProjection(projection: ProjectedOccurrence, ownerId: string): boolean {
        const snapshot = this.tasksStore.recurrenceServerSnapshot();
        const evaluation = this.tasksStore.fixedOccurrenceProjections();
        if (
            !this.recurrenceEnabled ||
            !snapshot ||
            snapshot.ownerId !== ownerId ||
            snapshot.consistency.status !== 'consistent' ||
            evaluation?.status !== 'complete' ||
            this.auth.userId() !== ownerId
        )
            return false;
        const current = evaluation.projections.find(
            (candidate) => candidate.slotKey === projection.slotKey,
        );
        if (
            !current ||
            current.seriesId !== projection.seriesId ||
            current.ruleVersionId !== projection.ruleVersionId ||
            current.slotIndex !== projection.slotIndex ||
            current.originalScheduledDate !== projection.originalScheduledDate ||
            current.dateField !== projection.dateField
        )
            return false;
        const series = snapshot.series.find(
            (candidate) => candidate.id === projection.seriesId && candidate.user_id === ownerId,
        );
        const rule = snapshot.rules.find(
            (candidate) =>
                candidate.id === projection.ruleVersionId &&
                candidate.series_id === projection.seriesId &&
                candidate.user_id === ownerId,
        );
        return (
            series?.state === 'active' &&
            series.mode === 'fixed' &&
            rule?.mode === 'fixed' &&
            !snapshot.materializedSlots.some((slot) => slot.slotKey === projection.slotKey)
        );
    }

    private isSamePendingOccurrence(task: Task, projection: ProjectedOccurrence): boolean {
        const recurring = task as Partial<{
            recurring_series_id: string | null;
            recurrence_rule_id: string | null;
            recurrence_index: number | null;
            original_scheduled_date: string | null;
            recurrence_outcome: string | null;
        }>;
        return (
            recurring.recurring_series_id === projection.seriesId &&
            recurring.recurrence_rule_id === projection.ruleVersionId &&
            recurring.recurrence_index === projection.slotIndex &&
            recurring.original_scheduled_date === projection.originalScheduledDate &&
            recurring.recurrence_outcome === 'pending'
        );
    }

    private isSamePendingMaterializedTask(task: Task, action: MaterializedTaskAction): boolean {
        const recurring = task as Partial<{
            recurring_series_id: string;
            recurrence_rule_id: string;
            recurrence_index: number;
            original_scheduled_date: string;
            recurrence_outcome: string;
        }>;
        return (
            task.id === action.taskId &&
            task.user_id === this.auth.userId() &&
            recurring.recurring_series_id === action.seriesId &&
            recurring.recurrence_rule_id === action.ruleVersionId &&
            recurring.recurrence_index === action.slotIndex &&
            recurring.original_scheduled_date === action.originalScheduledDate &&
            recurring.recurrence_outcome === 'pending' &&
            !task.is_done &&
            task.status !== 'done' &&
            task.completed_at === null
        );
    }

    private taskIsInCurrentList(task: Task): boolean {
        switch (this.view()) {
            case 'today':
                return (
                    this.todayTasks().some((item) => item.id === task.id) ||
                    (this.isTodayPlanning() &&
                        (this.overdueTasks().some((item) => item.id === task.id) ||
                            this.unscheduledTasks().some((item) => item.id === task.id)))
                );
            case 'upcoming':
                return this.upcomingDays().some((day) =>
                    day.tasks.some((item) => item.id === task.id),
                );
            default:
                return this.openTasks().some((item) => item.id === task.id);
        }
    }

    private async performProjectedSeriesAction(
        projection: ProjectedOccurrence,
        action: 'pause' | 'end',
        ownerId: string,
        attempt: { attemptId: number; sessionGeneration: number; url: string },
    ): Promise<void> {
        if (!this.ownsRecurringPageAttempt(ownerId, attempt)) return;
        const snapshot = this.tasksStore.recurrenceServerSnapshot();
        const series = [
            ...(snapshot?.series ?? []),
            ...(snapshot?.managementPage.series ?? []),
        ].find(
            (candidate) => candidate.id === projection.seriesId && candidate.user_id === ownerId,
        );
        if (
            !snapshot ||
            snapshot.ownerId !== ownerId ||
            snapshot.consistency.status !== 'consistent' ||
            !series ||
            series.mode !== 'fixed' ||
            series.state !== 'active' ||
            !this.isCurrentProjection(projection, ownerId)
        )
            return;
        const version = ++this.actionVersion;
        try {
            if (action === 'pause') await this.tasksStore.pauseRecurringSeries(projection.seriesId);
            else await this.tasksStore.endRecurringSeries(projection.seriesId);
        } catch {
            if (this.ownsRecurringPageAttempt(ownerId, attempt))
                this.reportActionFailure(
                    ownerId,
                    version,
                    this.tasksStore.error() ?? 'Could not update this repetition. Please retry.',
                );
        }
    }

    private isCurrentRecurringAction(
        request: RecurringTaskActionRequest,
        ownerId: string,
    ): boolean {
        const snapshot = this.tasksStore.recurrenceServerSnapshot();
        if (
            !snapshot ||
            snapshot.ownerId !== ownerId ||
            snapshot.consistency.status !== 'consistent' ||
            this.auth.userId() !== ownerId
        )
            return false;
        const task = snapshot.tasks.find(
            (item) => item.id === request.taskId && item.user_id === ownerId,
        );
        const series = [...snapshot.series, ...snapshot.managementPage.series].find(
            (item) => item.id === request.seriesId && item.user_id === ownerId,
        );
        if (
            !task ||
            !series ||
            (task as Partial<{ recurring_series_id: string }>).recurring_series_id !== series.id
        )
            return false;
        if (request.action === 'skip') {
            return (
                (task as Partial<{ recurrence_outcome: string }>).recurrence_outcome ===
                    'pending' &&
                !isExpiredReplaceOccurrence(task) &&
                (() => {
                    const requiresHead =
                        series.mode === 'after_completion' &&
                        (task as Partial<{ recurrence_advanced_at: string | null }>)
                            .recurrence_advanced_at === null &&
                        !snapshot.tasks.some(
                            (candidate) =>
                                (candidate as Partial<{ generated_from_task_id: string | null }>)
                                    .generated_from_task_id === task.id,
                        );
                    return !requiresHead || canOccurrenceAdvance(task, series, snapshot.tasks);
                })()
            );
        }
        return request.action === 'pause'
            ? series.state === 'active'
            : request.action === 'end'
              ? series.state !== 'ended'
              : false;
    }

    private async retrySeriesOperation(seriesId: string, ownerId: string): Promise<void> {
        const attempt = this.beginRecurringConfirmation(ownerId);
        const version = ++this.actionVersion;
        try {
            const operation = this.tasksStore.pendingRecurringSeriesOperation(seriesId);
            if (operation === 'state') await this.tasksStore.retryRecurringSeriesState(seriesId);
            else if (operation === 'revision')
                await this.tasksStore.retryRecurringSeriesRuleRevision(seriesId);
            else if (operation === 'resume')
                await this.tasksStore.retryRecurringSeriesResume(seriesId);
        } catch {
            if (this.ownsRecurringPageAttempt(ownerId, attempt)) {
                this.reportActionFailure(
                    ownerId,
                    version,
                    this.tasksStore.error() ?? 'Could not confirm the original repetition change.',
                );
            }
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
        if (this.materializedActionTarget()?.id === task.id)
            return `${view}:${projectId ?? ''}:materialized-action:${task.id}`;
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
        const sessionGeneration = this.auth.sessionGeneration();
        this.repeatTriggerSessionGeneration = sessionGeneration;
        this.repeatContext.set({
            taskId: current.id,
            userId,
            url: this.router.url,
            sessionGeneration,
        });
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
            context.url === this.router.url &&
            context.sessionGeneration === this.auth.sessionGeneration();
        this.repeatAttempt++;
        this.repeatSaving.set(false);
        this.repeatError.set(null);
        this.repeatContext.set(null);
    }

    protected async saveRecurringManagement(change: {
        readonly rule: RecurringTaskConversionRule;
        readonly firstOccurrenceDate: string;
        readonly completionHeadAvailable: boolean;
    }): Promise<void> {
        const active = this.activeManagement();
        if (!active || this.managementSaving() || this.tasksStore.mutating()) return;
        const operation = active.context.action === 'resume' ? 'resume' : 'revision';
        if (
            (operation === 'revision' &&
                this.tasksStore.hasPendingRecurringSeriesRuleRevision(active.series.id)) ||
            (operation === 'resume' &&
                this.tasksStore.hasPendingRecurringSeriesResume(active.series.id))
        )
            return;
        this.managementSaving.set(true);
        this.managementError.set(null);
        try {
            if (active.context.action === 'edit-repetition') {
                if (active.series.state !== 'active' || change.rule.mode !== active.series.mode)
                    return;
                if (change.rule.mode === 'fixed') {
                    await this.tasksStore.reviseFixedRecurringRule(
                        active.series.id,
                        change.firstOccurrenceDate,
                        change.rule,
                        active.context.baseline,
                    );
                } else {
                    await this.tasksStore.reviseCompletionRecurringRule(
                        active.series.id,
                        change.rule,
                        active.context.baseline,
                    );
                }
            } else {
                if (active.series.state !== 'paused' || change.rule.mode !== active.series.mode)
                    return;
                if (change.rule.mode === 'fixed') {
                    await this.tasksStore.resumeFixedRecurringSeries(
                        active.series.id,
                        change.firstOccurrenceDate,
                        change.rule,
                        active.context.baseline,
                    );
                } else {
                    if (active.headState === 'invalid') {
                        throw new Error(
                            'This paused completion-based repetition has no valid advancing occurrence. Refresh the series before resuming.',
                        );
                    }
                    const intention: CompletionRecurringSeriesResumeIntent =
                        active.headState === 'headless'
                            ? {
                                  kind: 'restart_headless',
                                  restartDate: change.firstOccurrenceDate,
                                  rule: change.rule,
                              }
                            : active.head
                              ? {
                                    kind: 'retain_head',
                                    expectedHeadId: active.head.id,
                                    rule: change.rule,
                                }
                              : {
                                    kind: 'restart_headless',
                                    restartDate: change.firstOccurrenceDate,
                                    rule: change.rule,
                                };
                    await this.tasksStore.resumeCompletionRecurringSeries(
                        active.series.id,
                        intention,
                        active.context.baseline,
                    );
                }
            }
            if (this.ownsManagementContext(active.context)) this.closeManagement();
        } catch (error: unknown) {
            if (this.ownsManagementContext(active.context)) {
                this.managementError.set(
                    error instanceof Error
                        ? error.message
                        : 'Could not save the repetition change.',
                );
            }
        } finally {
            if (this.ownsManagementContext(active.context)) this.managementSaving.set(false);
        }
    }

    protected async retryRecurringManagement(): Promise<void> {
        const active = this.activeManagement();
        if (!active || this.managementSaving() || this.tasksStore.mutating()) return;
        this.managementSaving.set(true);
        this.managementError.set(null);
        try {
            if (
                active.context.action === 'edit-repetition' &&
                this.tasksStore.hasPendingRecurringSeriesRuleRevision(active.series.id)
            )
                await this.tasksStore.retryRecurringSeriesRuleRevision(active.series.id);
            else if (
                active.context.action === 'resume' &&
                this.tasksStore.hasPendingRecurringSeriesResume(active.series.id)
            )
                await this.tasksStore.retryRecurringSeriesResume(active.series.id);
            else return;
            if (this.ownsManagementContext(active.context)) this.closeManagement();
        } catch (error: unknown) {
            if (this.ownsManagementContext(active.context)) {
                this.managementError.set(
                    error instanceof Error
                        ? error.message
                        : 'Could not confirm the original request.',
                );
            }
        } finally {
            if (this.ownsManagementContext(active.context)) this.managementSaving.set(false);
        }
    }

    protected closeManagement(): void {
        const context = this.managementContext();
        const canRestoreFocus = !!context && this.ownsManagementContext(context);
        this.managementAttempt++;
        this.managementContext.set(null);
        this.managementError.set(null);
        this.managementSaving.set(false);
        if (
            context &&
            canRestoreFocus &&
            context.sessionGeneration === this.auth.sessionGeneration() &&
            context.url === this.router.url &&
            context.trigger.isConnected
        )
            context.trigger.focus();
    }

    private ownsManagementContext(
        context: NonNullable<ReturnType<typeof this.managementContext>>,
    ): boolean {
        const active = this.managementContext();
        return (
            !!active &&
            active.attemptId === context.attemptId &&
            this.managementAttempt === context.attemptId &&
            active.seriesId === context.seriesId &&
            active.userId === context.userId &&
            active.url === context.url &&
            active.sessionGeneration === context.sessionGeneration &&
            active.userId === this.auth.userId() &&
            active.url === this.router.url &&
            active.sessionGeneration === this.auth.sessionGeneration()
        );
    }

    private ownsRepeatAttempt(
        context: { taskId: string; userId: string; url: string; sessionGeneration: number },
        attempt: number,
    ): boolean {
        const active = this.repeatContext();
        return (
            this.repeatAttempt === attempt &&
            active?.taskId === context.taskId &&
            active.userId === context.userId &&
            active.url === context.url &&
            active.sessionGeneration === context.sessionGeneration &&
            this.auth.userId() === context.userId &&
            this.router.url === context.url &&
            this.auth.sessionGeneration() === context.sessionGeneration
        );
    }

    protected retrySchedule(): void {
        const failure = this.failedSchedule();
        if (
            !failure ||
            failure.userId !== this.auth.userId() ||
            failure.editorVersion !== this.editorVersion ||
            failure.sessionGeneration !== this.auth.sessionGeneration() ||
            failure.url !== this.router.url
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
        if (this.tasksStore.hasPendingRecurringOccurrenceReschedule(failure.taskId)) {
            void this.retryRecurringSchedule(
                failure.taskId,
                failure.userId,
                failure.editorVersion,
                failure.sessionGeneration,
                failure.url,
            );
        } else {
            void this.persistSchedule(task, failure.selection);
        }
    }

    private async retryRecurringSchedule(
        taskId: string,
        userId: string,
        editorVersion: number,
        sessionGeneration: number,
        url: string,
    ): Promise<void> {
        const ownsAttempt = () =>
            userId === this.auth.userId() &&
            editorVersion === this.editorVersion &&
            sessionGeneration === this.auth.sessionGeneration() &&
            url === this.router.url;
        if (!ownsAttempt()) return;
        this.scheduleSaving.set(true);
        this.scheduleError.set(null);
        try {
            await this.tasksStore.retryRecurringOccurrenceReschedule(taskId);
            if (ownsAttempt()) {
                this.failedSchedule.set(null);
            }
        } catch {
            if (ownsAttempt()) {
                this.scheduleError.set(
                    this.tasksStore.error() ?? 'Could not confirm the original scheduling change.',
                );
            }
        } finally {
            if (ownsAttempt()) this.scheduleSaving.set(false);
        }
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
        const sessionGeneration = this.auth.sessionGeneration();
        const url = this.router.url;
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
        } catch (caught: unknown) {
            if (caught instanceof RecurringRescheduleKeepConfirmationRequiredError) {
                if (
                    version !== this.saveVersion ||
                    editorVersion !== this.editorVersion ||
                    task.user_id !== this.auth.userId() ||
                    sessionGeneration !== this.auth.sessionGeneration() ||
                    url !== this.router.url
                )
                    return;
                this.confirmationService.confirm({
                    header: 'Keep this occurrence outstanding?',
                    message:
                        'The occurrence will stay outstanding. Its original recurrence schedule will not change.',
                    acceptLabel: 'Keep outstanding',
                    rejectLabel: 'Cancel',
                    accept: () =>
                        void this.confirmKeepReschedule(
                            task,
                            selection,
                            editorVersion,
                            sessionGeneration,
                            url,
                            version,
                        ),
                });
                return;
            }
            if (
                version === this.saveVersion &&
                editorVersion === this.editorVersion &&
                this.auth.userId() === task.user_id &&
                sessionGeneration === this.auth.sessionGeneration() &&
                url === this.router.url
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
                    sessionGeneration,
                    url,
                });
            }
        } finally {
            if (version === this.saveVersion) {
                this.pendingScheduleSnapshot = null;
                this.scheduleSaving.set(false);
            }
        }
    }

    private async confirmKeepReschedule(
        task: Task,
        selection: TaskDateSelection,
        editorVersion: number,
        sessionGeneration: number,
        url: string,
        saveVersion: number,
    ): Promise<void> {
        const ownerId = task.user_id;
        if (
            !ownerId ||
            ownerId !== this.auth.userId() ||
            editorVersion !== this.editorVersion ||
            saveVersion !== this.saveVersion ||
            sessionGeneration !== this.auth.sessionGeneration() ||
            url !== this.router.url ||
            !this.recurrenceEnabled
        )
            return;
        this.scheduleSaving.set(true);
        this.scheduleError.set(null);
        try {
            await this.tasksStore.confirmRecurringOccurrenceKeep(
                task.id,
                selection.field,
                selection.date,
            );
            if (
                ownerId === this.auth.userId() &&
                editorVersion === this.editorVersion &&
                saveVersion === this.saveVersion &&
                sessionGeneration === this.auth.sessionGeneration() &&
                url === this.router.url
            ) {
                this.failedSchedule.set(null);
            }
        } catch {
            if (
                ownerId === this.auth.userId() &&
                editorVersion === this.editorVersion &&
                saveVersion === this.saveVersion &&
                sessionGeneration === this.auth.sessionGeneration() &&
                url === this.router.url
            ) {
                this.scheduleError.set(
                    this.tasksStore.error() ?? 'Could not keep this occurrence outstanding.',
                );
                this.failedSchedule.set({
                    taskId: task.id,
                    userId: ownerId,
                    selection,
                    editorVersion,
                    sessionGeneration,
                    url,
                });
            }
        } finally {
            if (
                editorVersion === this.editorVersion &&
                saveVersion === this.saveVersion &&
                sessionGeneration === this.auth.sessionGeneration() &&
                url === this.router.url
            )
                this.scheduleSaving.set(false);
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
