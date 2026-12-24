import { describe, expect, it, vi } from 'vitest';

import { ensureRecurringOccurrence } from './recurrence-materialization.queries';
import {
    RecurringMaterializationRpcError,
    type RecurringMaterializationRequest,
} from './recurrence-materialization.model';

const seriesId = '22222222-2222-4222-8222-222222222222';
const ruleId = '33333333-3333-4333-8333-333333333333';
const taskId = '11111111-1111-4111-8111-111111111111';

const request: RecurringMaterializationRequest = {
    seriesId,
    ruleId,
    slotIndex: 4,
    requestId: '44444444-4444-4444-8444-444444444444',
    expectedSeriesRevision: 9,
};

function receipt(overrides: Record<string, unknown> = {}) {
    return {
        operation: 'ensure',
        series_id: seriesId,
        rule_id: ruleId,
        slot_index: 4,
        task_id: taskId,
        affected_task_ids: [taskId],
        resolution: 'created',
        receipt_replayed: false,
        applied_revision: 10,
        current_series_revision: 10,
        current_task_revision: 1,
        current_outcome: 'pending',
        refresh_required: true,
        ...overrides,
    };
}

function client(data: unknown, error: unknown = null) {
    return {
        rpc: vi.fn().mockResolvedValue({ data, error }),
    } as never as Parameters<typeof ensureRecurringOccurrence>[0] & {
        rpc: ReturnType<typeof vi.fn>;
    };
}

describe('ensureRecurringOccurrence', () => {
    it('sends only the natural slot identity, request ID, and expected series revision', async () => {
        const supabase = client(receipt());

        await ensureRecurringOccurrence(supabase, request);

        expect(supabase.rpc).toHaveBeenCalledExactlyOnceWith('ensure_recurring_occurrence', {
            p_series_id: seriesId,
            p_rule_id: ruleId,
            p_slot_index: 4,
            p_request_id: request.requestId,
            p_expected_series_revision: 9,
        });
    });

    it('accepts a fresh creation that advances the series revision once', async () => {
        await expect(ensureRecurringOccurrence(client(receipt()), request)).resolves.toMatchObject({
            operation: 'ensure',
            taskId,
            resolution: 'created',
            appliedRevision: 10,
            currentSeriesRevision: 10,
            currentTaskRevision: 1,
            currentOutcome: 'pending',
            receiptReplayed: false,
        });
    });

    it('accepts existing-slot resolution even when its original expected revision is stale', async () => {
        await expect(
            ensureRecurringOccurrence(
                client(
                    receipt({
                        resolution: 'existing_slot',
                        applied_revision: 12,
                        current_series_revision: 12,
                        current_task_revision: 7,
                        current_outcome: 'completed',
                    }),
                ),
                request,
            ),
        ).resolves.toMatchObject({
            resolution: 'existing_slot',
            currentTaskRevision: 7,
            currentOutcome: 'completed',
        });
    });

    it('represents receipt replay separately from the original resolution', async () => {
        await expect(
            ensureRecurringOccurrence(
                client(
                    receipt({
                        receipt_replayed: true,
                        current_series_revision: 14,
                        current_task_revision: 3,
                        current_outcome: 'skipped',
                    }),
                ),
                request,
            ),
        ).resolves.toMatchObject({
            resolution: 'created',
            receiptReplayed: true,
            currentSeriesRevision: 14,
            currentOutcome: 'skipped',
        });
    });

    it.each([
        ['wrong operation', { operation: 'complete' }],
        ['wrong slot', { slot_index: 5 }],
        [
            'invalid canonical task UUID',
            { task_id: 'projection-id', affected_task_ids: ['projection-id'] },
        ],
        ['wrong affected-task identity', { affected_task_ids: [ruleId] }],
        ['unknown resolution', { resolution: 'receipt_replay' }],
        ['invalid revision', { applied_revision: 11 }],
        ['missing refresh requirement', { refresh_required: false }],
        ['invalid outcome', { current_outcome: 'archived' }],
    ])('retains an uncertain request when the receipt has %s', async (_label, overrides) => {
        const promise = ensureRecurringOccurrence(client(receipt(overrides)), request);
        await expect(promise).rejects.toMatchObject({
            name: 'RecurringMaterializationRpcError',
            outcomeUncertain: true,
        });
    });

    it('classifies recognized server rejections as definitive and transport errors as uncertain', async () => {
        for (const code of ['55000', 'PT409', '40001']) {
            await expect(
                ensureRecurringOccurrence(client(null, { code, message: 'server rejected request' }), request),
            ).rejects.toMatchObject({
                code,
                outcomeUncertain: false,
            } satisfies Partial<RecurringMaterializationRpcError>);
        }
        await expect(
            ensureRecurringOccurrence(client(null, { message: 'connection reset' }), request),
        ).rejects.toMatchObject({ code: null, outcomeUncertain: true });
    });
});
