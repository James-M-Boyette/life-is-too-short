import type { TaskPriority } from '@/features/tasks/models/task-priority.model';
import type { Task } from '@/features/tasks/models/tasks.model';
import {
    hasWcagAaContrast,
    sortTasksByPriority,
    TASK_PRIORITY_ICON_OPTIONS,
    taskPriorityIcon,
} from './task-priority.util';

function task(id: string, priorityId: string | null): Task {
    return {
        id,
        user_id: 'owner',
        project_id: null,
        title: id,
        is_done: false,
        completed_at: null,
        description: null,
        priority_id: priorityId,
        planned_date: '2026-01-01',
        due_date: null,
        due_at: null,
        project_position: null,
        planned_position: 1000,
        status: 'todo',
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z',
    };
}

const priorities: TaskPriority[] = [
    {
        id: 'high',
        user_id: 'owner',
        name: 'High',
        sort_order: 10,
        text_color: '#ffffff',
        background_color: '#ad3029',
        icon_identifier: 'flag',
        is_default: false,
        archived_at: null,
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z',
    },
    {
        id: 'normal',
        user_id: 'owner',
        name: 'Normal',
        sort_order: 20,
        text_color: '#ffffff',
        background_color: '#176c84',
        icon_identifier: null,
        is_default: true,
        archived_at: null,
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z',
    },
    {
        id: 'low',
        user_id: 'owner',
        name: 'Low',
        sort_order: 30,
        text_color: '#52666b',
        background_color: '#eaf2f1',
        icon_identifier: null,
        is_default: false,
        archived_at: null,
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z',
    },
];

describe('sortTasksByPriority', () => {
    it('places unassigned tasks neutrally with Normal and preserves manual order for ties', () => {
        const tasks = [
            task('low', 'low'),
            task('normal-first', 'normal'),
            task('unassigned', null),
            task('high', 'high'),
            task('normal-second', 'normal'),
        ];

        expect(sortTasksByPriority(tasks, priorities).map(({ id }) => id)).toEqual([
            'high',
            'normal-first',
            'unassigned',
            'normal-second',
            'low',
        ]);
    });

    it('returns a new order without changing the supplied tasks or manual sequence', () => {
        const tasks = [task('one', null), task('two', 'high')];

        expect(sortTasksByPriority(tasks, [])).toEqual(tasks);
        expect(sortTasksByPriority(tasks, [])).not.toBe(tasks);
        expect(tasks.map(({ id }) => id)).toEqual(['one', 'two']);
    });
});

describe('priority appearance validation', () => {
    it('accepts AA contrast, rejects insufficient contrast and supports the curated icon set', () => {
        expect(hasWcagAaContrast('#ffffff', '#176c84')).toBe(true);
        expect(hasWcagAaContrast('#777777', '#ffffff')).toBe(false);
        expect(hasWcagAaContrast('white', '#ffffff')).toBe(false);
        expect(TASK_PRIORITY_ICON_OPTIONS[0]).toMatchObject({ id: null, label: 'No icon' });
        expect(taskPriorityIcon('flag')).toBeTruthy();
        expect(taskPriorityIcon('unapproved-icon')).toBeNull();
    });
});
