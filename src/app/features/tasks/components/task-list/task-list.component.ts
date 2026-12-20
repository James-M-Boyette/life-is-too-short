import { CdkDropList, type CdkDrag, type CdkDragDrop } from '@angular/cdk/drag-drop';
import { Component, computed, type ElementRef, input, output, viewChild } from '@angular/core';

import type { ProjectNode } from '@/features/projects/models/project.model';
import { TaskRowComponent } from '@/features/tasks/components/task-row/task-row.component';
import { ProjectedOccurrenceRowComponent } from '@/features/tasks/components/projected-occurrence-row/projected-occurrence-row.component';
import type { Task } from '@/features/tasks/models/tasks.model';
import type { TaskPriority } from '@/features/tasks/models/task-priority.model';
import type { RecurringTaskActionContext } from '@/features/tasks/models/recurring-task-action.model';
import { sortTasksByPriority } from '@/features/tasks/utils/task-priority.util';
import type { RecurringTaskActionRequest } from '@/features/tasks/models/recurring-task-action.model';
import type {
    MaterializedTaskAction,
    ProjectedOccurrenceActionRequest,
    ProjectedSeriesActionRequest,
} from '@/features/tasks/models/recurring-task-action.model';
import type { ProjectedOccurrence } from '@/features/tasks/recurrence/recurrence-read.model';

export interface ProjectedOccurrenceListGroup {
    readonly id: string;
    readonly label: string;
    readonly projections: readonly ProjectedOccurrence[];
}
import type { RecurrenceAwareWorkingSet } from '@/features/tasks/recurrence/recurrence-read.model';
import type { TaskRepeatRequested } from '@/features/tasks/models/task-repeat-request.model';

import type { TaskScheduleDrop } from '@/features/tasks/models/task-schedule-drop.model';
import type { TaskReorder } from '@/features/tasks/models/task-reorder.model';
import type { TaskOrderField } from '@/features/tasks/utils/task-ordering.util';
import type { TaskScheduleRequest } from '@/features/tasks/models/task-schedule.model';
import type {
    TaskListGroup,
    TaskGroupPlanningTransition,
} from '@/features/tasks/models/task-list-group.model';
import type {
    TaskContentChange,
    TaskContentFeedback,
} from '@/features/tasks/models/task-content.model';

@Component({
    selector: 'app-task-list',
    standalone: true,
    imports: [TaskRowComponent, ProjectedOccurrenceRowComponent, CdkDropList],
    templateUrl: './task-list.component.html',
    styleUrl: './task-list.component.scss',
})
export class TaskListComponent {
    readonly tasks = input.required<Task[]>();
    readonly projections = input<readonly ProjectedOccurrence[]>([]);
    readonly projectionGroups = input<readonly ProjectedOccurrenceListGroup[]>([]);
    readonly projectionStatus = input<'disabled' | 'loading' | 'ready' | 'unavailable'>('disabled');
    readonly materializedTaskAction = input<MaterializedTaskAction | null>(null);
    readonly contentFeedback = input<Partial<Record<string, TaskContentFeedback>>>({});
    readonly priorities = input<readonly TaskPriority[]>([]);
    readonly prioritySortEnabled = input(false);
    readonly groups = input<TaskListGroup[]>([]);
    readonly planningTransition = input<TaskGroupPlanningTransition | null>(null);
    readonly projects = input<ProjectNode[]>([]);
    readonly disabled = input(false);
    readonly recurrenceEnabled = input(false);
    readonly recurrenceSnapshot = input<RecurrenceAwareWorkingSet | null>(null);
    readonly hasPendingSeriesOperation = input<((seriesId: string) => boolean) | null>(null);
    readonly emptyMessage = input('No tasks.');
    readonly draggable = input(false);
    readonly dropListId = input('');
    readonly connectedDropLists = input<string[]>([]);
    readonly destinationDate = input<string | null>(null);
    readonly acceptsDrops = input(true);
    readonly sortable = input(false);
    readonly orderField = input<TaskOrderField>('planned_position');

    readonly toggleDone = output<Task>();
    readonly remove = output<string>();
    readonly scheduleRequested = output<TaskScheduleRequest>();
    readonly taskDropped = output<TaskScheduleDrop>();
    readonly taskReordered = output<TaskReorder>();
    readonly contentSaved = output<TaskContentChange>();
    readonly projectChange = output<{
        task: Task;
        projectId: string | null;
    }>();
    readonly repeatRequested = output<TaskRepeatRequested>();
    readonly recurringActionRequested = output<RecurringTaskActionRequest>();
    readonly projectedActionRequested = output<ProjectedOccurrenceActionRequest>();
    readonly projectedSeriesActionRequested = output<ProjectedSeriesActionRequest>();
    readonly materializedTaskActionHandled = output<string>();
    readonly priorityChange = output<{ taskId: string; priorityId: string | null }>();

    private readonly planningInsertionTarget =
        viewChild<ElementRef<HTMLElement>>('planningInsertionTarget');
    protected readonly planningTarget = computed(() => {
        if (!this.draggable()) return null;
        const transition = this.planningTransition();
        if (!transition) return null;
        const source = this.displayGroups().find((group) => group.id === transition.sourceGroupId);
        const target = this.displayGroups().find((group) => group.id === transition.targetGroupId);
        return source?.tasks.length && target ? { source, target, transition } : null;
    });
    protected readonly displayGroups = computed(() =>
        this.groups().map((group) => ({
            ...group,
            tasks: this.prioritySortEnabled()
                ? sortTasksByPriority(group.tasks, this.priorities())
                : group.tasks,
        })),
    );
    protected readonly displayTasks = computed(() =>
        this.displayGroups().length
            ? this.displayGroups().flatMap((group) => group.tasks)
            : this.prioritySortEnabled()
              ? sortTasksByPriority(this.tasks(), this.priorities())
              : this.tasks(),
    );
    protected readonly groupByTask = computed(() => {
        const result = new Map<string, TaskListGroup>();
        for (const group of this.displayGroups()) {
            for (const task of group.tasks) result.set(task.id, group);
        }
        return result;
    });
    protected readonly groupHeaders = computed(() => {
        const result = new Map<string, TaskListGroup>();
        for (const group of this.displayGroups()) {
            if (group.tasks.length) result.set(group.tasks[0].id, group);
        }
        return result;
    });

    protected readonly recurrenceContextsByTaskId = computed(() => {
        const contexts = new Map<string, RecurringTaskActionContext>();
        if (!this.recurrenceEnabled()) return contexts;

        const snapshot = this.recurrenceSnapshot();
        if (!snapshot || snapshot.consistency.status !== 'consistent') return contexts;

        const rules = [...snapshot.rules, ...snapshot.managementPage.currentRuleVersions];
        for (const task of this.tasks()) {
            if (snapshot.ownerId !== task.user_id) continue;

            const recurringTask = task as Partial<{
                recurring_series_id: string;
                recurrence_rule_id: string;
            }>;
            if (!recurringTask.recurring_series_id || !recurringTask.recurrence_rule_id) continue;

            const series =
                snapshot.series.find((item) => item.id === recurringTask.recurring_series_id) ??
                snapshot.managementPage.series.find(
                    (item) => item.id === recurringTask.recurring_series_id,
                );
            if (!series || series.user_id !== task.user_id) continue;

            const currentRule = rules.find(
                (item) => item.id === series.current_rule_id && item.series_id === series.id,
            );
            if (!currentRule) continue;

            const originRule =
                rules.find(
                    (item) =>
                        item.id === recurringTask.recurrence_rule_id &&
                        item.series_id === series.id,
                ) ?? null;
            contexts.set(task.id, { series, currentRule, originRule });
        }
        return contexts;
    });

    protected recurrenceContextFor(task: Task) {
        return this.recurrenceContextsByTaskId().get(task.id) ?? null;
    }

    protected materializedActionFor(task: Task): MaterializedTaskAction | null {
        const action = this.materializedTaskAction();
        const snapshot = this.recurrenceSnapshot();
        const authoritative = snapshot?.tasks.find((candidate) => candidate.id === task.id);
        const context = this.recurrenceContextFor(task);
        const recurring = task as Partial<{
            recurring_series_id: string;
            recurrence_rule_id: string;
            recurrence_index: number;
            original_scheduled_date: string;
            recurrence_outcome: string;
        }>;
        if (
            !action ||
            action.taskId !== task.id ||
            !this.recurrenceEnabled() ||
            this.disabled() ||
            !snapshot ||
            snapshot.consistency.status !== 'consistent' ||
            snapshot.ownerId !== task.user_id ||
            !authoritative ||
            authoritative.user_id !== task.user_id ||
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
            task.completed_at !== null
        )
            return null;

        const serverTask = authoritative as Partial<typeof recurring>;
        return serverTask.recurring_series_id === action.seriesId &&
            serverTask.recurrence_rule_id === action.ruleVersionId &&
            serverTask.recurrence_index === action.slotIndex &&
            serverTask.original_scheduled_date === action.originalScheduledDate &&
            serverTask.recurrence_outcome === 'pending' &&
            !authoritative.is_done &&
            authoritative.status !== 'done' &&
            authoritative.completed_at === null
            ? action
            : null;
    }

    protected seriesCanBeManaged(projection: ProjectedOccurrence): boolean {
        const snapshot = this.recurrenceSnapshot();
        if (!snapshot || snapshot.consistency.status !== 'consistent') return false;
        const series = [...snapshot.series, ...snapshot.managementPage.series].find(
            (candidate) => candidate.id === projection.seriesId,
        );
        return series?.state === 'active' && series.mode === 'fixed';
    }

    protected taskActionsDisabled(task: Task): boolean {
        const outcome = (task as Partial<{ recurrence_outcome: string }>).recurrence_outcome;
        return this.disabled() || outcome === 'missed' || outcome === 'skipped';
    }

    protected readonly canEnter = () => this.draggable() && this.acceptsDrops();

    protected readonly canSort = (
        index: number,
        drag: CdkDrag<Task>,
        drop: CdkDropList<Task[]>,
    ): boolean => {
        if (!this.draggable()) return false;
        // Entering from another column still changes scheduling, not just manual order.
        if (drag.dropContainer !== drop || !this.groups().length) return true;

        const group = this.groupByTask().get(drag.data.id);
        const target = this.displayTasks()[index];
        const planning = this.planningTarget();
        if (
            planning &&
            group === planning.source &&
            index >= 0 &&
            index < planning.target.tasks.length
        )
            return true;
        return !!group && !!target && this.groupByTask().get(target.id) === group;
    };

    protected onDrop(event: CdkDragDrop<Task[]>): void {
        if (!this.draggable() || this.disabled() || event.isPointerOverContainer === false) return;
        const task = event.item.data as Task;

        // A drop within the same list changes manual ordering.
        if (event.previousContainer === event.container) {
            if (!this.sortable()) return;
            const planning = this.planningTarget();
            if (planning && this.groupByTask().get(task.id) === planning.source) {
                const rect = this.planningInsertionTarget()?.nativeElement.getBoundingClientRect();
                const point = event.dropPoint;
                const atEnd =
                    !!rect &&
                    rect.height > 0 &&
                    !!point &&
                    point.x >= rect.left &&
                    point.x <= rect.right &&
                    point.y >= rect.top &&
                    point.y <= rect.bottom;
                const index = atEnd ? planning.target.tasks.length : event.currentIndex;
                if (atEnd || (index >= 0 && index < planning.target.tasks.length)) {
                    this.taskDropped.emit({
                        task,
                        plannedDate: planning.transition.plannedDate,
                        placement: {
                            previousTaskId: planning.target.tasks[index - 1]?.id ?? null,
                            nextTaskId: planning.target.tasks[index]?.id ?? null,
                        },
                    });
                    return;
                }
            }
            if (this.prioritySortEnabled()) return;
            if (event.previousIndex === event.currentIndex) {
                return;
            }

            let tasks = event.container.data;
            let previousIndex = event.previousIndex;
            let currentIndex = event.currentIndex;
            if (this.groups().length) {
                const group = this.groupByTask().get(task.id);
                const target = tasks[currentIndex];
                if (!group || !target || this.groupByTask().get(target.id) !== group) return;
                // Neighbors in another visual section must not affect this section's positions.
                tasks = tasks.filter((item) => this.groupByTask().get(item.id) === group);
                previousIndex = tasks.findIndex((item) => item.id === task.id);
                currentIndex = tasks.findIndex((item) => item.id === target.id);
                if (previousIndex < 0 || currentIndex < 0 || previousIndex === currentIndex) return;
            }

            this.taskReordered.emit({
                task,
                previousIndex,
                currentIndex,
                tasks,
                field: this.orderField(),
            });

            return;
        }

        // A drop into another column changes scheduling.
        // Preserve our existing horizontal drag-and-drop behavior.
        this.taskDropped.emit({
            task,
            plannedDate: this.destinationDate(),
        });
    }
}
