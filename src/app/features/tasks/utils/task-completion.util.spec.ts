import { describe, expect, it } from 'vitest';
import type { Task } from '@/features/tasks/models/tasks.model';
import { getLocalDateString } from '@/shared/utils/date.util';
import { groupCompletedTasks } from './task-completion.util';

const completed = (id: string, completed_at: string | null): Task => ({
    id, user_id: 'owner', project_id: null, title: id, description: null,
    is_done: true, completed_at, status: 'done', planned_date: null, due_date: null,
    due_at: null, project_position: null, planned_position: null, created_at: '', updated_at: '',
});

describe('completed task groups', () => {
    it('orders timestamps newest first and unknown dates last by identity without mutating input', () => {
        const early = new Date(2026, 10, 5, 9).toISOString();
        const late = new Date(2026, 10, 5, 17).toISOString();
        const yesterday = new Date(2026, 10, 4, 23, 59).toISOString();
        const input = [completed('z', null), completed('early', early), completed('bad', 'invalid'),
            completed('late', late), completed('yesterday', yesterday), completed('a', null)];
        const original = [...input];
        const result = groupCompletedTasks(input, '2026-11-05');
        expect(result.today.map(task => task.id)).toEqual(['late', 'early']);
        expect(result.earlier.map(task => task.id)).toEqual(['yesterday', 'a', 'bad', 'z']);
        expect(input).toEqual(original);
    });

    it('uses the local date around midnight and moves yesterday at rollover', () => {
        const beforeMidnight = new Date(2026, 10, 5, 23, 59, 59);
        const afterMidnight = new Date(2026, 10, 6, 0, 0, 1);
        const input = [completed('before', beforeMidnight.toISOString()), completed('after', afterMidnight.toISOString())];
        expect(groupCompletedTasks(input, getLocalDateString(beforeMidnight)).today.map(t => t.id)).toEqual(['before']);
        expect(groupCompletedTasks(input, getLocalDateString(afterMidnight)).today.map(t => t.id)).toEqual(['after']);
        expect(groupCompletedTasks(input, '2026-11-07').earlier.map(t => t.id)).toEqual(['after', 'before']);
    });

    it('compares timestamp instants, including explicit timezone offsets and ties', () => {
        const input = [completed('b', '2026-11-06T01:00:00+14:00'), completed('a', '2026-11-04T23:00:00-12:00')];
        const localDate = getLocalDateString(new Date('2026-11-05T11:00:00Z'));
        expect(groupCompletedTasks(input, localDate).today.map(t => t.id)).toEqual(['a', 'b']);
        expect(groupCompletedTasks([], localDate)).toEqual({ today: [], earlier: [] });
    });
});
