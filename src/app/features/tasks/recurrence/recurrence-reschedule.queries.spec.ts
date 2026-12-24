import type { SupabaseClient } from '@supabase/supabase-js';
import { describe, expect, it, vi } from 'vitest';

import {
    RecurringRescheduleKeepConfirmationRequiredError,
    RecurringRescheduleRpcError,
} from './recurrence-reschedule.model';
import { rescheduleRecurringOccurrence } from './recurrence-reschedule.queries';

const request = {
    taskId: '11111111-1111-4111-8111-111111111111',
    requestId: '22222222-2222-4222-8222-222222222222',
    expectedTaskRevision: 5,
    expectedSeriesRevision: 9,
    field: 'planned_date' as const,
    date: '2026-12-12',
    keepOutstanding: false,
    ruleId: '44444444-4444-4444-8444-444444444444',
};
const seriesId = '33333333-3333-4333-8333-333333333333';

function response(overrides: Record<string, unknown> = {}) {
    return {
        operation: 'reschedule',
        task_id: request.taskId,
        series_id: seriesId,
        rule_id: request.ruleId,
        affected_task_ids: [request.taskId],
        applied_revision: request.expectedSeriesRevision,
        current_task_revision: request.expectedTaskRevision + 1,
        current_series_revision: request.expectedSeriesRevision,
        refresh_required: true,
        ...overrides,
    };
}

function clientFor(data: unknown, error: Record<string, unknown> | null = null) {
    const rpc = vi.fn().mockResolvedValue({ data, error });
    return { client: { rpc } as unknown as SupabaseClient, rpc };
}

describe('rescheduleRecurringOccurrence', () => {
    it('sends the selected date contract and accepts an unchanged series revision', async () => {
        const { client, rpc } = clientFor(response());

        const receipt = await rescheduleRecurringOccurrence(client, request, seriesId);

        expect(rpc).toHaveBeenCalledExactlyOnceWith('reschedule_recurring_occurrence', {
            p_task_id: request.taskId,
            p_request_id: request.requestId,
            p_expected_task_revision: request.expectedTaskRevision,
            p_expected_series_revision: request.expectedSeriesRevision,
            p_field: 'planned_date',
            p_date: '2026-12-12',
            p_keep_outstanding: false,
        });
        expect(receipt).toMatchObject({
            taskId: request.taskId,
            seriesId,
            ruleId: request.ruleId,
            affectedTaskIds: [request.taskId],
            appliedRevision: 9,
            currentTaskRevision: 6,
            currentSeriesRevision: 9,
            refreshRequired: true,
        });
    });

    it('preserves null clearing and explicit Keep parameters', async () => {
        const keepRequest = {
            ...request,
            field: 'due_date' as const,
            date: null,
            keepOutstanding: true,
        };
        const { client, rpc } = clientFor(response());

        await rescheduleRecurringOccurrence(client, keepRequest, seriesId);

        expect(rpc).toHaveBeenCalledExactlyOnceWith(
            'reschedule_recurring_occurrence',
            expect.objectContaining({
                p_field: 'due_date',
                p_date: null,
                p_keep_outstanding: true,
            }),
        );
    });

    it('accepts receipt replay after a later series operation increments the current revision', async () => {
        const { client } = clientFor(
            response({ current_series_revision: request.expectedSeriesRevision + 1 }),
        );

        const receipt = await rescheduleRecurringOccurrence(client, request, seriesId);

        expect(receipt.appliedRevision).toBe(request.expectedSeriesRevision);
        expect(receipt.currentSeriesRevision).toBe(request.expectedSeriesRevision + 1);
    });

    it('classifies the server Keep-confirmation response as definitive and carries the requested date', async () => {
        const { client } = clientFor(null, {
            code: '22023',
            message: 'RECURRENCE_KEEP_CONFIRMATION_REQUIRED: confirm keeping this occurrence outstanding',
        });

        await expect(rescheduleRecurringOccurrence(client, request, seriesId)).rejects.toMatchObject({
            name: 'RecurringRescheduleKeepConfirmationRequiredError',
            field: request.field,
            date: request.date,
            outcomeUncertain: false,
        } satisfies Partial<RecurringRescheduleKeepConfirmationRequiredError>);
    });

    it.each(['PT409', '40001'])('does not retain a retry for definitive %s conflicts', async (code) => {
        const { client } = clientFor(null, { code, message: 'Occurrence or series changed; refresh before retrying' });

        await expect(rescheduleRecurringOccurrence(client, request, seriesId)).rejects.toMatchObject({
            name: 'RecurringRescheduleRpcError',
            code,
            outcomeUncertain: false,
        } satisfies Partial<RecurringRescheduleRpcError>);
    });

    it.each([
        ['current series revision below the applied revision', { current_series_revision: 8 }],
        ['changed applied revision', { applied_revision: 10 }],
        ['wrong rule', { rule_id: '55555555-5555-4555-8555-555555555555' }],
        ['multiple affected tasks', { affected_task_ids: [request.taskId, seriesId] }],
    ])('treats %s as an uncertain malformed receipt', async (_label, overrides) => {
        const { client } = clientFor(response(overrides));

        await expect(rescheduleRecurringOccurrence(client, request, seriesId)).rejects.toMatchObject({
            name: 'RecurringRescheduleRpcError',
            outcomeUncertain: true,
        } satisfies Partial<RecurringRescheduleRpcError>);
    });
});
