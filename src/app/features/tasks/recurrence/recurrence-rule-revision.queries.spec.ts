import type { SupabaseClient } from '@supabase/supabase-js';
import { describe, expect, it, vi } from 'vitest';

import { canonicalizeRecurringTaskConversionRule } from './recurrence-conversion.queries';
import {
    RecurringRuleRevisionRpcError,
    type CompletionRecurringRuleRevisionRequest,
    type FixedRecurringRuleRevisionRequest,
} from './recurrence-rule-revision.model';
import { reviseRecurringRule } from './recurrence-rule-revision.queries';

const seriesId = '11111111-1111-4111-8111-111111111111';
const requestId = '22222222-2222-4222-8222-222222222222';
const appliedRuleId = '33333333-3333-4333-8333-333333333333';
const currentRuleId = '44444444-4444-4444-8444-444444444444';

const fixedRequest: FixedRecurringRuleRevisionRequest = {
    operation: 'revise_fixed' as const,
    seriesId,
    requestId,
    expectedSeriesRevision: 9,
    firstOccurrenceDate: '2026-03-31',
    rule: canonicalizeRecurringTaskConversionRule({
        mode: 'fixed',
        frequency: 'month',
        interval: 1,
        anchorDate: '2026-01-31',
        endDate: null,
        dateField: 'planned_date',
        timeZone: 'America/New_York',
        unfinishedPolicy: 'keep',
    }) as FixedRecurringRuleRevisionRequest['rule'],
};

const completionRequest: CompletionRecurringRuleRevisionRequest = {
    operation: 'revise_completion' as const,
    seriesId,
    requestId,
    expectedSeriesRevision: 14,
    rule: canonicalizeRecurringTaskConversionRule({
        mode: 'after_completion',
        frequency: 'month',
        interval: 2,
        anchorDate: '2026-03-31',
        endDate: null,
        dateField: 'due_date',
        timeZone: 'America/New_York',
    }) as CompletionRecurringRuleRevisionRequest['rule'],
};

function response(overrides: Record<string, unknown> = {}) {
    return {
        operation: 'revise',
        series_id: seriesId,
        rule_id: appliedRuleId,
        rule_version_no: 2,
        cutover_at: '2026-02-15T12:00:00.123456+00:00',
        applied_revision: fixedRequest.expectedSeriesRevision + 1,
        current_rule_id: appliedRuleId,
        current_series_revision: fixedRequest.expectedSeriesRevision + 1,
        current_state: 'active',
        refresh_required: true,
        ...overrides,
    };
}

function clientFor(data: unknown, error: Record<string, unknown> | null = null) {
    const rpc = vi.fn().mockResolvedValue({ data, error });
    return { client: { rpc } as unknown as SupabaseClient, rpc };
}

describe('reviseRecurringRule', () => {
    it('routes fixed revisions with the explicit first date and retains the earlier rule anchor', async () => {
        const { client, rpc } = clientFor(
            response({ first_occurrence_date: fixedRequest.firstOccurrenceDate }),
        );

        await expect(reviseRecurringRule(client, fixedRequest)).resolves.toMatchObject({
            appliedRuleId,
            ruleVersionNo: 2,
            appliedRevision: 10,
            firstOccurrenceDate: '2026-03-31',
        });
        expect(rpc).toHaveBeenCalledExactlyOnceWith('revise_recurring_rule', {
            p_series_id: seriesId,
            p_request_id: requestId,
            p_expected_series_revision: 9,
            p_first_occurrence_date: '2026-03-31',
            p_rule: {
                mode: 'fixed',
                frequency: 'month',
                interval: 1,
                weekdays: null,
                anchor_date: '2026-01-31',
                end_date: null,
                date_field: 'planned_date',
                timezone: 'America/New_York',
                unfinished_policy: 'keep',
            },
        });
    });

    it('routes completion revisions without a first-occurrence date and preserves replay metadata distinctions', async () => {
        const { client, rpc } = clientFor(
            response({
                rule_version_no: 5,
                applied_revision: 15,
                current_rule_id: currentRuleId,
                current_series_revision: 18,
                current_state: 'paused',
            }),
        );

        await expect(reviseRecurringRule(client, completionRequest)).resolves.toMatchObject({
            appliedRuleId,
            ruleVersionNo: 5,
            appliedRevision: 15,
            currentRuleId,
            currentSeriesRevision: 18,
            currentState: 'paused',
        });
        expect(rpc).toHaveBeenCalledExactlyOnceWith('revise_completion_recurring_rule', {
            p_series_id: seriesId,
            p_request_id: requestId,
            p_expected_series_revision: 14,
            p_rule: {
                mode: 'after_completion',
                frequency: 'month',
                interval: 2,
                weekdays: null,
                anchor_date: '2026-03-31',
                end_date: null,
                date_field: 'due_date',
                timezone: 'America/New_York',
                unfinished_policy: null,
            },
        });
        expect(rpc.mock.calls[0][1]).not.toHaveProperty('p_first_occurrence_date');
    });

    it.each([
        ['operation', { operation: 'pause' }],
        ['series identity', { series_id: currentRuleId }],
        ['applied rule identity', { rule_id: null }],
        ['version number', { rule_version_no: 1 }],
        ['cutover timestamp', { cutover_at: 'not-a-timestamp' }],
        ['applied revision', { applied_revision: 9 }],
        ['current revision', { current_series_revision: 9 }],
        ['state', { current_state: 'deleted' }],
        ['refresh requirement', { refresh_required: false }],
        ['first date', { first_occurrence_date: '2026-03-30' }],
    ])('treats a malformed fixed %s as an uncertain receipt', async (_label, overrides) => {
        const { client } = clientFor(response(overrides));
        await expect(reviseRecurringRule(client, fixedRequest)).rejects.toMatchObject({
            name: 'RecurringRuleRevisionRpcError',
            outcomeUncertain: true,
        } satisfies Partial<RecurringRuleRevisionRpcError>);
    });

    it('rejects a completion receipt with a fixed-only first occurrence date', async () => {
        const { client } = clientFor(response({ first_occurrence_date: '2026-03-31' }));
        await expect(reviseRecurringRule(client, completionRequest)).rejects.toMatchObject({
            outcomeUncertain: true,
        });
    });

    it.each([
        ['stale revision', 'PT409', 'Series changed; refresh before retrying'],
        ['database serialization failure', '40001', 'could not serialize access'],
        ['invalid rule', '22023', 'First occurrence must match an eligible rule slot'],
        ['blocked boundary', '55000', 'RECURRENCE_BOUNDARY_BLOCKED: repair required'],
        ['catch-up requirement', '55000', 'RECURRENCE_CATCH_UP_REQUIRED: reconcile first'],
        ['invalid advancing head', '55000', 'A valid pending advancing head is required'],
    ])('preserves the server %s rejection as definitive', async (_label, code, message) => {
        const rejected = clientFor(null, { code, message });
        await expect(reviseRecurringRule(rejected.client, fixedRequest)).rejects.toMatchObject({
            message: expect.stringContaining(message),
            code,
            outcomeUncertain: false,
        });
    });

    it('keeps transport failures uncertain', async () => {
        const transport = clientFor(null, { code: '08006', message: 'connection lost' });
        await expect(reviseRecurringRule(transport.client, completionRequest)).rejects.toMatchObject({
            outcomeUncertain: true,
        });
    });
});
