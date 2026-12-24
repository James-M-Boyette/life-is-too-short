import type { SupabaseClient } from '@supabase/supabase-js';

import {
    RecurringRescheduleKeepConfirmationRequiredError,
    RecurringRescheduleRpcError,
    type RecurringRescheduleRequest,
    type RecurringRescheduleResponse,
} from './recurrence-reschedule.model';

type Row = Record<string, unknown>;

function isObject(value: unknown): value is Row {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function uuid(value: unknown, field: string): string {
    if (typeof value !== 'string' || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(value)) {
        throw new RecurringRescheduleRpcError(
            `Malformed recurring reschedule response: ${field}`,
            null,
            true,
        );
    }
    return value;
}

function revision(value: unknown, field: string): number {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
        throw new RecurringRescheduleRpcError(
            `Malformed recurring reschedule response: ${field}`,
            null,
            true,
        );
    }
    return value;
}

function validateResponse(
    value: unknown,
    request: RecurringRescheduleRequest,
    seriesId: string,
): RecurringRescheduleResponse {
    if (!isObject(value) || value['operation'] !== 'reschedule') {
        throw new RecurringRescheduleRpcError(
            'Malformed recurring reschedule response',
            null,
            true,
        );
    }

    const taskId = uuid(value['task_id'], 'task_id');
    const responseSeriesId = uuid(value['series_id'], 'series_id');
    const ruleId = uuid(value['rule_id'], 'rule_id');
    if (taskId !== request.taskId || responseSeriesId !== seriesId || ruleId !== request.ruleId) {
        throw new RecurringRescheduleRpcError(
            'Recurring reschedule identity did not match the request',
            null,
            true,
        );
    }
    if (
        !Array.isArray(value['affected_task_ids']) ||
        value['affected_task_ids'].length !== 1 ||
        uuid(value['affected_task_ids'][0], 'affected_task_ids[0]') !== taskId
    ) {
        throw new RecurringRescheduleRpcError(
            'Invalid recurring reschedule affected task identities',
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
        appliedRevision !== request.expectedSeriesRevision ||
        currentSeriesRevision < appliedRevision ||
        value['refresh_required'] !== true
    ) {
        throw new RecurringRescheduleRpcError(
            'Invalid recurring reschedule revision acknowledgement',
            null,
            true,
        );
    }

    return {
        taskId,
        seriesId: responseSeriesId,
        ruleId,
        affectedTaskIds: [taskId],
        appliedRevision,
        currentTaskRevision,
        currentSeriesRevision,
        refreshRequired: true,
    };
}

/** Calls the existing owner-authorized RPC and validates its operation-specific receipt. */
export async function rescheduleRecurringOccurrence(
    client: SupabaseClient,
    request: RecurringRescheduleRequest,
    seriesId: string,
): Promise<RecurringRescheduleResponse> {
    try {
        const { data, error } = await client.rpc('reschedule_recurring_occurrence', {
            p_task_id: request.taskId,
            p_request_id: request.requestId,
            p_expected_task_revision: request.expectedTaskRevision,
            p_expected_series_revision: request.expectedSeriesRevision,
            p_field: request.field,
            p_date: request.date,
            p_keep_outstanding: request.keepOutstanding,
        });
        if (error) {
            const code = typeof error.code === 'string' ? error.code : null;
            if (
                code === '22023' &&
                typeof error.message === 'string' &&
                error.message.includes('RECURRENCE_KEEP_CONFIRMATION_REQUIRED:')
            ) {
                throw new RecurringRescheduleKeepConfirmationRequiredError(
                    request.field,
                    request.date,
                );
            }
            const definitiveCodes = new Set([
                '22023',
                '23503',
                '23514',
                '40001',
                '42501',
                '55000',
                'PT409',
            ]);
            throw new RecurringRescheduleRpcError(
                `Unable to reschedule recurring occurrence: ${error.message}`,
                code,
                !code || !definitiveCodes.has(code),
            );
        }
        return validateResponse(data, request, seriesId);
    } catch (error: unknown) {
        if (error instanceof RecurringRescheduleRpcError) throw error;
        const message =
            error instanceof Error ? error.message : 'The recurring reschedule request failed';
        throw new RecurringRescheduleRpcError(message, null, true);
    }
}
