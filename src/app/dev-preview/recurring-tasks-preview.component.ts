import { CommonModule } from '@angular/common';
import { Component, computed, signal } from '@angular/core';

import { TaskListComponent } from '@/features/tasks/components/task-list/task-list.component';
import { RepeatEditorComponent } from '@/features/tasks/components/repeat-editor/repeat-editor.component';
import { TaskSchedulerComponent } from '@/features/tasks/components/task-scheduler/task-scheduler.component';
import type { RecurringTaskActionRequest } from '@/features/tasks/models/recurring-task-action.model';
import type { TaskRepeatRequested } from '@/features/tasks/models/task-repeat-request.model';
import type { Task } from '@/features/tasks/models/tasks.model';
import type {
    TaskDateSelection,
    TaskScheduleRequest,
} from '@/features/tasks/models/task-schedule.model';
import type {
    RecurrenceAwareWorkingSet,
    RecurringRuleVersion,
    RecurringSeries,
    RecurringTask,
} from '@/features/tasks/recurrence/recurrence-read.model';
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
    imports: [CommonModule, TaskListComponent, RepeatEditorComponent, TaskSchedulerComponent],
    templateUrl: './recurring-tasks-preview.component.html',
    styleUrl: './recurring-tasks-preview.component.scss',
})
export class RecurringTasksPreviewComponent {
    private readonly taskState = signal<Task & Partial<RecurringTask>>({ ...initialTask });
    private readonly conversion = signal<RecurringTaskConversionRule | null>(null);
    private readonly seriesState = signal<'active' | 'paused' | 'ended'>('active');
    protected readonly currentRule = signal<RecurringRuleVersion | null>(null);
    protected readonly editorMode = signal<'convert' | 'revise' | 'resume'>('convert');
    private readonly completionHead = signal(true);
    protected readonly managementTask = signal<Task | null>(null);
    private readonly pendingAction = signal<
        RecurringTaskActionRequest['action'] | 'keep-reschedule' | null
    >(null);
    protected readonly scheduleTask = signal<Task | null>(null);
    private readonly scheduledSelection = signal<TaskDateSelection | null>(null);
    protected readonly restoreInformation = signal(false);

    protected readonly task = this.taskState.asReadonly();
    protected readonly tasks = computed(() => [this.taskState()]);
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
            created_at: task.created_at,
            updated_at: task.updated_at,
        };
        return {
            ownerId: task.user_id,
            tasks: [task],
            series: [series],
            rules: [rule],
            materializedSlots: [],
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

    protected confirmLocalAction(): void {
        const action = this.pendingAction();
        if (!action) return;
        if (action === 'pause') this.seriesState.set('paused');
        if (action === 'resume') this.seriesState.set('active');
        if (action === 'end') this.seriesState.set('ended');
        if (action === 'skip') {
            this.taskState.update((task) => ({ ...task, recurrence_outcome: 'skipped' }));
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
        this.conversion.set(null);
        this.currentRule.set(null);
        this.seriesState.set('active');
        this.editorMode.set('convert');
        this.pendingAction.set(null);
        this.managementTask.set(null);
        this.repeatEditorVisible.set(false);
    }

    protected taskCompleted(task: Task): void {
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

    protected openLocalSchedule(request: TaskScheduleRequest): void {
        if (request.taskId === this.taskState().id) this.scheduleTask.set(this.taskState());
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
        this.taskState.update((task) => ({ ...task, [selection.field]: selection.date }));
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
