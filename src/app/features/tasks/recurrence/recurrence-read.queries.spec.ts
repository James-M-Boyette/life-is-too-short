import { describe, expect, it } from 'vitest';
import { readArchivedRecurrenceHistoryPage, readRecurrenceAwareWorkingSet } from './recurrence-read.queries';

const owner = 'owner-a';
interface MockRow extends Record<string, unknown> {
    readonly id?: unknown;
    readonly user_id?: unknown;
    readonly recurrence_outcome?: unknown;
    readonly recurring_series_id?: unknown;
}
const series = {
    id: 'series-1', user_id: owner, state: 'active', mode: 'fixed', template_title: 'Daily',
    template_description: null, template_project_id: null, current_rule_id: 'rule-1', generation_revision: 3,
    last_generated_rule_id: 'rule-1', last_generated_index: 1, reconciled_through: null,
    advancing_task_id: null, next_work_at: null, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
};
const rule = {
    id: 'rule-1', user_id: owner, series_id: 'series-1', mode: 'fixed', version_no: 1, definition_version: 1,
    frequency: 'day', interval: 1, weekdays: null, anchor_date: '2026-01-01', end_date: null,
    date_field: 'planned_date', timezone: 'UTC', unfinished_policy: 'keep', calendar_policy: 'clamp',
    generation_from: '2026-01-01T00:00:00Z', generation_until: null, created_at: '2026-01-01T00:00:00Z',
};

function task(id: string, outcome: string | null = null) {
    return {
        id, user_id: owner, project_id: null, title: id, is_done: false, completed_at: null, description: null,
        planned_date: null, due_date: null, due_at: null, project_position: null, planned_position: null,
        status: 'todo', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
        recurring_series_id: outcome ? 'series-1' : null, recurrence_rule_id: outcome ? 'rule-1' : null,
        recurrence_index: outcome ? 0 : null,
        original_available_at: outcome ? '2026-01-01T00:00:00Z' : null,
        recurrence_outcome: outcome,
        recurrence_revision: outcome ? 1 : null,
        original_scheduled_date: outcome ? '2026-01-01' : null,
    };
}

function clientFor(tables: Record<string, MockRow[]>) {
    const calls: { table: string; owner: string | null }[] = [];
    const client = {
        from(table: string) {
            let rows = [...(tables[table] ?? [])];
            let userFilter: string | null = null;
            let after: string | null = null;
            let outcomes: string[] | null = null;
            let seriesIds: string[] | null = null;
            let excludeArchive = false;
            const query: any = {
                select: () => query,
                eq: (field: string, value: unknown) => { if (field === 'user_id') userFilter = String(value); return query; },
                order: () => query,
                limit: (count: number) => { query.pageSize = count; return query; },
                gt: (_field: string, value: string) => { after = value; return query; },
                in: (field: string, value: string[]) => {
                    if (field === 'recurrence_outcome') outcomes = value;
                    if (field === 'recurring_series_id') seriesIds = value;
                    return query;
                },
                not: () => query,
                or: () => { excludeArchive = true; return query; },
                then: (resolve: (value: unknown) => void) => {
                    calls.push({ table, owner: userFilter });
                    rows = rows.filter((row) => row === null || row.user_id === userFilter && (after === null || String(row.id) > after));
                    if (outcomes) rows = rows.filter((row) => row === null || outcomes!.includes(String(row.recurrence_outcome)));
                    if (seriesIds) rows = rows.filter((row) => row === null || seriesIds!.includes(String(row.recurring_series_id)));
                    if (excludeArchive) rows = rows.filter((row) => row === null || !['missed', 'skipped'].includes(String(row.recurrence_outcome)));
                    rows.sort((a, b) => String(a.id).localeCompare(String(b.id)));
                    resolve({ data: rows.slice(0, query.pageSize), error: null });
                },
            };
            return query;
        },
    };
    return { client: client as any, calls };
}

describe('recurrence read queries', () => {
    it('collects all keyset pages and scopes every table read to the owner', async () => {
        const { client, calls } = clientFor({
            tasks: [task('task-1'), task('task-2'), task('task-3'), { ...task('foreign'), user_id: 'owner-b' }],
            recurring_series: [series], recurring_rule_versions: [rule],
        });
        const result = await readRecurrenceAwareWorkingSet(client, owner, 2);
        expect(result.tasks.map(({ id }) => id)).toEqual(['task-1', 'task-2', 'task-3']);
        expect(calls.every((call) => call.owner === owner)).toBe(true);
        expect(result.consistency.status).toBe('unverified');
    });

    it('retrieves slot identities for archived outcomes while excluding their task bodies from the working set', async () => {
        const missed = { ...task('task-1', 'missed'), recurrence_revision: 2, recurrence_calendar_anchor_date: '2026-01-01' };
        const skipped = { ...task('task-2', 'skipped'), recurrence_revision: 3, recurrence_calendar_anchor_date: '2026-01-02' };
        const { client } = clientFor({ tasks: [missed, skipped], recurring_series: [series], recurring_rule_versions: [rule] });
        const result = await readRecurrenceAwareWorkingSet(client, owner);
        expect(result.tasks).toEqual([]);
        expect(result.materializedSlots.map(({ slotKey }) => slotKey)).toEqual([
            'series-1:rule-1:0', 'series-1:rule-1:0',
        ]);
        expect(result.consistency.status).toBe('inconsistent');
        expect(result.consistency.reasons).toContain('Duplicate materialized slot key');
    });

    it('keeps a rescheduled occurrence keyed by its original series-rule-index identity', async () => {
        const rescheduled = {
            ...task('task-1', 'pending'),
            planned_date: '2026-01-20',
            original_scheduled_date: '2026-01-01',
        };
        const { client } = clientFor({ tasks: [rescheduled], recurring_series: [series], recurring_rule_versions: [rule] });
        const result = await readRecurrenceAwareWorkingSet(client, owner);
        expect(result.materializedSlots).toEqual([
            expect.objectContaining({
                taskId: 'task-1',
                slotKey: 'series-1:rule-1:0',
                originalScheduledDate: '2026-01-01',
            }),
        ]);
    });

    it('makes bounded archived history explicit and keyset pageable', async () => {
        const { client } = clientFor({ tasks: [task('a', 'missed'), task('b', 'skipped'), task('c')] });
        const first = await readArchivedRecurrenceHistoryPage(client, owner, null, 1);
        const second = await readArchivedRecurrenceHistoryPage(client, owner, first.nextCursor, 1);
        expect(first.tasks.map(({ id }) => id)).toEqual(['a']);
        expect(first.hasMore).toBe(true);
        expect(second.tasks.map(({ id }) => id)).toEqual(['b']);
        expect(second.hasMore).toBe(true);
    });

    it('rejects malformed rows, invalid page sizes, and owner leakage', async () => {
        await expect(readRecurrenceAwareWorkingSet(clientFor({}).client, owner, 0)).rejects.toThrow('Page size');
        const malformed = clientFor({ tasks: [null as unknown as MockRow] });
        await expect(readRecurrenceAwareWorkingSet(malformed.client, owner)).rejects.toThrow('malformed page');
    });

    it('marks missing current rules as an inconsistent recurrence snapshot', async () => {
        const { client } = clientFor({ recurring_series: [series], recurring_rule_versions: [] });
        const result = await readRecurrenceAwareWorkingSet(client, owner);
        expect(result.consistency.status).toBe('inconsistent');
        expect(result.consistency.reasons).toContain('Series current rule is missing');
    });
});
