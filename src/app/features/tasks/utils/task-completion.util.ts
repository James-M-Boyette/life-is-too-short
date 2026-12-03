import type { Task } from '@/features/tasks/models/tasks.model';
import { getLocalDateString } from '@/shared/utils/date.util';

export function groupCompletedTasks(
    tasks: readonly Task[],
    today: string,
): {
    today: Task[];
    earlier: Task[];
} {
    const datedTasks = tasks.map((task) => {
        const timestamp = task.completed_at ? Date.parse(task.completed_at) : NaN;

        return { task, timestamp: Number.isFinite(timestamp) ? timestamp : null };
    });

    datedTasks.sort((a, b) => {
        if (a.timestamp !== b.timestamp) {
            if (a.timestamp === null) return 1;
            if (b.timestamp === null) return -1;
            return b.timestamp - a.timestamp;
        }

        return a.task.id < b.task.id ? -1 : a.task.id > b.task.id ? 1 : 0;
    });

    const groups: { today: Task[]; earlier: Task[] } = { today: [], earlier: [] };

    for (const { task, timestamp } of datedTasks) {
        const group =
            timestamp !== null && getLocalDateString(new Date(timestamp)) === today
                ? groups.today
                : groups.earlier;

        group.push(task);
    }

    return groups;
}
