import { describe, expect, it } from 'vitest';
import { readArchivedRecurrenceHistoryPage, readRecurrenceAwareWorkingSet } from './recurrence-read.queries';

const owner = 'owner-a';
interface MockRow extends Record<string, unknown> {
    readonly id?: unknown;
    readonly user_id?: unknown;
    readonly recurrence_outcome?: unknown;
    readonly recurring_series_id?: unknown;
    readonly recurrence_advanced_at?: unknown;
    readonly generation_from?: unknown;
    readonly generation_until?: unknown;
    readonly state?: unknown;
    readonly mode?: unknown;
    readonly current_rule_id?: unknown;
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
    const terminal = outcome !== null && outcome !== 'pending';
    return {
        id, user_id: owner, project_id: null, title: id, is_done: outcome === 'completed',
        completed_at: outcome === 'completed' ? '2026-01-01T12:00:00Z' : null, description: null,
        planned_date: null, due_date: null, due_at: null, project_position: null, planned_position: null,
        status: outcome === 'completed' ? 'done' : terminal ? 'cancelled' : 'todo',
        created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
        recurring_series_id: outcome ? 'series-1' : null, recurrence_rule_id: outcome ? 'rule-1' : null,
        recurrence_index: outcome ? 0 : null,
        original_available_at: outcome ? '2026-01-01T00:00:00Z' : null,
        original_expires_on: null, original_expires_at: null,
        recurrence_policy: outcome ? 'keep' : null, keep_outstanding_override: outcome ? false : null,
        recurrence_outcome: outcome,
        outcome_effective_at: terminal ? '2026-01-01T12:00:00Z' : null,
        outcome_recorded_at: terminal ? '2026-01-01T12:00:01Z' : null,
        recurrence_revision: outcome ? 1 : null,
        recurrence_advanced_at: null,
        recurrence_calendar_anchor_date: outcome ? '2026-01-01' : null,
        generated_from_task_id: null,
        original_scheduled_date: outcome ? '2026-01-01' : null,
    };
}

function clientFor(tables: Record<string, MockRow[]>, responseCap = Number.POSITIVE_INFINITY) {
    const calls: { table: string; owner: string | null }[] = [];
    const abortSignals: AbortSignal[] = [];
    const client = {
        from(table: string) {
            let rows = [...(tables[table] ?? [])];
            let userFilter: string | null = null;
            let after: string | null = null;
            const equalities = new Map<string, unknown>();
            const memberships = new Map<string, string[]>();
            const lowerBounds = new Map<string, string>();
            const upperBounds = new Map<string, string>();
            const ors: string[] = [];
            const query: any = {
                select: () => query,
                eq: (field: string, value: unknown) => {
                    equalities.set(field, value);
                    if (field === 'user_id') userFilter = String(value);
                    return query;
                },
                order: () => query,
                limit: (count: number) => { query.pageSize = Math.min(count, responseCap); return query; },
                gt: (_field: string, value: string) => { after = value; return query; },
                in: (field: string, value: string[]) => {
                    memberships.set(field, value);
                    return query;
                },
                gte: (field: string, value: string) => { lowerBounds.set(field, value); return query; },
                lte: (field: string, value: string) => { upperBounds.set(field, value); return query; },
                not: () => query,
                or: (value: string) => { ors.push(value); return query; },
                abortSignal: (signal: AbortSignal) => { abortSignals.push(signal); return query; },
                then: (resolve: (value: unknown) => void) => {
                    calls.push({ table, owner: userFilter });
                    rows = rows.filter((row) => {
                        if (row === null) return true;
                        if (userFilter !== null && row.user_id !== userFilter) return false;
                        if (after !== null && String(row.id) <= after) return false;
                        for (const [field, value] of equalities) if (row[field] !== value) return false;
                        for (const [field, values] of memberships) if (!values.includes(String(row[field]))) return false;
                        for (const [field, value] of lowerBounds) if (String(row[field]) < value) return false;
                        for (const [field, value] of upperBounds) if (String(row[field]) > value) return false;
                        for (const condition of ors) {
                            if (condition.startsWith('recurrence_outcome.is.null')) {
                                if (row.recurrence_outcome !== null && ['missed', 'skipped'].includes(String(row.recurrence_outcome))) return false;
                            }
                            if (condition.startsWith('generation_until.is.null')) {
                                const boundary = condition.split('generation_until.gte.')[1];
                                if (row.generation_until !== null && String(row.generation_until) < boundary) return false;
                            }
                        }
                        return true;
                    });
                    rows.sort((a, b) => String(a.id).localeCompare(String(b.id)));
                    resolve({ data: rows.slice(0, query.pageSize), error: null });
                },
            };
            return query;
        },
    };
    return { client: client as any, calls, abortSignals };
}

describe('recurrence read queries', () => {
    it('collects all keyset pages and scopes every table read to the owner', async () => {
        const { client, calls, abortSignals } = clientFor({
            tasks: [task('task-1'), task('task-2'), task('task-3'), { ...task('foreign'), user_id: 'owner-b' }],
            recurring_series: [series], recurring_rule_versions: [rule],
        }, 1);
        const controller = new AbortController();
        const result = await readRecurrenceAwareWorkingSet(client, owner, {
            pageSize: 2,
            signal: controller.signal,
        });
        expect(result.tasks.map(({ id }) => id)).toEqual(['task-1', 'task-2', 'task-3']);
        expect(calls.every((call) => call.owner === owner)).toBe(true);
        expect(abortSignals.length).toBeGreaterThan(1);
        expect(abortSignals.every((signal) => signal === controller.signal)).toBe(true);
        expect(result.consistency.status).toBe('unverified');
    });

    it('retrieves slot identities for archived outcomes while excluding their task bodies from the working set', async () => {
        const missed = { ...task('task-1', 'missed'), recurrence_revision: 2, recurrence_calendar_anchor_date: '2026-01-01' };
        const skipped = { ...task('task-2', 'skipped'), recurrence_revision: 3, recurrence_calendar_anchor_date: '2026-01-02' };
        const older = { ...task('task-0', 'missed'), original_scheduled_date: '2025-12-31' };
        const { client } = clientFor({ tasks: [missed, skipped, older], recurring_series: [series], recurring_rule_versions: [rule] });
        const result = await readRecurrenceAwareWorkingSet(client, owner, {
            projectionHorizon: { fromDate: '2026-01-01', throughDate: '2026-01-10' },
        });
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
        const { client } = clientFor({ tasks: [task('a', 'missed'), task('b', 'skipped'), task('c', 'missed')] }, 2);
        const first = await readArchivedRecurrenceHistoryPage(client, owner, null, 5);
        const second = await readArchivedRecurrenceHistoryPage(client, owner, first.nextCursor, 5);
        const third = await readArchivedRecurrenceHistoryPage(client, owner, second.nextCursor, 5);
        expect(first.tasks.map(({ id }) => id)).toEqual(['a', 'b']);
        expect(first.hasMore).toBe(true);
        expect(second.tasks.map(({ id }) => id)).toEqual(['c']);
        expect(second.hasMore).toBe(true);
        expect(third.tasks).toEqual([]);
        expect(third.nextCursor).toBeNull();
        expect(third.hasMore).toBe(false);
        expect(third.hasMore).toBe(false);
    });

    it('rejects malformed rows, invalid page sizes, and owner leakage', async () => {
        await expect(readRecurrenceAwareWorkingSet(clientFor({}).client, owner, { pageSize: 0 })).rejects.toThrow('Page size');
        const malformed = clientFor({ tasks: [null as unknown as MockRow] });
        await expect(readRecurrenceAwareWorkingSet(malformed.client, owner)).rejects.toThrow('malformed page');
        const incompleteRow = Object.fromEntries(
            Object.entries(task('incomplete')).filter(([field]) => field !== 'recurrence_advanced_at'),
        );
        const incomplete = clientFor({ tasks: [incompleteRow] });
        await expect(readRecurrenceAwareWorkingSet(incomplete.client, owner)).rejects.toThrow(
            'incomplete recurrence columns',
        );
        const partial = clientFor({ tasks: [{ ...task('partial'), recurrence_rule_id: 'rule-orphan' }] });
        await expect(readRecurrenceAwareWorkingSet(partial.client, owner)).rejects.toThrow('partial recurrence metadata');
    });

    it('marks missing current rules as an inconsistent recurrence snapshot', async () => {
        const { client } = clientFor({
            tasks: [task('task-1', 'pending')],
            recurring_series: [series],
            recurring_rule_versions: [],
        });
        const result = await readRecurrenceAwareWorkingSet(client, owner);
        expect(result.consistency.status).toBe('inconsistent');
        expect(result.consistency.reasons).toContain('Series series-1 current rule is missing');
    });

    it('reports a working task whose referenced series is missing', async () => {
        const orphanedTask = { ...task('task-1', 'pending'), recurring_series_id: 'series-missing' };
        const { client } = clientFor({
            tasks: [orphanedTask],
            recurring_series: [series],
            recurring_rule_versions: [rule],
        });
        const result = await readRecurrenceAwareWorkingSet(client, owner);
        expect(result.consistency.status).toBe('inconsistent');
        expect(result.consistency.reasons).toContain('Task task-1 references a missing series');
    });

    it('reports mismatched task, series, and slot rule relationships', async () => {
        const mismatchedRule = { ...rule, series_id: 'series-other' };
        const { client } = clientFor({
            tasks: [task('task-1', 'pending')],
            recurring_series: [series],
            recurring_rule_versions: [mismatchedRule],
        });
        const result = await readRecurrenceAwareWorkingSet(client, owner);
        expect(result.consistency.status).toBe('inconsistent');
        expect(result.consistency.reasons).toContain('Task task-1 has mismatched series/rule metadata');
        expect(result.consistency.reasons).toContain('Series series-1 current rule does not match');
        expect(result.consistency.reasons).toContain(
            'Materialized slot references missing or mismatched recurrence metadata',
        );
    });

    it('loads only current and generation-window-overlapping rules for an explicit horizon', async () => {
        const overlappingRule = {
            ...rule,
            id: 'rule-2',
            version_no: 2,
            generation_from: '2025-12-20T00:00:00Z',
            generation_until: '2026-01-05T00:00:00Z',
        };
        const expiredRule = {
            ...rule,
            id: 'rule-old',
            version_no: 1,
            generation_until: '2025-12-15T00:00:00Z',
        };
        const { client } = clientFor({
            tasks: [task('task-1', 'pending')],
            recurring_series: [series],
            recurring_rule_versions: [rule, overlappingRule, expiredRule],
        });
        const result = await readRecurrenceAwareWorkingSet(client, owner, {
            projectionHorizon: { fromDate: '2026-01-01', throughDate: '2026-01-10' },
        });
        expect(result.rules.map(({ id }) => id).sort()).toEqual(['rule-1', 'rule-2']);
        expect(result.projectionHorizon).toEqual({ fromDate: '2026-01-01', throughDate: '2026-01-10' });
    });

    it('preserves recurrence_advanced_at for restored completion-based occurrences', async () => {
        const completionSeries = { ...series, mode: 'after_completion', current_rule_id: 'rule-completion' };
        const completionRule = {
            ...rule,
            id: 'rule-completion',
            mode: 'after_completion',
            unfinished_policy: null,
        };
        const restored = {
            ...task('restored', 'pending'),
            recurrence_rule_id: 'rule-completion',
            recurrence_policy: null,
            recurrence_advanced_at: '2026-01-02T12:00:00Z',
        };
        const { client } = clientFor({
            tasks: [restored],
            recurring_series: [completionSeries],
            recurring_rule_versions: [completionRule],
        });
        const result = await readRecurrenceAwareWorkingSet(client, owner);
        expect((result.tasks[0] as typeof restored).recurrence_advanced_at).toBe('2026-01-02T12:00:00Z');
        expect(result.consistency.status).toBe('unverified');
    });
});
