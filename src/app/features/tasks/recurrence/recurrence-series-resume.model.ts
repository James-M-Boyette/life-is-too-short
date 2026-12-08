import type {
    CanonicalCompletionRecurringRule,
    CanonicalFixedRecurringRule,
} from './recurrence-rule-revision.model';
import type { CompletionRecurringTaskConversionRule } from './recurrence-conversion.model';
import type { RecurringSeriesState } from './recurrence-read.model';

interface RecurringSeriesResumeRequestBase {
    readonly seriesId: string;
    readonly requestId: string;
    readonly expectedSeriesRevision: number;
}

export interface FixedRecurringSeriesResumeRequest extends RecurringSeriesResumeRequestBase {
    readonly operation: 'resume_fixed';
    readonly firstOccurrenceDate: string;
    readonly rule: CanonicalFixedRecurringRule;
}

export interface RetainCompletionHeadIntent {
    readonly kind: 'retain_head';
    readonly expectedHeadId: string;
    readonly restartDate?: never;
    readonly rule: CompletionRecurringTaskConversionRule;
}

export interface RestartCompletionHeadlessIntent {
    readonly kind: 'restart_headless';
    readonly expectedHeadId?: never;
    readonly restartDate: string;
    readonly rule: CompletionRecurringTaskConversionRule;
}

export type CompletionRecurringSeriesResumeIntent =
    | RetainCompletionHeadIntent
    | RestartCompletionHeadlessIntent;

interface CompletionRecurringSeriesResumeRequestBase extends RecurringSeriesResumeRequestBase {
    readonly operation: 'resume_completion';
    readonly rule: CanonicalCompletionRecurringRule;
}

export interface RetainCompletionRecurringSeriesResumeRequest extends CompletionRecurringSeriesResumeRequestBase {
    readonly kind: 'retain_head';
    readonly expectedHeadId: string;
    readonly restartDate: null;
}

export interface RestartCompletionRecurringSeriesResumeRequest extends CompletionRecurringSeriesResumeRequestBase {
    readonly kind: 'restart_headless';
    readonly expectedHeadId: null;
    readonly restartDate: string;
}

export type CompletionRecurringSeriesResumeRequest =
    | RetainCompletionRecurringSeriesResumeRequest
    | RestartCompletionRecurringSeriesResumeRequest;

export type RecurringSeriesResumeRequest =
    | FixedRecurringSeriesResumeRequest
    | CompletionRecurringSeriesResumeRequest;

interface RecurringSeriesResumeResponseBase {
    readonly operation: 'resume';
    readonly seriesId: string;
    readonly appliedRuleId: string;
    readonly ruleVersionNo: number;
    readonly appliedRevision: number;
    readonly currentRuleId: string;
    readonly currentSeriesRevision: number;
    readonly currentState: RecurringSeriesState;
    readonly refreshRequired: true;
}

export interface FixedRecurringSeriesResumeResponse extends RecurringSeriesResumeResponseBase {
    readonly cutoverAt: string;
    readonly firstOccurrenceDate: string;
}

export interface CompletionRecurringSeriesResumeResponse extends RecurringSeriesResumeResponseBase {
    readonly activationAt: string;
    readonly mode: 'after_completion';
    readonly appliedHeadId: string;
    readonly retainedHead: boolean;
    readonly createdTaskId: string | null;
    readonly affectedTaskIds: readonly string[];
    readonly currentAdvancingTaskId: string | null;
}

export type RecurringSeriesResumeResponse =
    | FixedRecurringSeriesResumeResponse
    | CompletionRecurringSeriesResumeResponse;

export class RecurringSeriesResumeRpcError extends Error {
    constructor(
        message: string,
        readonly code: string | null,
        readonly outcomeUncertain: boolean,
    ) {
        super(message);
        this.name = 'RecurringSeriesResumeRpcError';
    }
}
