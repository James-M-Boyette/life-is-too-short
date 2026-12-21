import type { SupabaseClient } from '@supabase/supabase-js';

import type { IsoWeekday } from './recurrence-date.model';
import {
    RecurringTaskConversionRpcError,
    type CanonicalRecurringTaskConversionRule,
    type RecurringTaskConversionRequest,
    type RecurringTaskConversionResponse,
    type RecurringTaskConversionRule,
} from './recurrence-conversion.model';

type Row = Record<string, unknown>;

function isObject(value: unknown): value is Row {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validDate(value: unknown): value is string {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const parsed = new Date(`${value}T00:00:00.000Z`);
    return Number.isFinite(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === value;
}

function validWeekday(value: unknown): value is IsoWeekday {
    return Number.isInteger(value) && typeof value === 'number' && value >= 1 && value <= 7;
}

function isoWeekday(date: string): IsoWeekday {
    const weekday = new Date(`${date}T00:00:00.000Z`).getUTCDay();
    return (weekday === 0 ? 7 : weekday) as IsoWeekday;
}

/** Validates shared rule structure and snapshots the exact canonical rule for a revision. */
export function canonicalizeRecurringTaskRuleDefinition(
    input: RecurringTaskConversionRule,
): CanonicalRecurringTaskConversionRule {
    if (!input || typeof input !== 'object') {
        throw new Error('A recurrence rule is required');
    }
    const allowedFields = new Set([
        'mode',
        'frequency',
        'interval',
        'weekdays',
        'anchorDate',
        'endDate',
        'dateField',
        'timeZone',
        'unfinishedPolicy',
    ]);
    if (Object.keys(input).some((field) => !allowedFields.has(field))) {
        throw new Error('The recurrence rule contains an unsupported field');
    }
    if (!['fixed', 'after_completion'].includes(input.mode)) {
        throw new Error('Invalid recurrence mode');
    }
    if (!['day', 'week', 'month', 'year'].includes(input.frequency)) {
        throw new Error('Invalid recurrence frequency');
    }
    if (
        !Number.isSafeInteger(input.interval) ||
        input.interval < 1 ||
        input.interval > 2147483647
    ) {
        throw new Error('Recurrence interval must be a positive PostgreSQL integer');
    }
    if (!validDate(input.anchorDate)) throw new Error('Recurrence anchor must be a valid date');
    const endDate = input.endDate ?? null;
    if (endDate !== null && (!validDate(endDate) || endDate < input.anchorDate)) {
        throw new Error('Recurrence end date must be a valid date on or after the anchor');
    }
    if (input.dateField !== 'planned_date' && input.dateField !== 'due_date') {
        throw new Error('Recurrence date field must be Planned or Due');
    }
    if (typeof input.timeZone !== 'string' || input.timeZone.length === 0) {
        throw new Error('A recurrence timezone is required');
    }
    try {
        new Intl.DateTimeFormat('en-US', { timeZone: input.timeZone });
    } catch {
        throw new Error('Invalid recurrence timezone');
    }

    const providedWeekdays = input.weekdays ?? null;
    let weekdays: readonly IsoWeekday[] | null = null;
    if (providedWeekdays !== null) {
        if (
            input.mode !== 'fixed' ||
            input.frequency !== 'week' ||
            !Array.isArray(providedWeekdays) ||
            providedWeekdays.length < 1 ||
            providedWeekdays.length > 7 ||
            providedWeekdays.some((day) => !validWeekday(day)) ||
            new Set(providedWeekdays).size !== providedWeekdays.length
        ) {
            throw new Error('Selected weekdays require unique fixed weekly recurrence days');
        }
        weekdays = Object.freeze([...providedWeekdays].sort((left, right) => left - right));
    }

    const unfinishedPolicy = input.mode === 'fixed' ? input.unfinishedPolicy : null;
    if (
        (input.mode === 'fixed' && unfinishedPolicy !== 'replace' && unfinishedPolicy !== 'keep') ||
        (input.mode === 'after_completion' && input.unfinishedPolicy != null)
    ) {
        throw new Error('Invalid unfinished occurrence policy');
    }

    return Object.freeze({
        mode: input.mode,
        frequency: input.frequency,
        interval: input.interval,
        weekdays,
        anchorDate: input.anchorDate,
        endDate,
        dateField: input.dateField,
        timeZone: input.timeZone,
        unfinishedPolicy,
    });
}

/** Conversion anchors identify the initial occurrence, so weekly anchors must be selected. */
export function canonicalizeRecurringTaskConversionRule(
    input: RecurringTaskConversionRule,
): CanonicalRecurringTaskConversionRule {
    const rule = canonicalizeRecurringTaskRuleDefinition(input);
    if (
        rule.mode === 'fixed' &&
        rule.weekdays !== null &&
        !rule.weekdays.includes(isoWeekday(rule.anchorDate))
    ) {
        throw new Error('The recurrence anchor must match a selected weekday');
    }
    return rule;
}

function uuid(value: unknown, field: string): string {
    if (typeof value !== 'string' || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(value)) {
        throw new RecurringTaskConversionRpcError(
            `Malformed recurring conversion response: ${field}`,
            null,
            true,
        );
    }
    return value;
}

function revision(value: unknown, field: string): number {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
        throw new RecurringTaskConversionRpcError(
            `Malformed recurring conversion response: ${field}`,
            null,
            true,
        );
    }
    return value;
}

function updatedAt(value: unknown): string {
    const date = typeof value === 'string' ? value.slice(0, 10) : '';
    const time = typeof value === 'string' ? value.slice(11, 19) : '';
    const [hours, minutes, seconds] = time.split(':').map(Number);
    if (
        typeof value !== 'string' ||
        !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})$/i.test(value) ||
        !validDate(date) ||
        hours > 23 ||
        minutes > 59 ||
        seconds > 59 ||
        !Number.isFinite(Date.parse(value))
    ) {
        throw new RecurringTaskConversionRpcError(
            'Malformed recurring conversion response: current_task_updated_at',
            null,
            true,
        );
    }
    return value;
}

function validateResponse(
    value: unknown,
    request: RecurringTaskConversionRequest,
): RecurringTaskConversionResponse {
    if (!isObject(value)) {
        throw new RecurringTaskConversionRpcError(
            'Malformed recurring conversion response',
            null,
            true,
        );
    }
    const taskId = uuid(value['task_id'], 'task_id');
    const seriesId = uuid(value['series_id'], 'series_id');
    const ruleId = uuid(value['rule_id'], 'rule_id');
    if (taskId !== request.taskId) {
        throw new RecurringTaskConversionRpcError(
            'Recurring conversion task identity did not match the request',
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
    const currentTaskUpdatedAt = updatedAt(value['current_task_updated_at']);
    if (
        appliedRevision !== 1 ||
        currentSeriesRevision < appliedRevision ||
        currentTaskRevision < appliedRevision ||
        value['refresh_required'] !== true
    ) {
        throw new RecurringTaskConversionRpcError(
            'Invalid recurring conversion revision acknowledgement',
            null,
            true,
        );
    }
    return {
        taskId,
        seriesId,
        ruleId,
        appliedRevision,
        currentSeriesRevision,
        currentTaskRevision,
        currentTaskUpdatedAt,
        refreshRequired: true,
    };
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

/** Converts one ordinary task using the existing owner-authorized RPC and validates its receipt. */
export async function convertTaskToRecurring(
    client: SupabaseClient,
    request: RecurringTaskConversionRequest,
): Promise<RecurringTaskConversionResponse> {
    try {
        const { data, error } = await client.rpc('convert_task_to_recurring', {
            p_task_id: request.taskId,
            p_request_id: request.requestId,
            p_expected_updated_at: request.expectedUpdatedAt,
            p_rule: toDatabaseRule(request.rule),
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
            if (
                code === '55000' &&
                error.message.includes('New recurring-task conversions are temporarily disabled')
            ) {
                throw new RecurringTaskConversionRpcError(
                    'New recurring-task conversions are temporarily paused. Existing recurring tasks remain available.',
                    code,
                    false,
                );
            }
            throw new RecurringTaskConversionRpcError(
                `Unable to convert task to recurring: ${error.message}`,
                code,
                !code || !definitiveCodes.has(code),
            );
        }
        return validateResponse(data, request);
    } catch (error: unknown) {
        if (error instanceof RecurringTaskConversionRpcError) throw error;
        const message =
            error instanceof Error ? error.message : 'The recurring conversion request failed';
        throw new RecurringTaskConversionRpcError(message, null, true);
    }
}
