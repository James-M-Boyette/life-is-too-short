import type { Task } from '@/features/tasks/models/tasks.model';
import type { RecurringSeries, RecurringTask } from './recurrence-read.model';

export function isExpiredReplaceOccurrence(task: Task, now = Date.now()): boolean {
    const occurrence = task as Partial<RecurringTask>;
    if (
        occurrence.recurrence_outcome !== 'pending' ||
        occurrence.recurrence_policy !== 'replace' ||
        occurrence.keep_outstanding_override ||
        !occurrence.original_expires_at
    )
        return false;
    const expiry = Date.parse(occurrence.original_expires_at);
    return Number.isFinite(expiry) && expiry <= now;
}

export function canOccurrenceAdvance(
    task: Task,
    series: RecurringSeries,
    tasks: readonly Task[],
): boolean {
    const occurrence = task as Partial<RecurringTask>;
    return (
        series.mode === 'after_completion' &&
        occurrence.recurrence_outcome === 'pending' &&
        occurrence.recurrence_advanced_at === null &&
        series.advancing_task_id === task.id &&
        !tasks.some(
            (candidate) => (candidate as Partial<RecurringTask>).generated_from_task_id === task.id,
        )
    );
}

export function isValidCompletionAdvancingHead(
    ownerId: string,
    series: RecurringSeries,
    task: Task | null,
    tasks: readonly Task[],
): task is Task & RecurringTask {
    if (!task || !series.advancing_task_id || task.id !== series.advancing_task_id) return false;
    const occurrence = task as Partial<RecurringTask>;
    return (
        task.user_id === ownerId &&
        !task.is_done &&
        task.status !== 'done' &&
        !task.completed_at &&
        occurrence.recurring_series_id === series.id &&
        occurrence.recurrence_outcome === 'pending' &&
        occurrence.recurrence_advanced_at === null &&
        !tasks.some(
            (candidate) => (candidate as Partial<RecurringTask>).generated_from_task_id === task.id,
        )
    );
}
