import { describe, expect, it, vi } from 'vitest';
import {
    readArchivedRecurrenceHistoryPage,
    readRecurrenceAwareSnapshot,
} from './recurrence-read.queries';
import { evaluateFixedOccurrenceProjections } from './recurrence-projection.util';

const owner = 'owner-a';
const horizon = { fromDate: '2026-01-01', throughDate: '2026-03-31' };

function task(id: string, overrides: Record<string, unknown> = {}) {
    return {
        id,
        user_id: owner,
        project_id: null,
        title: id,
        description: null,
        status: 'todo',
        is_done: false,
        completed_at: null,
        planned_date: null,
        due_date: null,
        due_at: null,
        project_position: null,
        planned_position: null,
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z',
        recurring_series_id: null,
        recurrence_rule_id: null,
        recurrence_index: null,
        original_scheduled_date: null,
        original_available_at: null,
        original_expires_on: null,
        original_expires_at: null,
        recurrence_policy: null,
        keep_outstanding_override: null,
        recurrence_outcome: null,
        outcome_effective_at: null,
        outcome_recorded_at: null,
        recurrence_revision: null,
        recurrence_advanced_at: null,
        recurrence_calendar_anchor_date: null,
        generated_from_task_id: null,
        ...overrides,
    };
}

const recurringTask = task('completed-task', {
    status: 'done',
    is_done: true,
    completed_at: '2026-01-01T12:00:00Z',
    recurring_series_id: 'series-fixed',
    recurrence_rule_id: 'rule-fixed',
    recurrence_index: 0,
    original_scheduled_date: '2026-01-01',
    original_available_at: '2026-01-01T00:00:00Z',
    recurrence_policy: 'keep',
    keep_outstanding_override: false,
    recurrence_outcome: 'completed',
    outcome_effective_at: '2026-01-01T12:00:00Z',
    outcome_recorded_at: '2026-01-01T12:00:01Z',
    recurrence_revision: 2,
    recurrence_advanced_at: null,
    recurrence_calendar_anchor_date: '2026-01-01',
});

const fixedSeries = {
    id: 'series-fixed',
    user_id: owner,
    state: 'active',
    mode: 'fixed',
    template_title: 'Fixed task',
    template_description: null,
    template_project_id: null,
    current_rule_id: 'rule-fixed',
    generation_revision: 4,
    last_generated_rule_id: 'rule-fixed',
    last_generated_index: 1,
    reconciled_through: null,
    advancing_task_id: null,
    next_work_at: null,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
};

const fixedRule = {
    id: 'rule-fixed',
    user_id: owner,
    series_id: 'series-fixed',
    mode: 'fixed',
    version_no: 1,
    definition_version: 1,
    frequency: 'day',
    interval: 1,
    weekdays: null,
    anchor_date: '2026-01-01',
    end_date: null,
    date_field: 'planned_date',
    timezone: 'UTC',
    unfinished_policy: 'keep',
    calendar_policy: 'clamp',
    generation_from: '2026-01-01T00:00:00Z',
    generation_until: null,
    created_at: '2026-01-01T00:00:00Z',
};

const managementSeries = {
    ...fixedSeries,
    id: 'series-paused-headless',
    state: 'paused',
    mode: 'after_completion',
    template_title: 'Paused series',
    current_rule_id: 'rule-paused',
    last_generated_rule_id: null,
    last_generated_index: null,
};

const managementRule = {
    ...fixedRule,
    id: 'rule-paused',
    series_id: 'series-paused-headless',
    mode: 'after_completion',
    frequency: 'month',
    unfinished_policy: null,
};

function response(overrides: Record<string, unknown> = {}) {
    const result = {
        contract_version: 1,
        owner_id: owner,
        complete: true,
        tasks: [task('ordinary-task'), recurringTask],
        task_count: 2,
        series: [fixedSeries],
        series_count: 1,
        rule_versions: [fixedRule],
        rule_version_count: 1,
        materialized_slots: [
            {
                task_id: 'completed-task',
                series_id: 'series-fixed',
                rule_id: 'rule-fixed',
                recurrence_index: 0,
                outcome: 'completed',
                recurrence_advanced_at: null,
                original_scheduled_date: '2026-01-01',
            },
            {
                task_id: 'archived-task',
                series_id: 'series-fixed',
                rule_id: 'rule-fixed',
                recurrence_index: 1,
                outcome: 'skipped',
                recurrence_advanced_at: null,
                original_scheduled_date: '2026-02-01',
            },
        ],
        materialized_slot_count: 2,
        projection_horizon: { from_date: horizon.fromDate, through_date: horizon.throughDate, inclusive: true },
        management_page: {
            series: [managementSeries],
            current_rule_versions: [managementRule],
            page_size: 50,
            has_more: false,
            next_cursor: null,
        },
        resource_limits: {
            max_projection_horizon_days: 90,
            management_page_size_max: 100,
            max_response_bytes: 33_554_432,
            statement_timeout_ms: 25_000,
            working_set_task_limit: null,
        },
        ...overrides,
    };
    return result;
}

function rpcClient(result: unknown, error: Error | null = null) {
    const signals: AbortSignal[] = [];
    const request = {
        abortSignal(signal: AbortSignal) {
            signals.push(signal);
            return request;
        },
        then(resolve: (value: unknown) => void, reject: (reason: unknown) => void) {
            return Promise.resolve({ data: result, error }).then(resolve, reject);
        },
    };
    const rpc = vi.fn().mockReturnValue(request);
    return { client: { rpc } as any, rpc, signals };
}

describe('coherent recurrence working-set RPC reader', () => {
    it('maps a complete v1 response including completed tasks, archive keys, and paused headless management metadata', async () => {
        const { client, rpc } = rpcClient(response());
        const result = await readRecurrenceAwareSnapshot(client, owner, { projectionHorizon: horizon });

        expect(rpc).toHaveBeenCalledExactlyOnceWith('read_recurring_task_working_set', {
            p_projection_from: horizon.fromDate,
            p_projection_through: horizon.throughDate,
            p_management_after: null,
            p_management_limit: 50,
        });
        expect(result.contractVersion).toBe(1);
        expect(result.consistency).toEqual({ status: 'consistent', reasons: [] });
        expect(result.tasks.map(({ id }) => id)).toEqual(['ordinary-task', 'completed-task']);
        expect(result.tasks[1]).toMatchObject({ is_done: true, recurrence_outcome: 'completed' });
        expect(result.materializedSlots.map(({ slotKey, outcome }) => [slotKey, outcome])).toEqual([
            ['["series-fixed","rule-fixed",0]', 'completed'],
            ['["series-fixed","rule-fixed",1]', 'skipped'],
        ]);
        expect(result.managementPage).toMatchObject({
            series: [expect.objectContaining({ id: 'series-paused-headless', state: 'paused' })],
            currentRuleVersions: [expect.objectContaining({ id: 'rule-paused' })],
            hasMore: false,
            nextCursor: null,
        });
        expect(result.resourceLimits.workingSetTaskLimit).toBeNull();
    });

    it('uses an owner-scoped management cursor while retaining the coherent snapshot contract', async () => {
        const after = 'series-fixed';
        const { client, rpc } = rpcClient(response());
        const result = await readRecurrenceAwareSnapshot(client, owner, {
            projectionHorizon: horizon,
            managementAfter: after,
        });

        expect(rpc).toHaveBeenCalledExactlyOnceWith(
            'read_recurring_task_working_set',
            expect.objectContaining({ p_management_after: after }),
        );
        expect(result.consistency.status).toBe('consistent');
        expect(result.managementPage.series.every((series) => series.id > after)).toBe(true);
    });

    it('passes adapter-produced canonical slot identities into projection deduplication', async () => {
        const value = response({
            materialized_slots: [
                {
                    task_id: 'completed-task',
                    series_id: 'series-fixed',
                    rule_id: 'rule-fixed',
                    recurrence_index: 0,
                    outcome: 'completed',
                    recurrence_advanced_at: null,
                    original_scheduled_date: '2026-01-01',
                },
                {
                    task_id: 'archived-task',
                    series_id: 'series-fixed',
                    rule_id: 'rule-fixed',
                    recurrence_index: 1,
                    outcome: 'skipped',
                    recurrence_advanced_at: null,
                    original_scheduled_date: '2026-01-02',
                },
            ],
        });
        const snapshot = await readRecurrenceAwareSnapshot(
            rpcClient(value).client,
            owner,
            { projectionHorizon: horizon },
        );

        const result = evaluateFixedOccurrenceProjections(snapshot, '2026-01-01T12:00:00Z');

        expect(result.status).toBe('complete');
        if (result.status !== 'complete') return;
        expect(result.projections.some(({ slotIndex }) => slotIndex === 0 || slotIndex === 1)).toBe(false);
        expect(result.projections[0]).toMatchObject({
            slotIndex: 2,
            originalScheduledDate: '2026-01-03',
        });
    });

    it.each([
        ['wrong owner', { owner_id: 'owner-b' }, 'owner did not match'],
        ['unknown contract', { contract_version: 2 }, 'Unsupported recurrence working-set contract'],
        ['incomplete snapshot', { complete: false }, 'Incomplete recurrence working-set'],
        ['task count mismatch', { task_count: 3 }, 'task_count does not match'],
        ['series count mismatch', { series_count: 0 }, 'series_count does not match'],
        ['rule count mismatch', { rule_version_count: 2 }, 'rule_version_count does not match'],
        ['slot count mismatch', { materialized_slot_count: 3 }, 'materialized_slot_count does not match'],
        ['wrong horizon', { projection_horizon: { from_date: '2026-01-02', through_date: horizon.throughDate, inclusive: true } }, 'horizon did not match'],
        ['unsupported resource limit', { resource_limits: { ...response().resource_limits, working_set_task_limit: 1000 } }, 'Unsupported recurrence working-set resource limits'],
    ])('rejects %s instead of accepting a partial snapshot', async (_name, change, message) => {
        const { client } = rpcClient(response(change));
        await expect(readRecurrenceAwareSnapshot(client, owner, { projectionHorizon: horizon })).rejects.toThrow(message);
    });

    it('rejects task ownership leaks, malformed recurrence metadata, and relationship mismatches', async () => {
        const foreign = response({ tasks: [task('ordinary-task', { user_id: 'owner-b' }), recurringTask] });
        await expect(readRecurrenceAwareSnapshot(rpcClient(foreign).client, owner, { projectionHorizon: horizon }))
            .rejects.toThrow('another owner');

        const malformed = response({
            tasks: [task('ordinary-task'), { ...recurringTask, recurrence_index: 1.2 }],
        });
        await expect(readRecurrenceAwareSnapshot(rpcClient(malformed).client, owner, { projectionHorizon: horizon }))
            .rejects.toThrow('Invalid recurrence_index');

        const malformedDate = response({
            tasks: [task('ordinary-task'), { ...recurringTask, original_scheduled_date: '2026-02-30' }],
        });
        await expect(readRecurrenceAwareSnapshot(rpcClient(malformedDate).client, owner, { projectionHorizon: horizon }))
            .rejects.toThrow('invalid original recurrence date or instant');

        const mismatch = response({
            rule_versions: [{ ...fixedRule, series_id: 'different-series' }],
        });
        await expect(readRecurrenceAwareSnapshot(rpcClient(mismatch).client, owner, { projectionHorizon: horizon }))
            .rejects.toThrow('current rule');

        const duplicateSlot = response({
            materialized_slots: [...response().materialized_slots, response().materialized_slots[0]],
            materialized_slot_count: 3,
        });
        await expect(readRecurrenceAwareSnapshot(rpcClient(duplicateSlot).client, owner, { projectionHorizon: horizon }))
            .rejects.toThrow('duplicate materialized slot identity');
    });

    it('rejects incomplete management pagination and an overlong horizon before the RPC', async () => {
        const brokenPage = response({
            management_page: { ...response().management_page, has_more: true, next_cursor: 'wrong-cursor' },
        });
        await expect(readRecurrenceAwareSnapshot(rpcClient(brokenPage).client, owner, { projectionHorizon: horizon }))
            .rejects.toThrow('management cursor');

        const { client, rpc } = rpcClient(response());
        await expect(readRecurrenceAwareSnapshot(client, owner, {
            projectionHorizon: { fromDate: '2026-01-01', throughDate: '2026-04-01' },
        })).rejects.toThrow('90 days');
        expect(rpc).not.toHaveBeenCalled();
    });

    it('passes refresh cancellation to the RPC and propagates server errors without another read', async () => {
        const controller = new AbortController();
        const { client, rpc, signals } = rpcClient(null, new Error('Response exceeds 32 MiB'));
        await expect(readRecurrenceAwareSnapshot(client, owner, {
            projectionHorizon: horizon,
            signal: controller.signal,
        })).rejects.toThrow('Response exceeds 32 MiB');
        expect(rpc).toHaveBeenCalledTimes(1);
        expect(signals).toEqual([controller.signal]);
    });
});

function archiveClient(rows: Record<string, unknown>[], responseCap: number) {
    const calls: { cursor: string | null; signal?: AbortSignal }[] = [];
    const client = {
        from() {
            let cursor: string | null = null;
            let signal: AbortSignal | undefined;
            const query: any = {
                select: () => query,
                eq: () => query,
                order: () => query,
                limit: () => query,
                gt: (_field: string, value: string) => { cursor = value; return query; },
                in: () => query,
                abortSignal: (value: AbortSignal) => { signal = value; return query; },
                then: (resolve: (result: unknown) => void) => {
                    calls.push({ cursor, signal });
                    const eligible = rows
                        .filter((row) => cursor === null || String(row['id']) > cursor)
                        .sort((left, right) => String(left['id']).localeCompare(String(right['id'])));
                    resolve({ data: eligible.slice(0, responseCap), error: null });
                },
            };
            return query;
        },
    };
    return { client: client as any, calls };
}

describe('archived recurrence history pagination', () => {
    it('retains empty-page termination and uses a cursor after a short server-capped page', async () => {
        const archived = (id: string, outcome: 'missed' | 'skipped') => task(id, {
            status: 'cancelled',
            recurring_series_id: 'series-fixed',
            recurrence_rule_id: 'rule-fixed',
            recurrence_index: Number(id.charCodeAt(0)),
            original_scheduled_date: '2026-01-01',
            original_available_at: '2026-01-01T00:00:00Z',
            recurrence_policy: 'keep',
            keep_outstanding_override: false,
            recurrence_outcome: outcome,
            outcome_effective_at: '2026-01-01T12:00:00Z',
            outcome_recorded_at: '2026-01-01T12:00:01Z',
            recurrence_revision: 1,
            recurrence_calendar_anchor_date: '2026-01-01',
        });
        const { client, calls } = archiveClient([
            archived('a', 'missed'), archived('b', 'skipped'), archived('c', 'missed'),
        ], 2);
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
        expect(calls.map(({ cursor }) => cursor)).toEqual([null, 'b', 'c']);
    });
});
