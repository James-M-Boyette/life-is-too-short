import type { SupabaseClient } from '@supabase/supabase-js';

import type { RecurringSeriesState } from './recurrence-read.model';
import {
    RecurringRuleRevisionRpcError,
    type RecurringRuleRevisionRequest,
    type RecurringRuleRevisionResponse,
} from './recurrence-rule-revision.model';

type Row = Record<string, unknown>;

function validDate(value: unknown): value is string {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const parsed = new Date(`${value}T00:00:00.000Z`);
    return Number.isFinite(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === value;
}

function isObject(value: unknown): value is Row {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function uuid(value: unknown, field: string): string {
    if (typeof value !== 'string' || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(value)) {
        throw new RecurringRuleRevisionRpcError(
            `Malformed recurring rule-revision response: ${field}`,
            null,
            true,
        );
    }
    return value;
}

function revision(value: unknown, field: string): number {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
        throw new RecurringRuleRevisionRpcError(
            `Malformed recurring rule-revision response: ${field}`,
            null,
            true,
        );
    }
    return value;
}

function cutoverTimestamp(value: unknown): string {
    if (
        typeof value !== 'string' ||
        !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/i.test(value) ||
        !validDate(value.slice(0, 10)) ||
        !Number.isFinite(Date.parse(value))
    ) {
        throw new RecurringRuleRevisionRpcError(
            'Malformed recurring rule-revision response: cutover_at',
            null,
            true,
        );
    }
    return value;
}

function isSeriesState(value: unknown): value is RecurringSeriesState {
    return value === 'active' || value === 'paused' || value === 'ended';
}

function validateResponse(
    value: unknown,
    request: RecurringRuleRevisionRequest,
): RecurringRuleRevisionResponse {
    if (!isObject(value)) {
        throw new RecurringRuleRevisionRpcError(
            'Malformed recurring rule-revision response',
            null,
            true,
        );
    }
    if (value['operation'] !== 'revise') {
        throw new RecurringRuleRevisionRpcError(
            'Recurring rule-revision operation did not match the contract',
            null,
            true,
        );
    }

    const seriesId = uuid(value['series_id'], 'series_id');
    const appliedRuleId = uuid(value['rule_id'], 'rule_id');
    const currentRuleId = uuid(value['current_rule_id'], 'current_rule_id');
    if (seriesId !== request.seriesId) {
        throw new RecurringRuleRevisionRpcError(
            'Recurring rule-revision series identity did not match the request',
            null,
            true,
        );
    }

    const ruleVersionNo = revision(value['rule_version_no'], 'rule_version_no');
    const appliedRevision = revision(value['applied_revision'], 'applied_revision');
    const currentSeriesRevision = revision(
        value['current_series_revision'],
        'current_series_revision',
    );
    const cutoverAt = cutoverTimestamp(value['cutover_at']);
    const currentState = value['current_state'];
    if (
        ruleVersionNo < 2 ||
        appliedRevision !== request.expectedSeriesRevision + 1 ||
        currentSeriesRevision < appliedRevision ||
        !isSeriesState(currentState) ||
        value['refresh_required'] !== true
    ) {
        throw new RecurringRuleRevisionRpcError(
            'Invalid recurring rule-revision acknowledgement',
            null,
            true,
        );
    }

    if (request.operation === 'revise_fixed') {
        const firstOccurrenceDate = value['first_occurrence_date'];
        if (
            typeof firstOccurrenceDate !== 'string' ||
            !validDate(firstOccurrenceDate) ||
            firstOccurrenceDate !== request.firstOccurrenceDate
        ) {
            throw new RecurringRuleRevisionRpcError(
                'Recurring fixed rule receipt did not match its first occurrence date',
                null,
                true,
            );
        }
        return {
            operation: 'revise',
            seriesId,
            appliedRuleId,
            ruleVersionNo,
            cutoverAt,
            appliedRevision,
            currentRuleId,
            currentSeriesRevision,
            currentState,
            firstOccurrenceDate,
            refreshRequired: true,
        };
    }

    if ('first_occurrence_date' in value) {
        throw new RecurringRuleRevisionRpcError(
            'Completion rule receipt unexpectedly included a first occurrence date',
            null,
            true,
        );
    }
    return {
        operation: 'revise',
        seriesId,
        appliedRuleId,
        ruleVersionNo,
        cutoverAt,
        appliedRevision,
        currentRuleId,
        currentSeriesRevision,
        currentState,
        refreshRequired: true,
    };
}

function toDatabaseRule(request: RecurringRuleRevisionRequest) {
    return {
        mode: request.rule.mode,
        frequency: request.rule.frequency,
        interval: request.rule.interval,
        weekdays: request.rule.weekdays,
        anchor_date: request.rule.anchorDate,
        end_date: request.rule.endDate,
        date_field: request.rule.dateField,
        timezone: request.rule.timeZone,
        unfinished_policy: request.rule.unfinishedPolicy,
    };
}

/** Calls an existing fixed or completion-based rule-revision RPC and validates its receipt. */
export async function reviseRecurringRule(
    client: SupabaseClient,
    request: RecurringRuleRevisionRequest,
): Promise<RecurringRuleRevisionResponse> {
    try {
        const rpcName =
            request.operation === 'revise_fixed'
                ? 'revise_recurring_rule'
                : 'revise_completion_recurring_rule';
        const parameters = {
            p_series_id: request.seriesId,
            p_request_id: request.requestId,
            p_expected_series_revision: request.expectedSeriesRevision,
            ...(request.operation === 'revise_fixed'
                ? { p_first_occurrence_date: request.firstOccurrenceDate }
                : {}),
            p_rule: toDatabaseRule(request),
        };
        const { data, error } = await client.rpc(rpcName, parameters);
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
            throw new RecurringRuleRevisionRpcError(
                `Unable to revise recurring rule: ${error.message}`,
                code,
                !code || !definitiveCodes.has(code),
            );
        }
        return validateResponse(data, request);
    } catch (error: unknown) {
        if (error instanceof RecurringRuleRevisionRpcError) throw error;
        const message =
            error instanceof Error ? error.message : 'The recurring rule-revision request failed';
        throw new RecurringRuleRevisionRpcError(message, null, true);
    }
}
