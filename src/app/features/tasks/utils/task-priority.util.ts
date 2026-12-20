import type { TaskPriority } from '@/features/tasks/models/task-priority.model';
import type { Task } from '@/features/tasks/models/tasks.model';

/** Sort only within the caller's existing date/list boundary; input order breaks ties. */
export function sortTasksByPriority(
    tasks: readonly Task[],
    priorities: readonly TaskPriority[],
): Task[] {
    const orderById = new Map(priorities.map((priority) => [priority.id, priority.sort_order]));
    const neutralOrder =
        priorities.find((priority) => priority.is_default && priority.archived_at === null)
            ?.sort_order ?? 0;

    return tasks
        .map((task, index) => ({
            task,
            index,
            order: task.priority_id
                ? (orderById.get(task.priority_id) ?? neutralOrder)
                : neutralOrder,
        }))
        .sort((left, right) => left.order - right.order || left.index - right.index)
        .map(({ task }) => task);
}

export function findTaskPriority(
    priorityId: string | null | undefined,
    priorities: readonly TaskPriority[],
): TaskPriority | null {
    return priorityId ? (priorities.find((priority) => priority.id === priorityId) ?? null) : null;
}
