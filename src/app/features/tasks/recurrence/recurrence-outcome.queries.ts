import type { SupabaseClient } from '@supabase/supabase-js';

import {
    RecurringOutcomeRpcError,
    type RecurringOutcomeOperation,
    type RecurringOutcomeRequest,
    type RecurringOutcomeResponse,
} from './recurrence-outcome.model';

const RPC_NAMES: Record<RecurringOutcomeOperation, string> = {
    complete: 'complete_recurring_occurrence',
    skip: 'skip_recurring_occurrence',
    restore: 'restore_recurring_occurrence',
};

type Row = Record<string, unknown>;

function isObject(value: unknown): value is Row {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function uuid(value: unknown, field: string): string {
    if (typeof value !== 'string' || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(value)) {
        throw new RecurringOutcomeRpcError(
            `Malformed recurring outcome response: ${field}`,
            null,
            true,
        );
    }
    return value;
}

function revision(value: unknown, field: string): number {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
        throw new RecurringOutcomeRpcError(
            `Malformed recurring outcome response: ${field}`,
            null,
            true,
        );
    }
    return value;
}

function validateResponse(
    value: unknown,
    operation: RecurringOutcomeOperation,
    request: RecurringOutcomeRequest,
    seriesId: string,
): RecurringOutcomeResponse {
    if (!isObject(value)) {
        throw new RecurringOutcomeRpcError('Malformed recurring outcome response', null, true);
    }
    if (value['operation'] !== operation) {
        throw new RecurringOutcomeRpcError(
            'Recurring outcome operation did not match the request',
            null,
            true,
        );
    }
    const taskId = uuid(value['task_id'], 'task_id');
    const responseSeriesId = uuid(value['series_id'], 'series_id');
    if (taskId !== request.taskId || responseSeriesId !== seriesId) {
        throw new RecurringOutcomeRpcError(
            'Recurring outcome identity did not match the request',
            null,
            true,
        );
    }
    if (
        !Array.isArray(value['affected_task_ids']) ||
        value['affected_task_ids'].length < 1 ||
        value['affected_task_ids'].length > 2
    ) {
        throw new RecurringOutcomeRpcError(
            'Malformed recurring outcome affected_task_ids',
            null,
            true,
        );
    }
    const affectedTaskIds = value['affected_task_ids'].map((id, index) =>
        uuid(id, `affected_task_ids[${index}]`),
    );
    if (
        affectedTaskIds[0] !== taskId ||
        new Set(affectedTaskIds).size !== affectedTaskIds.length ||
        (operation === 'restore' && affectedTaskIds.length !== 1)
    ) {
        throw new RecurringOutcomeRpcError(
            'Invalid recurring outcome affected task identities',
            null,
            true,
        );
    }
    const appliedRevision = revision(value['applied_revision'], 'applied_revision');
    const currentTaskRevision = revision(value['current_task_revision'], 'current_task_revision');
    const currentSeriesRevision = revision(
        value['current_series_revision'],
        'current_series_revision',
    );
    if (
        currentTaskRevision <= request.expectedTaskRevision ||
        appliedRevision <= request.expectedSeriesRevision ||
        currentSeriesRevision < appliedRevision ||
        value['refresh_required'] !== true
    ) {
        throw new RecurringOutcomeRpcError(
            'Invalid recurring outcome revision acknowledgement',
            null,
            true,
        );
    }
    return {
        operation,
        taskId,
        seriesId: responseSeriesId,
        affectedTaskIds,
        appliedRevision,
        currentTaskRevision,
        currentSeriesRevision,
        refreshRequired: true,
    };
}

/** Calls one of the three existing owner-authorized outcome RPCs and validates its receipt. */
export async function applyRecurringOutcome(
    client: SupabaseClient,
    operation: RecurringOutcomeOperation,
    request: RecurringOutcomeRequest,
    seriesId: string,
): Promise<RecurringOutcomeResponse> {
    try {
        const { data, error } = await client.rpc(RPC_NAMES[operation], {
            p_task_id: request.taskId,
            p_request_id: request.requestId,
            p_expected_task_revision: request.expectedTaskRevision,
            p_expected_series_revision: request.expectedSeriesRevision,
        });
        if (error) {
            const code = typeof error.code === 'string' ? error.code : null;
            const definitiveCodes = new Set([
                '22023',
                '23503',
                '23514',
                '40001',
                '42501',
                '55000',
                'PT409',
            ]);
            throw new RecurringOutcomeRpcError(
                `Unable to ${operation} recurring occurrence: ${error.message}`,
                code,
                !code || !definitiveCodes.has(code),
            );
        }
        return validateResponse(data, operation, request, seriesId);
    } catch (error: unknown) {
        if (error instanceof RecurringOutcomeRpcError) throw error;
        const message =
            error instanceof Error ? error.message : 'The recurring outcome request failed';
        throw new RecurringOutcomeRpcError(message, null, true);
    }
}
