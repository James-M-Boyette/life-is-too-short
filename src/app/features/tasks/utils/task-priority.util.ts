import {
    IconBookmark,
    IconBolt,
    IconFlag,
    IconHeart,
    IconStar,
    type TablerIcon,
} from '@tabler/icons-angular';

import type { TaskPriority } from '@/features/tasks/models/task-priority.model';
import type { Task } from '@/features/tasks/models/tasks.model';

export const TASK_PRIORITY_ICON_OPTIONS: readonly {
    readonly id: string | null;
    readonly label: string;
    readonly icon: TablerIcon | null;
}[] = [
    { id: null, label: 'No icon', icon: null },
    { id: 'flag', label: 'Flag', icon: IconFlag },
    { id: 'bolt', label: 'Bolt', icon: IconBolt },
    { id: 'star', label: 'Star', icon: IconStar },
    { id: 'heart', label: 'Heart', icon: IconHeart },
    { id: 'bookmark', label: 'Bookmark', icon: IconBookmark },
];

const priorityIcons = new Map(TASK_PRIORITY_ICON_OPTIONS.map((option) => [option.id, option.icon]));

export function taskPriorityIcon(identifier: string | null): TablerIcon | null {
    return priorityIcons.get(identifier) ?? null;
}

export function hasWcagAaContrast(textColor: string, backgroundColor: string): boolean {
    const parse = (value: string) => {
        if (!/^#[0-9a-f]{6}$/i.test(value)) return null;
        return [1, 3, 5].map((offset) => Number.parseInt(value.slice(offset, offset + 2), 16));
    };
    const text = parse(textColor);
    const background = parse(backgroundColor);
    if (!text || !background) return false;

    const luminance = (channels: number[]) =>
        channels
            .map((channel) => {
                const normalized = channel / 255;
                return normalized <= 0.04045
                    ? normalized / 12.92
                    : ((normalized + 0.055) / 1.055) ** 2.4;
            })
            .reduce((sum, channel, index) => sum + channel * [0.2126, 0.7152, 0.0722][index], 0);
    const first = luminance(text);
    const second = luminance(background);
    return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05) >= 4.5;
}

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
