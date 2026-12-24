import type { SupabaseClient } from '@supabase/supabase-js';
import { describe, expect, it, vi } from 'vitest';

import {
    RecurringTaskConversionRpcError,
    type RecurringTaskConversionRequest,
} from './recurrence-conversion.model';
import {
    canonicalizeRecurringTaskConversionRule,
    canonicalizeRecurringTaskRuleDefinition,
    convertTaskToRecurring,
} from './recurrence-conversion.queries';

const taskId = '11111111-1111-4111-8111-111111111111';
const seriesId = '22222222-2222-4222-8222-222222222222';
const ruleId = '33333333-3333-4333-8333-333333333333';
const request: RecurringTaskConversionRequest = {
    taskId,
    requestId: '44444444-4444-4444-8444-444444444444',
    expectedUpdatedAt: '2026-12-07T12:34:56.123456+00:00',
    rule: canonicalizeRecurringTaskConversionRule({
        mode: 'fixed',
        frequency: 'week',
        interval: 2,
        weekdays: [5, 1],
        anchorDate: '2026-12-07',
        endDate: null,
        dateField: 'planned_date',
        timeZone: 'America/New_York',
        unfinishedPolicy: 'replace',
    }),
};

function response(overrides: Record<string, unknown> = {}) {
    return {
        task_id: taskId,
        series_id: seriesId,
        rule_id: ruleId,
        applied_revision: 1,
        current_series_revision: 1,
        current_task_revision: 1,
        current_task_updated_at: '2026-12-07T12:34:57.987654+00:00',
        refresh_required: true,
        ...overrides,
    };
}

function clientFor(data: unknown, error: Record<string, unknown> | null = null) {
    const rpc = vi.fn().mockResolvedValue({ data, error });
    return { client: { rpc } as unknown as SupabaseClient, rpc };
}

describe('convertTaskToRecurring', () => {
    it('sends fixed rule parameters and preserves the exact updated-at precision', async () => {
        const { client, rpc } = clientFor(response());

        const receipt = await convertTaskToRecurring(client, request);

        expect(rpc).toHaveBeenCalledExactlyOnceWith('convert_task_to_recurring', {
            p_task_id: taskId,
            p_request_id: request.requestId,
            p_expected_updated_at: '2026-12-07T12:34:56.123456+00:00',
            p_rule: {
                mode: 'fixed',
                frequency: 'week',
                interval: 2,
                weekdays: [1, 5],
                anchor_date: '2026-12-07',
                end_date: null,
                date_field: 'planned_date',
                timezone: 'America/New_York',
                unfinished_policy: 'replace',
            },
        });
        expect(receipt).toMatchObject({
            taskId,
            seriesId,
            ruleId,
            appliedRevision: 1,
            currentSeriesRevision: 1,
            currentTaskRevision: 1,
            currentTaskUpdatedAt: '2026-12-07T12:34:57.987654+00:00',
            refreshRequired: true,
        });
    });

    it('sends completion-based recurrence without fixed-only policy or weekdays', async () => {
        const completionRule = canonicalizeRecurringTaskConversionRule({
            mode: 'after_completion',
            frequency: 'month',
            interval: 1,
            anchorDate: '2026-12-07',
            dateField: 'due_date',
            timeZone: 'UTC',
        });
        const completionRequest = { ...request, rule: completionRule };
        const { client, rpc } = clientFor(response());

        await convertTaskToRecurring(client, completionRequest);

        expect(rpc.mock.calls[0][1]).toMatchObject({
            p_rule: {
                mode: 'after_completion',
                frequency: 'month',
                interval: 1,
                weekdays: null,
                anchor_date: '2026-12-07',
                end_date: null,
                date_field: 'due_date',
                timezone: 'UTC',
                unfinished_policy: null,
            },
        });
    });

    it('canonicalizes and freezes weekday parameters before they can be retried', () => {
        const weekdays = [5, 1] as (1 | 5)[];
        const normalized = canonicalizeRecurringTaskConversionRule({
            mode: 'fixed',
            frequency: 'week',
            interval: 2,
            anchorDate: '2026-12-07',
            dateField: 'planned_date',
            timeZone: 'America/New_York',
            unfinishedPolicy: 'replace',
            weekdays,
        });

        weekdays.reverse();

        expect(normalized.weekdays).toEqual([1, 5]);
        expect(Object.isFrozen(normalized)).toBe(true);
        expect(Object.isFrozen(normalized.weekdays)).toBe(true);
    });

    it('keeps conversion initial-weekday eligibility stricter than prospective rule structure', () => {
        const prospectiveRule = {
            mode: 'fixed' as const,
            frequency: 'week' as const,
            interval: 2,
            weekdays: [4] as const,
            anchorDate: '2026-12-07',
            endDate: null,
            dateField: 'planned_date' as const,
            timeZone: 'America/New_York',
            unfinishedPolicy: 'replace' as const,
        };

        expect(canonicalizeRecurringTaskRuleDefinition(prospectiveRule)).toMatchObject({
            anchorDate: '2026-12-07',
            weekdays: [4],
            interval: 2,
        });
        expect(() => canonicalizeRecurringTaskConversionRule(prospectiveRule)).toThrow(
            'The recurrence anchor must match a selected weekday',
        );
    });

    it.each([
        ['zero interval', { interval: 0 }],
        ['invalid anchor', { anchorDate: '2026-02-30' }],
        ['end before anchor', { endDate: '2026-12-06' }],
        ['duplicate weekdays', { weekdays: [1, 1] }],
        ['anchor not selected', { weekdays: [2, 5] }],
        ['invalid timezone', { timeZone: 'Not/A_Timezone' }],
        ['unknown recurrence field', { calendarPolicy: 'shift' }],
    ])('rejects %s before calling the RPC', (_label, changes) => {
        const rule = { ...request.rule, ...changes } as Parameters<
            typeof canonicalizeRecurringTaskConversionRule
        >[0];

        expect(() => canonicalizeRecurringTaskConversionRule(rule)).toThrow();
    });

    it.each([
        ['wrong task', { task_id: seriesId }],
        ['wrong initial applied revision', { applied_revision: 2 }],
        ['series revision below applied', { current_series_revision: 0 }],
        ['missing updated-at receipt token', { current_task_updated_at: null }],
        ['missing refresh requirement', { refresh_required: false }],
    ])('treats %s as an uncertain malformed receipt', async (_label, overrides) => {
        const { client } = clientFor(response(overrides));

        await expect(convertTaskToRecurring(client, request)).rejects.toMatchObject({
            name: 'RecurringTaskConversionRpcError',
            outcomeUncertain: true,
        } satisfies Partial<RecurringTaskConversionRpcError>);
    });

    it('classifies a definitive database eligibility rejection separately from uncertain failure', async () => {
        const { client } = clientFor(null, {
            code: '23514',
            message: 'Only active incomplete tasks can be converted',
        });

        await expect(convertTaskToRecurring(client, request)).rejects.toMatchObject({
            name: 'RecurringTaskConversionRpcError',
            outcomeUncertain: false,
        } satisfies Partial<RecurringTaskConversionRpcError>);
    });

    it.each(['PT409', '40001'])('classifies %s stale/conflict failures as definitive', async (code) => {
        const { client } = clientFor(null, { code, message: 'Task changed; refresh before converting' });

        await expect(convertTaskToRecurring(client, request)).rejects.toMatchObject({
            name: 'RecurringTaskConversionRpcError',
            code,
            outcomeUncertain: false,
        } satisfies Partial<RecurringTaskConversionRpcError>);
    });

    it('reports an intentional conversion stop without marking the request uncertain', async () => {
        const { client } = clientFor(null, {
            code: '55000',
            message: 'New recurring-task conversions are temporarily disabled',
        });

        await expect(convertTaskToRecurring(client, request)).rejects.toMatchObject({
            name: 'RecurringTaskConversionRpcError',
            message:
                'New recurring-task conversions are temporarily paused. Existing recurring tasks remain available.',
            code: '55000',
            outcomeUncertain: false,
        } satisfies Partial<RecurringTaskConversionRpcError>);
    });
});
