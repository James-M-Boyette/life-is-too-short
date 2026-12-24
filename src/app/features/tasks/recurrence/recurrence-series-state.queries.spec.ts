import type { SupabaseClient } from '@supabase/supabase-js';
import { describe, expect, it, vi } from 'vitest';

import { RecurringSeriesStateRpcError } from './recurrence-series-state.model';
import { applyRecurringSeriesState } from './recurrence-series-state.queries';

const request = {
    seriesId: '11111111-1111-4111-8111-111111111111',
    requestId: '22222222-2222-4222-8222-222222222222',
    expectedSeriesRevision: 9,
    operation: 'pause' as const,
};
const ruleId = '33333333-3333-4333-8333-333333333333';

function response(overrides: Record<string, unknown> = {}) {
    return {
        operation: request.operation,
        series_id: request.seriesId,
        current_rule_id: ruleId,
        applied_revision: request.expectedSeriesRevision + 1,
        current_series_revision: request.expectedSeriesRevision + 1,
        current_state: 'paused',
        refresh_required: true,
        ...overrides,
    };
}

function clientFor(data: unknown, error: Record<string, unknown> | null = null) {
    const rpc = vi.fn().mockResolvedValue({ data, error });
    return { client: { rpc } as unknown as SupabaseClient, rpc };
}

describe('applyRecurringSeriesState', () => {
    it('routes Pause with the stable request identity and expected series revision', async () => {
        const { client, rpc } = clientFor(response());

        const receipt = await applyRecurringSeriesState(client, request);

        expect(rpc).toHaveBeenCalledExactlyOnceWith('pause_recurring_series', {
            p_series_id: request.seriesId,
            p_request_id: request.requestId,
            p_expected_series_revision: request.expectedSeriesRevision,
        });
        expect(receipt).toEqual({
            operation: 'pause',
            seriesId: request.seriesId,
            currentRuleId: ruleId,
            appliedRevision: 10,
            currentSeriesRevision: 10,
            currentState: 'paused',
            refreshRequired: true,
        });
    });

    it('routes End and accepts a revision-checked no-op receipt', async () => {
        const endRequest = { ...request, operation: 'end' as const };
        const { client, rpc } = clientFor(
            response({
                operation: 'end',
                applied_revision: request.expectedSeriesRevision,
                current_series_revision: request.expectedSeriesRevision,
                current_state: 'ended',
            }),
        );

        const receipt = await applyRecurringSeriesState(client, endRequest);

        expect(rpc).toHaveBeenCalledExactlyOnceWith('end_recurring_series', {
            p_series_id: endRequest.seriesId,
            p_request_id: endRequest.requestId,
            p_expected_series_revision: endRequest.expectedSeriesRevision,
        });
        expect(receipt.appliedRevision).toBe(endRequest.expectedSeriesRevision);
        expect(receipt.currentState).toBe('ended');
    });

    it('accepts receipt replay after later operations change current state, revision and rule', async () => {
        const currentRuleId = '44444444-4444-4444-8444-444444444444';
        const { client } = clientFor(
            response({
                current_rule_id: currentRuleId,
                current_series_revision: 12,
                current_state: 'ended',
            }),
        );

        await expect(applyRecurringSeriesState(client, request)).resolves.toMatchObject({
            operation: 'pause',
            appliedRevision: 10,
            currentSeriesRevision: 12,
            currentRuleId,
            currentState: 'ended',
        });
    });

    it.each([
        ['wrong operation', { operation: 'end' }],
        ['wrong series identity', { series_id: '55555555-5555-4555-8555-555555555555' }],
        ['missing current rule identity', { current_rule_id: null }],
        ['applied revision below expected', { applied_revision: 8 }],
        ['applied revision more than one step ahead', { applied_revision: 11 }],
        ['current revision below applied revision', { current_series_revision: 9 }],
        ['unknown current state', { current_state: 'deleted' }],
        ['missing refresh requirement', { refresh_required: false }],
    ])('treats %s as an uncertain malformed receipt', async (_label, overrides) => {
        const { client } = clientFor(response(overrides));

        await expect(applyRecurringSeriesState(client, request)).rejects.toMatchObject({
            name: 'RecurringSeriesStateRpcError',
            outcomeUncertain: true,
        } satisfies Partial<RecurringSeriesStateRpcError>);
    });

    it('keeps transport failures uncertain and classifies SQLSTATE conflicts as definitive', async () => {
        const transport = clientFor(null, { code: '08006', message: 'connection lost' });
        await expect(applyRecurringSeriesState(transport.client, request)).rejects.toMatchObject({
            outcomeUncertain: true,
        });

        for (const code of ['23514', 'PT409', '40001']) {
            const rejected = clientFor(null, { code, message: 'Series changed; refresh before retrying' });
            await expect(applyRecurringSeriesState(rejected.client, request)).rejects.toMatchObject({
                outcomeUncertain: false,
                code,
            });
        }
    });
});
