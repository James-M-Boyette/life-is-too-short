import type { SupabaseClient } from '@supabase/supabase-js';

import type { RecurringSeriesState } from './recurrence-read.model';
import {
    RecurringSeriesStateRpcError,
    type RecurringSeriesStateOperation,
    type RecurringSeriesStateRequest,
    type RecurringSeriesStateResponse,
} from './recurrence-series-state.model';

const RPC_NAMES: Record<RecurringSeriesStateOperation, string> = {
    pause: 'pause_recurring_series',
    end: 'end_recurring_series',
};

type Row = Record<string, unknown>;

function isObject(value: unknown): value is Row {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function uuid(value: unknown, field: string): string {
    if (typeof value !== 'string' || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(value)) {
        throw new RecurringSeriesStateRpcError(
            `Malformed recurring series-state response: ${field}`,
            null,
            true,
        );
    }
    return value;
}

function revision(value: unknown, field: string): number {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
        throw new RecurringSeriesStateRpcError(
            `Malformed recurring series-state response: ${field}`,
            null,
            true,
        );
    }
    return value;
}

function validateResponse(
    value: unknown,
    request: RecurringSeriesStateRequest,
): RecurringSeriesStateResponse {
    if (!isObject(value)) {
        throw new RecurringSeriesStateRpcError(
            'Malformed recurring series-state response',
            null,
            true,
        );
    }
    if (value['operation'] !== request.operation) {
        throw new RecurringSeriesStateRpcError(
            'Recurring series-state operation did not match the request',
            null,
            true,
        );
    }

    const seriesId = uuid(value['series_id'], 'series_id');
    const currentRuleId = uuid(value['current_rule_id'], 'current_rule_id');
    if (seriesId !== request.seriesId) {
        throw new RecurringSeriesStateRpcError(
            'Recurring series-state identity did not match the request',
            null,
            true,
        );
    }

    const appliedRevision = revision(value['applied_revision'], 'applied_revision');
    const currentSeriesRevision = revision(
        value['current_series_revision'],
        'current_series_revision',
    );
    const currentState = value['current_state'];
    if (
        appliedRevision < request.expectedSeriesRevision ||
        appliedRevision > request.expectedSeriesRevision + 1 ||
        currentSeriesRevision < appliedRevision ||
        !isSeriesState(currentState) ||
        value['refresh_required'] !== true
    ) {
        throw new RecurringSeriesStateRpcError(
            'Invalid recurring series-state revision or state acknowledgement',
            null,
            true,
        );
    }

    return {
        operation: request.operation,
        seriesId,
        currentRuleId,
        appliedRevision,
        currentSeriesRevision,
        currentState,
        refreshRequired: true,
    };
}

function isSeriesState(value: unknown): value is RecurringSeriesState {
    return value === 'active' || value === 'paused' || value === 'ended';
}

/** Calls an existing owner-authorized Pause or End RPC and validates its receipt. */
export async function applyRecurringSeriesState(
    client: SupabaseClient,
    request: RecurringSeriesStateRequest,
): Promise<RecurringSeriesStateResponse> {
    try {
        const { data, error } = await client.rpc(RPC_NAMES[request.operation], {
            p_series_id: request.seriesId,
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
                '42501',
                '55000',
                'PT409',
            ]);
            throw new RecurringSeriesStateRpcError(
                `Unable to ${request.operation} recurring series: ${error.message}`,
                code,
                !code || !definitiveCodes.has(code),
            );
        }
        return validateResponse(data, request);
    } catch (error: unknown) {
        if (error instanceof RecurringSeriesStateRpcError) throw error;
        const message =
            error instanceof Error ? error.message : 'The recurring series-state request failed';
        throw new RecurringSeriesStateRpcError(message, null, true);
    }
}
