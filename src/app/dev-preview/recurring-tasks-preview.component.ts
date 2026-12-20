import { CommonModule } from '@angular/common';
import { Component, computed, signal } from '@angular/core';

import { TaskListComponent } from '@/features/tasks/components/task-list/task-list.component';
import { RepeatEditorComponent } from '@/features/tasks/components/repeat-editor/repeat-editor.component';
import { TaskSchedulerComponent } from '@/features/tasks/components/task-scheduler/task-scheduler.component';
import type { RecurringTaskActionRequest } from '@/features/tasks/models/recurring-task-action.model';
import type { TaskRepeatRequested } from '@/features/tasks/models/task-repeat-request.model';
import type { TaskPriority } from '@/features/tasks/models/task-priority.model';
import type { Task } from '@/features/tasks/models/tasks.model';
import type {
    TaskDateSelection,
    TaskScheduleRequest,
} from '@/features/tasks/models/task-schedule.model';
import type {
    RecurrenceAwareWorkingSet,
    ProjectedOccurrence,
    RecurringRuleVersion,
    RecurringSeries,
    RecurringTask,
} from '@/features/tasks/recurrence/recurrence-read.model';
import type { RecurringTaskConversionRule } from '@/features/tasks/recurrence/recurrence-conversion.model';
import type {
    MaterializedTaskAction,
    ProjectedOccurrenceActionRequest,
    ProjectedSeriesActionRequest,
} from '@/features/tasks/models/recurring-task-action.model';

const initialTask: Task = {
    id: 'ui-preview-task-1',
    user_id: 'ui-preview-user',
    project_id: null,
    title: 'Clean garage',
    is_done: false,
    completed_at: null,
    description: 'Seasonal clean-up and donation sorting.',
    priority_id: 'ui-preview-priority-high',
    priority_overridden: false,
    planned_date: '2026-12-08',
    due_date: '2026-12-11',
    due_at: null,
    project_position: 1,
    planned_position: 1,
    status: 'todo',
    created_at: '2026-12-08T12:00:00.000Z',
    updated_at: '2026-12-08T12:00:00.000Z',
};

const companionTask: Task = {
    id: 'ui-preview-task-2',
    user_id: 'ui-preview-user',
    project_id: null,
    title: 'Review release notes',
    is_done: false,
    completed_at: null,
    description: null,
    priority_id: 'ui-preview-priority-normal',
    priority_overridden: false,
    planned_date: '2026-12-09',
    due_date: null,
    due_at: null,
    project_position: 2,
    planned_position: 2,
    status: 'todo',
    created_at: '2026-12-08T12:00:00.000Z',
    updated_at: '2026-12-08T12:00:00.000Z',
};

const scrollFixtureTasks: readonly Task[] =
    typeof window !== 'undefined' &&
    new URLSearchParams(window.location.search).get('scroll-fixture') === '1'
        ? Array.from({ length: 28 }, (_, index) => ({
              ...companionTask,
              id: `ui-preview-scroll-task-${index + 1}`,
              title: `Board test task ${String(index + 1).padStart(2, '0')}`,
              priority_id: 'ui-preview-priority-high',
              planned_date: index % 3 === 0 ? '2026-12-09' : index % 3 === 1 ? null : '2026-12-01',
              planned_position: index + 3,
              project_position: index + 3,
          }))
        : [];

const previewPriorities: readonly TaskPriority[] = [
    {
        id: 'ui-preview-priority-high',
        user_id: 'ui-preview-user',
        name: 'High',
        sort_order: 10,
        text_color: '#FFFFFF',
        background_color: '#AD3029',
        icon_identifier: 'flag',
        is_default: false,
        archived_at: null,
        created_at: '2026-12-08T12:00:00.000Z',
        updated_at: '2026-12-08T12:00:00.000Z',
    },
    {
        id: 'ui-preview-priority-normal',
        user_id: 'ui-preview-user',
        name: 'Normal',
        sort_order: 20,
        text_color: '#FFFFFF',
        background_color: '#176C84',
        icon_identifier: null,
        is_default: true,
        archived_at: null,
        created_at: '2026-12-08T12:00:00.000Z',
        updated_at: '2026-12-08T12:00:00.000Z',
    },
    {
        id: 'ui-preview-priority-low',
        user_id: 'ui-preview-user',
        name: 'Low',
        sort_order: 30,
        text_color: '#52666B',
        background_color: '#EAF2F1',
        icon_identifier: null,
        is_default: false,
        archived_at: null,
        created_at: '2026-12-08T12:00:00.000Z',
        updated_at: '2026-12-08T12:00:00.000Z',
    },
];

@Component({
    selector: 'app-recurring-tasks-preview',
    standalone: true,
    imports: [CommonModule, TaskListComponent, RepeatEditorComponent, TaskSchedulerComponent],
    templateUrl: './recurring-tasks-preview.component.html',
    styleUrl: './recurring-tasks-preview.component.scss',
})
export class RecurringTasksPreviewComponent {
    private readonly taskState = signal<Task & Partial<RecurringTask>>({ ...initialTask });
    private readonly companionTaskState = signal<Task>({ ...companionTask });
    private readonly scrollFixtureTaskState = signal<Task[]>([...scrollFixtureTasks]);
    private readonly seriesTemplatePriorityId = signal<string | null>(null);
    private readonly conversion = signal<RecurringTaskConversionRule | null>(null);
    protected readonly seriesState = signal<'active' | 'paused' | 'ended'>('active');
    protected readonly currentRule = signal<RecurringRuleVersion | null>(null);
    protected readonly editorMode = signal<'convert' | 'revise' | 'resume'>('convert');
    private readonly completionHead = signal(true);
    protected readonly materializedTask = signal<(Task & Partial<RecurringTask>) | null>(null);
    protected readonly projectionRun = signal<'idle' | 'uncertain' | 'materialized'>('idle');
    protected readonly projectionMode = signal<'success' | 'uncertain'>('success');
    protected readonly projectionScope = signal<'today' | 'upcoming'>('upcoming');
    protected readonly projectionCutoverApplied = signal(false);
    protected readonly projectionMessage = signal<string | null>(null);
    protected readonly materializedAction = signal<MaterializedTaskAction | null>(null);
    private readonly pendingProjectionAction = signal<ProjectedOccurrenceActionRequest | null>(
        null,
    );
    protected readonly managementTask = signal<Task | null>(null);
    private readonly pendingAction = signal<
        RecurringTaskActionRequest['action'] | 'keep-reschedule' | null
    >(null);
    protected readonly scheduleTask = signal<Task | null>(null);
    private readonly scheduledSelection = signal<TaskDateSelection | null>(null);
    protected readonly restoreInformation = signal(false);

    protected readonly task = this.taskState.asReadonly();
    protected readonly priorities = previewPriorities;
    protected readonly scrollFixtureTaskCount = scrollFixtureTasks.length;
    protected readonly tasks = computed(() => [
        ...[this.taskState(), this.companionTaskState(), this.materializedTask()].filter(
            (task): task is Task & Partial<RecurringTask> => task !== null,
        ),
        ...this.scrollFixtureTaskState(),
    ]);
    protected readonly scrollFixtureEnabled = scrollFixtureTasks.length > 0;
    private readonly boardFixtureTasks = computed(() => [
        this.taskState(),
        this.companionTaskState(),
        ...this.scrollFixtureTaskState(),
        ...(this.materializedTask() ? [this.materializedTask()!] : []),
    ]);
    protected readonly plannedBoardTasks = computed(() =>
        this.boardFixtureTasks().filter((task) => task.planned_date === '2026-12-09'),
    );
    protected readonly unscheduledBoardTasks = computed(() =>
        this.boardFixtureTasks().filter(
            (task) => task.planned_date === null && task.due_date === null,
        ),
    );
    protected readonly overdueBoardTasks = computed(() =>
        this.boardFixtureTasks().filter(
            (task) => task.planned_date !== null && task.planned_date < '2026-12-09',
        ),
    );
    protected readonly projectionDate = computed(() =>
        this.projectionScope() === 'today' ? '2026-12-09' : '2026-12-10',
    );
    protected readonly projectedOccurrences = computed<readonly ProjectedOccurrence[]>(() => {
        const task = this.taskState();
        const rule = this.currentRule();
        if (
            !task.recurring_series_id ||
            !rule ||
            rule.mode !== 'fixed' ||
            this.seriesState() !== 'active' ||
            this.projectionRun() === 'materialized' ||
            this.projectionCutoverApplied()
        )
            return [];
        return [
            {
                kind: 'projection',
                seriesId: task.recurring_series_id,
                ruleVersionId: rule.id,
                slotIndex: 1,
                slotKey: JSON.stringify([task.recurring_series_id, rule.id, 1]),
                dateField: rule.date_field,
                originalScheduledDate: this.projectionDate(),
                availableOn: { date: this.projectionDate(), timeZone: rule.timezone },
                expiresOn: null,
                title: task.title,
                description: task.description,
                projectId: task.project_id,
                priorityId: this.seriesTemplatePriorityId(),
            },
        ];
    });
    protected readonly repeatEditorVisible = signal(false);
    protected readonly confirmation = this.pendingAction.asReadonly();
    protected readonly previewStates = ['active', 'paused', 'ended'] as const;
    protected readonly hasNoPendingOperation = (_seriesId: string) => false;
    protected readonly completionHeadState = computed(() =>
        this.completionHead() ? 'available' : 'headless',
    );
    protected readonly recurrenceSnapshot = computed(() => {
        const task = this.taskState();
        const rule = this.currentRule();
        if (!task.recurring_series_id || !rule) return null;
        const series: RecurringSeries = {
            id: task.recurring_series_id,
            user_id: task.user_id,
            state: this.seriesState(),
            mode: rule.mode,
            template_title: task.title,
            template_description: task.description,
            template_project_id: task.project_id,
            current_rule_id: rule.id,
            generation_revision: 1,
            last_generated_rule_id: rule.id,
            last_generated_index: 0,
            reconciled_through: null,
            advancing_task_id:
                rule.mode === 'after_completion' && this.completionHead() ? task.id : null,
            next_work_at: null,
            template_priority_id: this.seriesTemplatePriorityId(),
            created_at: task.created_at,
            updated_at: task.updated_at,
        };
        return {
            ownerId: task.user_id,
            tasks: this.tasks(),
            series: [series],
            rules: [rule],
            materializedSlots: this.materializedTask()
                ? [
                      {
                          seriesId: task.recurring_series_id,
                          ruleVersionId: this.currentRule()!.id,
                          slotIndex: 1,
                          slotKey: JSON.stringify([
                              task.recurring_series_id,
                              this.currentRule()!.id,
                              1,
                          ]),
                          taskId: this.materializedTask()!.id,
                          outcome: this.materializedTask()!.recurrence_outcome ?? 'pending',
                          recurrenceAdvancedAt:
                              this.materializedTask()!.recurrence_advanced_at ?? null,
                          originalScheduledDate: this.materializedTask()!.original_scheduled_date,
                      },
                  ]
                : [],
            projectionHorizon: { fromDate: '2026-12-08', throughDate: '2027-03-08' },
            managementPage: {
                series: [],
                currentRuleVersions: [],
                pageSize: 50,
                hasMore: false,
                nextCursor: null,
            },
            resourceLimits: {
                maxProjectionHorizonDays: 120,
                managementPageSizeMax: 100,
                maxResponseBytes: 2_000_000,
                statementTimeoutMs: 15_000,
                workingSetTaskLimit: null,
            },
            contractVersion: 1,
            consistency: { status: 'consistent', reasons: [] },
        } as RecurrenceAwareWorkingSet;
    });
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
        const ruleId = 'ui-preview-rule-1';
        const seriesId = 'ui-preview-series-1';
        this.taskState.update((task) => ({
            ...task,
            [rule.dateField]: rule.anchorDate,
            recurring_series_id: seriesId,
            recurrence_rule_id: ruleId,
            recurrence_index: 0,
            original_scheduled_date: rule.anchorDate,
            original_available_at: `${rule.anchorDate}T00:00:00.000Z`,
            original_expires_on: null,
            original_expires_at: null,
            recurrence_policy: rule.mode === 'fixed' ? rule.unfinishedPolicy : null,
            keep_outstanding_override: false,
            recurrence_outcome: 'pending',
            outcome_effective_at: null,
            outcome_recorded_at: null,
            recurrence_revision: 1,
            recurrence_advanced_at: null,
            recurrence_calendar_anchor_date: rule.anchorDate,
            generated_from_task_id: null,
        }));
        this.seriesTemplatePriorityId.set(this.taskState().priority_id ?? null);
        this.currentRule.set(this.toRuleVersion(rule, ruleId, seriesId));
        this.conversion.set(rule);
        this.repeatEditorVisible.set(false);
    }

    protected requestRecurringAction(request: RecurringTaskActionRequest): void {
        if (request.action === 'edit-repetition' || request.action === 'resume') {
            this.editorMode.set(request.action === 'resume' ? 'resume' : 'revise');
            this.managementTask.set(this.taskState());
            this.repeatEditorVisible.set(true);
            return;
        }
        if (request.action === 'retry-series') {
            this.pendingAction.set('retry-series');
            return;
        }
        this.pendingAction.set(request.action);
    }

    protected chooseProjectionMode(mode: 'success' | 'uncertain'): void {
        this.projectionMode.set(mode);
        this.projectionRun.set('idle');
        this.projectionMessage.set(null);
    }

    protected simulateRuleCutover(): void {
        this.projectionCutoverApplied.set(true);
        this.projectionMessage.set(
            'Mock rule cutover removed the old unmaterialized projection. Persisted occurrence rows remain unchanged.',
        );
    }

    protected projectedActionRequested(request: ProjectedOccurrenceActionRequest): void {
        if (this.projectionMode() === 'uncertain' && this.projectionRun() !== 'materialized') {
            this.pendingProjectionAction.set(request);
            this.projectionRun.set('uncertain');
            this.projectionMessage.set(
                'The mock response was lost; the original slot and request remain available to retry.',
            );
            return;
        }
        this.materializePreview(request);
    }

    protected projectedSeriesActionRequested(request: ProjectedSeriesActionRequest): void {
        this.pendingAction.set(request.action);
    }

    protected retryProjectionMaterialization(): void {
        const request = this.pendingProjectionAction();
        if (!request) return;
        this.pendingProjectionAction.set(null);
        this.materializePreview(request);
    }

    private materializePreview(request: ProjectedOccurrenceActionRequest): void {
        const rule = this.currentRule();
        if (!rule || rule.mode !== 'fixed' || this.materializedTask()) return;
        const projection = request.projection;
        const task = {
            ...this.taskState(),
            id: 'ui-preview-materialized-slot-1',
            planned_date: null,
            due_date: null,
            [projection.dateField]: projection.originalScheduledDate,
            is_done: false,
            status: 'todo',
            recurring_series_id: projection.seriesId,
            recurrence_rule_id: projection.ruleVersionId,
            recurrence_index: projection.slotIndex,
            original_scheduled_date: projection.originalScheduledDate,
            original_available_at: `${projection.originalScheduledDate}T00:00:00.000Z`,
            original_expires_on: null,
            original_expires_at: null,
            recurrence_policy: rule.unfinished_policy,
            priority_id: this.seriesTemplatePriorityId(),
            priority_overridden: false,
            keep_outstanding_override: false,
            recurrence_outcome: 'pending' as const,
            outcome_effective_at: null,
            outcome_recorded_at: null,
            recurrence_revision: 1,
            recurrence_advanced_at: null,
            recurrence_calendar_anchor_date: rule.anchor_date,
            generated_from_task_id: null,
        } as Task & Partial<RecurringTask>;
        this.materializedTask.set(task);
        this.pendingProjectionAction.set(null);
        this.projectionRun.set('materialized');
        this.projectionMessage.set(
            'Local slot materialized. The persisted task now owns the action.',
        );
        if (request.action === 'complete') this.taskCompleted(task);
        else if (request.action === 'skip') this.pendingAction.set('skip');
        else {
            this.materializedAction.set({
                requestId: crypto.randomUUID(),
                taskId: task.id,
                seriesId: projection.seriesId,
                ruleVersionId: projection.ruleVersionId,
                slotIndex: projection.slotIndex,
                originalScheduledDate: projection.originalScheduledDate,
                sessionGeneration: 0,
                route: '/ui-preview',
                action: request.action,
                dateField: projection.dateField,
            });
        }
    }

    protected clearMaterializedAction(requestId: string): void {
        if (this.materializedAction()?.requestId === requestId) this.materializedAction.set(null);
    }

    protected confirmLocalAction(): void {
        const action = this.pendingAction();
        if (!action) return;
        if (action === 'pause') this.seriesState.set('paused');
        if (action === 'resume') this.seriesState.set('active');
        if (action === 'end') this.seriesState.set('ended');
        if (action === 'skip') {
            if (this.materializedTask())
                this.materializedTask.update((task) =>
                    task ? { ...task, recurrence_outcome: 'skipped' } : null,
                );
            else this.taskState.update((task) => ({ ...task, recurrence_outcome: 'skipped' }));
        }
        this.pendingAction.set(null);
    }

    protected cancelLocalAction(): void {
        this.pendingAction.set(null);
        this.scheduledSelection.set(null);
    }

    protected saveLocalManagement(change: {
        readonly rule: RecurringTaskConversionRule;
        readonly firstOccurrenceDate: string;
    }): void {
        const existing = this.currentRule();
        if (!existing) return;
        const ruleId = 'ui-preview-rule-' + (existing.version_no + 1);
        const seriesId = this.taskState().recurring_series_id!;
        this.currentRule.set(this.toRuleVersion(change.rule, ruleId, seriesId));
        this.conversion.set(change.rule);
        if (this.editorMode() === 'resume') this.seriesState.set('active');
        this.repeatEditorVisible.set(false);
    }

    protected choosePreviewState(state: 'active' | 'paused' | 'ended'): void {
        if (this.taskState().recurring_series_id) this.seriesState.set(state);
    }

    protected toggleCompletionHead(): void {
        this.completionHead.update((available) => !available);
    }

    protected closeLocalSchedule(): void {
        this.scheduleTask.set(null);
    }

    protected closeRepeatEditor(): void {
        this.repeatEditorVisible.set(false);
        this.managementTask.set(null);
    }

    protected resetPreview(): void {
        this.taskState.set({ ...initialTask });
        this.companionTaskState.set({ ...companionTask });
        this.scrollFixtureTaskState.set([...scrollFixtureTasks]);
        this.seriesTemplatePriorityId.set(null);
        this.conversion.set(null);
        this.currentRule.set(null);
        this.seriesState.set('active');
        this.materializedTask.set(null);
        this.projectionRun.set('idle');
        this.projectionCutoverApplied.set(false);
        this.pendingProjectionAction.set(null);
        this.projectionMode.set('success');
        this.projectionMessage.set(null);
        this.materializedAction.set(null);
        this.editorMode.set('convert');
        this.pendingAction.set(null);
        this.managementTask.set(null);
        this.repeatEditorVisible.set(false);
    }

    protected seedMaterializedBoardOccurrence(): void {
        this.completeLocalConversion({
            mode: 'fixed',
            frequency: 'day',
            interval: 1,
            weekdays: null,
            anchorDate: '2026-12-08',
            endDate: null,
            dateField: 'planned_date',
            timeZone: 'UTC',
            unfinishedPolicy: 'replace',
        });
        const source = this.taskState();
        this.materializedTask.set({
            ...source,
            id: 'ui-preview-materialized-board-occurrence',
            planned_date: '2026-12-01',
            recurrence_index: 1,
            original_scheduled_date: '2026-12-09',
            original_available_at: '2026-12-09T00:00:00.000Z',
            generated_from_task_id: source.id,
        });
        this.projectionRun.set('materialized');
    }

    protected taskCompleted(task: Task): void {
        if (task.id === this.materializedTask()?.id) {
            this.materializedTask.update((current) =>
                current
                    ? {
                          ...current,
                          is_done: !current.is_done,
                          status: current.is_done ? 'todo' : 'done',
                          recurrence_outcome: current.is_done ? 'pending' : 'completed',
                          recurrence_advanced_at: current.is_done ? null : new Date().toISOString(),
                      }
                    : null,
            );
            this.projectionMessage.set(
                'Completed occurrence shown. No successor is predicted in this preview.',
            );
            return;
        }
        if (task.id !== this.taskState().id) return;
        if ((task as Partial<RecurringTask>).recurring_series_id) {
            if (this.taskState().is_done) this.restoreInformation.set(true);
            this.taskState.update((current) => ({
                ...current,
                is_done: !current.is_done,
                status: current.is_done ? 'todo' : 'done',
                recurrence_outcome: current.is_done ? 'pending' : 'completed',
                recurrence_advanced_at: current.is_done ? null : new Date().toISOString(),
            }));
        }
    }

    protected changeTaskPriority(change: { taskId: string; priorityId: string | null }): void {
        if (change.taskId === this.taskState().id) {
            this.taskState.update((task) => ({ ...task, priority_id: change.priorityId }));
        } else if (change.taskId === this.companionTaskState().id) {
            this.companionTaskState.update((task) => ({ ...task, priority_id: change.priorityId }));
        } else if (change.taskId === this.materializedTask()?.id) {
            this.materializedTask.update((task) =>
                task
                    ? { ...task, priority_id: change.priorityId, priority_overridden: true }
                    : null,
            );
        } else {
            this.scrollFixtureTaskState.update((tasks) =>
                tasks.map((task) =>
                    task.id === change.taskId ? { ...task, priority_id: change.priorityId } : task,
                ),
            );
        }
    }

    protected openLocalSchedule(request: TaskScheduleRequest): void {
        const task = this.tasks().find((candidate) => candidate.id === request.taskId);
        if (task) this.scheduleTask.set(task);
    }

    protected scheduleLocally(selection: TaskDateSelection): void {
        if (!this.scheduleTask()) return;
        if (this.taskState().recurring_series_id) {
            this.scheduledSelection.set(selection);
            this.pendingAction.set('keep-reschedule');
        } else {
            this.applyLocalSchedule(selection);
        }
    }

    protected confirmLocalKeep(): void {
        const selection = this.scheduledSelection();
        if (selection) this.applyLocalSchedule(selection);
        this.pendingAction.set(null);
        this.scheduledSelection.set(null);
    }

    private applyLocalSchedule(selection: TaskDateSelection): void {
        if (this.scheduleTask()?.id === this.materializedTask()?.id) {
            this.materializedTask.update((task) =>
                task ? { ...task, [selection.field]: selection.date } : null,
            );
        } else {
            this.taskState.update((task) => ({ ...task, [selection.field]: selection.date }));
        }
        this.scheduleTask.set(null);
    }

    protected dismissRestoreInformation(): void {
        this.restoreInformation.set(false);
    }

    private toRuleVersion(
        rule: RecurringTaskConversionRule,
        id: string,
        seriesId: string,
    ): RecurringRuleVersion {
        return {
            id,
            user_id: this.taskState().user_id,
            series_id: seriesId,
            mode: rule.mode,
            version_no: this.currentRule() ? this.currentRule()!.version_no + 1 : 1,
            definition_version: 1,
            frequency: rule.frequency,
            interval: rule.interval,
            weekdays: rule.mode === 'fixed' ? (rule.weekdays ?? null) : null,
            anchor_date: rule.anchorDate,
            end_date: rule.endDate ?? null,
            date_field: rule.dateField,
            timezone: rule.timeZone,
            unfinished_policy: rule.mode === 'fixed' ? rule.unfinishedPolicy : null,
            calendar_policy: 'clamp',
            generation_from: rule.anchorDate,
            generation_until: null,
            created_at: new Date().toISOString(),
        };
    }
}
