import type { CanonicalRecurringTaskConversionRule } from './recurrence-conversion.model';
import type { RecurringSeriesState } from './recurrence-read.model';

export type CanonicalFixedRecurringRule = Omit<
    CanonicalRecurringTaskConversionRule,
    'mode' | 'unfinishedPolicy'
> & {
    readonly mode: 'fixed';
    readonly unfinishedPolicy: 'replace' | 'keep';
};

export type CanonicalCompletionRecurringRule = Omit<
    CanonicalRecurringTaskConversionRule,
    'mode' | 'unfinishedPolicy'
> & {
    readonly mode: 'after_completion';
    readonly unfinishedPolicy: null;
};

interface RecurringRuleRevisionRequestBase {
    readonly seriesId: string;
    readonly requestId: string;
    readonly expectedSeriesRevision: number;
}

export interface FixedRecurringRuleRevisionRequest extends RecurringRuleRevisionRequestBase {
    readonly operation: 'revise_fixed';
    readonly firstOccurrenceDate: string;
    readonly rule: CanonicalFixedRecurringRule;
}

export interface CompletionRecurringRuleRevisionRequest extends RecurringRuleRevisionRequestBase {
    readonly operation: 'revise_completion';
    readonly rule: CanonicalCompletionRecurringRule;
}

export type RecurringRuleRevisionRequest =
    | FixedRecurringRuleRevisionRequest
    | CompletionRecurringRuleRevisionRequest;

interface RecurringRuleRevisionResponseBase {
    readonly operation: 'revise';
    readonly seriesId: string;
    /** Immutable rule created by the original request; may no longer be current on replay. */
    readonly appliedRuleId: string;
    readonly ruleVersionNo: number;
    readonly cutoverAt: string;
    readonly appliedRevision: number;
    readonly currentRuleId: string;
    readonly currentSeriesRevision: number;
    readonly currentState: RecurringSeriesState;
    readonly refreshRequired: true;
}

export interface FixedRecurringRuleRevisionResponse extends RecurringRuleRevisionResponseBase {
    readonly firstOccurrenceDate: string;
}

export interface CompletionRecurringRuleRevisionResponse extends RecurringRuleRevisionResponseBase {
    readonly firstOccurrenceDate?: never;
}

export type RecurringRuleRevisionResponse =
    | FixedRecurringRuleRevisionResponse
    | CompletionRecurringRuleRevisionResponse;

export class RecurringRuleRevisionRpcError extends Error {
    constructor(
        message: string,
        readonly code: string | null,
        /** True when the server may have committed before the response was lost or malformed. */
        readonly outcomeUncertain: boolean,
    ) {
        super(message);
        this.name = 'RecurringRuleRevisionRpcError';
    }
}
