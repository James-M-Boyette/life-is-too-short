import type { TaskDateField } from '@/features/tasks/models/task-schedule.model';
import type { IsoWeekday, RecurrenceFrequency } from './recurrence-date.model';

interface RecurringTaskConversionRuleBase {
    readonly frequency: RecurrenceFrequency;
    readonly interval: number;
    readonly anchorDate: string;
    readonly endDate?: string | null;
    readonly dateField: TaskDateField;
    readonly timeZone: string;
}

export interface FixedRecurringTaskConversionRule extends RecurringTaskConversionRuleBase {
    readonly mode: 'fixed';
    readonly weekdays?: readonly IsoWeekday[] | null;
    readonly unfinishedPolicy: 'replace' | 'keep';
}

export interface CompletionRecurringTaskConversionRule extends RecurringTaskConversionRuleBase {
    readonly mode: 'after_completion';
    readonly weekdays?: null;
    readonly unfinishedPolicy?: null;
}

export type RecurringTaskConversionRule =
    | FixedRecurringTaskConversionRule
    | CompletionRecurringTaskConversionRule;

/** Canonical immutable rule parameters retained for exact receipt-first retries. */
export interface CanonicalRecurringTaskConversionRule {
    readonly mode: 'fixed' | 'after_completion';
    readonly frequency: RecurrenceFrequency;
    readonly interval: number;
    readonly weekdays: readonly IsoWeekday[] | null;
    readonly anchorDate: string;
    readonly endDate: string | null;
    readonly dateField: TaskDateField;
    readonly timeZone: string;
    readonly unfinishedPolicy: 'replace' | 'keep' | null;
}

export interface RecurringTaskConversionRequest {
    readonly taskId: string;
    readonly requestId: string;
    /** Preserve the authoritative Data API string exactly, including fractional precision. */
    readonly expectedUpdatedAt: string;
    readonly rule: CanonicalRecurringTaskConversionRule;
}

export interface RecurringTaskConversionResponse {
    readonly taskId: string;
    readonly seriesId: string;
    readonly ruleId: string;
    readonly appliedRevision: number;
    readonly currentSeriesRevision: number;
    readonly currentTaskRevision: number;
    /** Current database token, preserved verbatim from the conversion receipt. */
    readonly currentTaskUpdatedAt: string;
    readonly refreshRequired: true;
}

export class RecurringTaskConversionRpcError extends Error {
    constructor(
        message: string,
        readonly code: string | null,
        readonly outcomeUncertain: boolean,
    ) {
        super(message);
        this.name = 'RecurringTaskConversionRpcError';
    }
}
