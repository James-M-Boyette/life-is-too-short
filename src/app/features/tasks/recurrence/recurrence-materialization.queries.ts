import type { SupabaseClient } from '@supabase/supabase-js';

import {
    RecurringMaterializationRpcError,
    type RecurringMaterializationRequest,
    type RecurringMaterializationResponse,
} from './recurrence-materialization.model';
import type { RecurrenceOutcome } from './recurrence-read.model';

type Row = Record<string, unknown>;

function isObject(value: unknown): value is Row {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function uuid(value: unknown, field: string): string {
    if (typeof value !== 'string' || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(value)) {
        throw new RecurringMaterializationRpcError(
            `Malformed recurring materialization response: ${field}`,
            null,
            true,
        );
    }
    return value;
}

function revision(value: unknown, field: string): number {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
        throw new RecurringMaterializationRpcError(
            `Malformed recurring materialization response: ${field}`,
            null,
            true,
        );
    }
    return value;
}

function isOutcome(value: unknown): value is RecurrenceOutcome {
    return (
        value === 'pending' || value === 'completed' || value === 'missed' || value === 'skipped'
    );
}

function validateResponse(
    value: unknown,
    request: RecurringMaterializationRequest,
): RecurringMaterializationResponse {
    if (!isObject(value) || value['operation'] !== 'ensure') {
        throw new RecurringMaterializationRpcError(
            'Malformed recurring materialization response or operation',
            null,
            true,
        );
    }

    const seriesId = uuid(value['series_id'], 'series_id');
    const ruleId = uuid(value['rule_id'], 'rule_id');
    const taskId = uuid(value['task_id'], 'task_id');
    const slotIndex = value['slot_index'];
    if (
        typeof slotIndex !== 'number' ||
        seriesId !== request.seriesId ||
        ruleId !== request.ruleId ||
        slotIndex !== request.slotIndex ||
        !Number.isSafeInteger(slotIndex) ||
        slotIndex < 0 ||
        slotIndex > 3_652_059
    ) {
        throw new RecurringMaterializationRpcError(
            'Recurring materialization slot identity did not match the request',
            null,
            true,
        );
    }
    if (
        !Array.isArray(value['affected_task_ids']) ||
        value['affected_task_ids'].length !== 1 ||
        value['affected_task_ids'][0] !== taskId
    ) {
        throw new RecurringMaterializationRpcError(
            'Invalid recurring materialization affected task identity',
            null,
            true,
        );
    }

    const resolution = value['resolution'];
    const receiptReplayed = value['receipt_replayed'];
    if (resolution !== 'created' && resolution !== 'existing_slot') {
        throw new RecurringMaterializationRpcError(
            'Invalid recurring materialization resolution',
            null,
            true,
        );
    }
    const appliedRevision = revision(value['applied_revision'], 'applied_revision');
    const currentSeriesRevision = revision(
        value['current_series_revision'],
        'current_series_revision',
    );
    const currentTaskRevision = revision(value['current_task_revision'], 'current_task_revision');
    const currentOutcome = value['current_outcome'];
    const consistentRevision =
        currentSeriesRevision >= appliedRevision &&
        (resolution === 'created'
            ? appliedRevision === request.expectedSeriesRevision + 1
            : resolution === 'existing_slot'
              ? receiptReplayed === true || appliedRevision === currentSeriesRevision
              : false);

    if (
        typeof receiptReplayed !== 'boolean' ||
        !consistentRevision ||
        !isOutcome(currentOutcome) ||
        value['refresh_required'] !== true ||
        (resolution === 'created' &&
            !receiptReplayed &&
            (currentSeriesRevision !== appliedRevision ||
                currentTaskRevision !== 1 ||
                currentOutcome !== 'pending'))
    ) {
        throw new RecurringMaterializationRpcError(
            'Invalid recurring materialization receipt or revision acknowledgement',
            null,
            true,
        );
    }

    return {
        operation: 'ensure',
        seriesId,
        ruleId,
        slotIndex,
        taskId,
        affectedTaskIds: [taskId],
        resolution,
        receiptReplayed,
        appliedRevision,
        currentSeriesRevision,
        currentTaskRevision,
        currentOutcome,
        refreshRequired: true,
    };
}

/** Calls the owner-authorized exact-slot RPC without supplying any task provenance. */
export async function ensureRecurringOccurrence(
    client: SupabaseClient,
    request: RecurringMaterializationRequest,
): Promise<RecurringMaterializationResponse> {
    try {
        const { data, error } = await client.rpc('ensure_recurring_occurrence', {
            p_series_id: request.seriesId,
            p_rule_id: request.ruleId,
            p_slot_index: request.slotIndex,
            p_request_id: request.requestId,
            p_expected_series_revision: request.expectedSeriesRevision,
        });
        if (error) {
            const code = typeof error.code === 'string' ? error.code : null;
            const definitiveCodes = new Set([
                '22023',
                '23503',
                '23514',
                '40001',
                'PT409',
                '42501',
                '55000',
                '55P03',
                '57014',
            ]);
            throw new RecurringMaterializationRpcError(
                `Unable to materialize recurring occurrence: ${error.message}`,
                code,
                !code || !definitiveCodes.has(code),
            );
        }
        return validateResponse(data, request);
    } catch (error: unknown) {
        if (error instanceof RecurringMaterializationRpcError) throw error;
        const message =
            error instanceof Error ? error.message : 'The recurring materialization request failed';
        throw new RecurringMaterializationRpcError(message, null, true);
    }
}
