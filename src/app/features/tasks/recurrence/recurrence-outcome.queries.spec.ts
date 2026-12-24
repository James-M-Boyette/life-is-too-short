import type { SupabaseClient } from '@supabase/supabase-js';
import { describe, expect, it, vi } from 'vitest';

import { RecurringOutcomeRpcError } from './recurrence-outcome.model';
import { applyRecurringOutcome } from './recurrence-outcome.queries';

const request = {
    taskId: '11111111-1111-4111-8111-111111111111',
    requestId: '22222222-2222-4222-8222-222222222222',
    expectedTaskRevision: 3,
    expectedSeriesRevision: 8,
};
const seriesId = '33333333-3333-4333-8333-333333333333';

function clientFor(data: unknown, error: Record<string, unknown> | null = null) {
    const rpc = vi.fn().mockResolvedValue({ data, error });
    return { client: { rpc } as unknown as SupabaseClient, rpc };
}

function response(overrides: Record<string, unknown> = {}) {
    return {
        operation: 'complete',
        task_id: request.taskId,
        series_id: seriesId,
        affected_task_ids: [request.taskId, '44444444-4444-4444-8444-444444444444'],
        applied_revision: 9,
        current_task_revision: 4,
        current_series_revision: 9,
        refresh_required: true,
        ...overrides,
    };
}

describe('applyRecurringOutcome', () => {
    it('calls the matching RPC with stable identity and revision arguments and validates its receipt', async () => {
        const { client, rpc } = clientFor(response());

        const result = await applyRecurringOutcome(client, 'complete', request, seriesId);

        expect(rpc).toHaveBeenCalledExactlyOnceWith('complete_recurring_occurrence', {
            p_task_id: request.taskId,
            p_request_id: request.requestId,
            p_expected_task_revision: 3,
            p_expected_series_revision: 8,
        });
        expect(result).toMatchObject({
            operation: 'complete',
            taskId: request.taskId,
            seriesId,
            affectedTaskIds: [request.taskId, '44444444-4444-4444-8444-444444444444'],
            appliedRevision: 9,
            currentTaskRevision: 4,
            currentSeriesRevision: 9,
            refreshRequired: true,
        });
    });

    it.each([
        ['restore', 'restore_recurring_occurrence'],
    ] as const)('routes %s to its existing RPC', async (operation, rpcName) => {
        const { client, rpc } = clientFor(
            response({
                operation,
                affected_task_ids: [request.taskId],
            }),
        );

        await applyRecurringOutcome(client, operation, request, seriesId);

        expect(rpc).toHaveBeenCalledExactlyOnceWith(rpcName, expect.any(Object));
    });

    it('accepts a Skip receipt that advanced a completion-based series', async () => {
        const successorId = '44444444-4444-4444-8444-444444444444';
        const { client, rpc } = clientFor(
            response({
                operation: 'skip',
                affected_task_ids: [request.taskId, successorId],
            }),
        );

        const result = await applyRecurringOutcome(client, 'skip', request, seriesId);

        expect(rpc).toHaveBeenCalledExactlyOnceWith('skip_recurring_occurrence', expect.any(Object));
        expect(result.affectedTaskIds).toEqual([request.taskId, successorId]);
    });

    it('treats malformed receipts as uncertain and requires advancing revisions', async () => {
        const { client } = clientFor(response({ current_task_revision: request.expectedTaskRevision }));

        await expect(applyRecurringOutcome(client, 'complete', request, seriesId)).rejects.toMatchObject({
            outcomeUncertain: true,
        });
    });

    it('keeps transport and connection failures uncertain while classifying known SQL rejection codes', async () => {
        const disconnected = clientFor(null, { message: 'connection lost', code: '08006' });
        await expect(
            applyRecurringOutcome(disconnected.client, 'complete', request, seriesId),
        ).rejects.toMatchObject({ outcomeUncertain: true });

        const rejected = clientFor(null, { message: 'stale revision', code: 'PT409' });
        await expect(
            applyRecurringOutcome(rejected.client, 'complete', request, seriesId),
        ).rejects.toMatchObject({ outcomeUncertain: false });

        const serialization = clientFor(null, {
            message: 'could not serialize access due to concurrent update',
            code: '40001',
        });
        await expect(
            applyRecurringOutcome(serialization.client, 'complete', request, seriesId),
        ).rejects.toMatchObject({ code: '40001', outcomeUncertain: false });
    });

    it('wraps rejected transports in the typed outcome error', async () => {
        const rpc = vi.fn().mockRejectedValue(new Error('request timed out'));
        const client = { rpc } as unknown as SupabaseClient;

        await expect(applyRecurringOutcome(client, 'complete', request, seriesId)).rejects.toBeInstanceOf(
            RecurringOutcomeRpcError,
        );
    });
});
