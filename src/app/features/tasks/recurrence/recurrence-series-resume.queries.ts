import type { SupabaseClient } from '@supabase/supabase-js';

import type { CanonicalRecurringTaskConversionRule } from './recurrence-conversion.model';
import type { RecurringSeriesState } from './recurrence-read.model';
import {
    RecurringSeriesResumeRpcError,
    type CompletionRecurringSeriesResumeRequest,
    type CompletionRecurringSeriesResumeResponse,
    type FixedRecurringSeriesResumeRequest,
    type FixedRecurringSeriesResumeResponse,
    type RecurringSeriesResumeRequest,
    type RecurringSeriesResumeResponse,
} from './recurrence-series-resume.model';

type Row = Record<string, unknown>;

function isObject(value: unknown): value is Row {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function uuid(value: unknown, field: string): string {
    if (typeof value !== 'string' || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(value)) {
        throw malformed(field);
    }
    return value;
}

function nullableUuid(value: unknown, field: string): string | null {
    return value === null ? null : uuid(value, field);
}

function revision(value: unknown, field: string): number {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
        throw malformed(field);
    }
    return value;
}

function validDate(value: unknown): value is string {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const parsed = new Date(`${value}T00:00:00.000Z`);
    return Number.isFinite(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === value;
}

function receiptTimestamp(value: unknown, field: string): string {
    if (
        typeof value !== 'string' ||
        !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/i.test(value) ||
        !validDate(value.slice(0, 10)) ||
        !Number.isFinite(Date.parse(value))
    ) {
        throw malformed(field);
    }
    return value;
}

function isSeriesState(value: unknown): value is RecurringSeriesState {
    return value === 'active' || value === 'paused' || value === 'ended';
}

function commonReceipt(value: Row, request: RecurringSeriesResumeRequest) {
    if (value['operation'] !== 'resume') throw malformed('operation');
    const seriesId = uuid(value['series_id'], 'series_id');
    const appliedRuleId = uuid(value['rule_id'], 'rule_id');
    const currentRuleId = uuid(value['current_rule_id'], 'current_rule_id');
    if (seriesId !== request.seriesId) throw malformed('series_id');

    const ruleVersionNo = revision(value['rule_version_no'], 'rule_version_no');
    const appliedRevision = revision(value['applied_revision'], 'applied_revision');
    const currentSeriesRevision = revision(
        value['current_series_revision'],
        'current_series_revision',
    );
    const currentState = value['current_state'];
    if (
        ruleVersionNo < 2 ||
        appliedRevision !== request.expectedSeriesRevision + 1 ||
        currentSeriesRevision < appliedRevision ||
        !isSeriesState(currentState) ||
        value['refresh_required'] !== true
    ) {
        throw malformed('revision or state acknowledgement');
    }
    return {
        operation: 'resume' as const,
        seriesId,
        appliedRuleId,
        ruleVersionNo,
        appliedRevision,
        currentRuleId,
        currentSeriesRevision,
        currentState,
        refreshRequired: true as const,
    };
}

function validateFixedReceipt(
    value: Row,
    request: FixedRecurringSeriesResumeRequest,
): FixedRecurringSeriesResumeResponse {
    const common = commonReceipt(value, request);
    const cutoverAt = receiptTimestamp(value['cutover_at'], 'cutover_at');
    if (
        !validDate(value['first_occurrence_date']) ||
        value['first_occurrence_date'] !== request.firstOccurrenceDate
    ) {
        throw malformed('first_occurrence_date');
    }
    return { ...common, cutoverAt, firstOccurrenceDate: value['first_occurrence_date'] };
}

function validateAffectedTaskIds(value: unknown): readonly string[] {
    if (!Array.isArray(value)) throw malformed('affected_task_ids');
    const ids = value.map((id, index) => uuid(id, `affected_task_ids[${index}]`));
    if (new Set(ids).size !== ids.length) throw malformed('affected_task_ids');
    return ids;
}

function validateCompletionReceipt(
    value: Row,
    request: CompletionRecurringSeriesResumeRequest,
): CompletionRecurringSeriesResumeResponse {
    const common = commonReceipt(value, request);
    const activationAt = receiptTimestamp(value['activation_at'], 'activation_at');
    const mode = value['mode'];
    const appliedHeadId = uuid(value['applied_head_id'], 'applied_head_id');
    const retainedHead = value['retained_head'];
    const createdTaskId = nullableUuid(value['created_task_id'], 'created_task_id');
    const affectedTaskIds = validateAffectedTaskIds(value['affected_task_ids']);
    const currentAdvancingTaskId = nullableUuid(
        value['current_advancing_task_id'],
        'current_advancing_task_id',
    );
    if (mode !== 'after_completion' || typeof retainedHead !== 'boolean') {
        throw malformed('mode or retained_head');
    }

    if (request.kind === 'retain_head') {
        if (
            !retainedHead ||
            appliedHeadId !== request.expectedHeadId ||
            createdTaskId !== null ||
            affectedTaskIds.length !== 0
        ) {
            throw malformed('retained-head receipt');
        }
    } else if (
        retainedHead ||
        createdTaskId !== appliedHeadId ||
        affectedTaskIds.length !== 1 ||
        affectedTaskIds[0] !== createdTaskId
    ) {
        throw malformed('headless-restart receipt');
    }

    return {
        ...common,
        activationAt,
        mode,
        appliedHeadId,
        retainedHead,
        createdTaskId,
        affectedTaskIds,
        currentAdvancingTaskId,
    };
}

function malformed(field: string): RecurringSeriesResumeRpcError {
    return new RecurringSeriesResumeRpcError(
        `Malformed recurring Resume response: ${field}`,
        null,
        true,
    );
}

function toDatabaseRule(rule: CanonicalRecurringTaskConversionRule) {
    return {
        mode: rule.mode,
        frequency: rule.frequency,
        interval: rule.interval,
        weekdays: rule.weekdays,
        anchor_date: rule.anchorDate,
        end_date: rule.endDate,
        date_field: rule.dateField,
        timezone: rule.timeZone,
        unfinished_policy: rule.unfinishedPolicy,
    };
}

function validateResponse(
    value: unknown,
    request: RecurringSeriesResumeRequest,
): RecurringSeriesResumeResponse {
    if (!isObject(value)) throw malformed('response');
    return request.operation === 'resume_fixed'
        ? validateFixedReceipt(value, request)
        : validateCompletionReceipt(value, request);
}

function completionParameters(request: CompletionRecurringSeriesResumeRequest) {
    return {
        p_series_id: request.seriesId,
        p_request_id: request.requestId,
        p_expected_series_revision: request.expectedSeriesRevision,
        p_expected_head_id: request.expectedHeadId,
        p_restart_date: request.restartDate,
        p_rule: toDatabaseRule(request.rule),
    };
}

function definitiveCode(code: string | null): boolean {
    return (
        code !== null &&
        ['22023', '23503', '23514', '40001', '42501', '55000', 'PT409'].includes(code)
    );
}

async function callResumeRpc(
    client: SupabaseClient,
    request: RecurringSeriesResumeRequest,
): Promise<RecurringSeriesResumeResponse> {
    try {
        const rpcName =
            request.operation === 'resume_fixed'
                ? 'resume_recurring_series'
                : 'resume_completion_recurring_series';
        const parameters =
            request.operation === 'resume_fixed'
                ? {
                      p_series_id: request.seriesId,
                      p_request_id: request.requestId,
                      p_expected_series_revision: request.expectedSeriesRevision,
                      p_first_occurrence_date: request.firstOccurrenceDate,
                      p_rule: toDatabaseRule(request.rule),
                  }
                : completionParameters(request);
        const { data, error } = await client.rpc(rpcName, parameters);
        if (error) {
            const code = typeof error.code === 'string' ? error.code : null;
            throw new RecurringSeriesResumeRpcError(
                `Unable to Resume recurring series: ${error.message}`,
                code,
                !definitiveCode(code),
            );
        }
        return validateResponse(data, request);
    } catch (error: unknown) {
        if (error instanceof RecurringSeriesResumeRpcError) throw error;
        const message =
            error instanceof Error ? error.message : 'The recurring Resume request failed';
        throw new RecurringSeriesResumeRpcError(message, null, true);
    }
}

export function resumeRecurringSeries(
    client: SupabaseClient,
    request: FixedRecurringSeriesResumeRequest,
): Promise<FixedRecurringSeriesResumeResponse> {
    return callResumeRpc(client, request) as Promise<FixedRecurringSeriesResumeResponse>;
}

export function resumeCompletionRecurringSeries(
    client: SupabaseClient,
    request: CompletionRecurringSeriesResumeRequest,
): Promise<CompletionRecurringSeriesResumeResponse> {
    return callResumeRpc(client, request) as Promise<CompletionRecurringSeriesResumeResponse>;
}
