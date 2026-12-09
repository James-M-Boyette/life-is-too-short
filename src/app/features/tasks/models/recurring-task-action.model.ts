import type { RecurringSeries, RecurringRuleVersion } from '../recurrence/recurrence-read.model';

export type RecurringTaskAction =
    | 'skip'
    | 'edit-repetition'
    | 'pause'
    | 'resume'
    | 'end'
    | 'retry-series';

export interface RecurringTaskActionRequest {
    readonly action: RecurringTaskAction;
    readonly taskId: string;
    readonly seriesId: string;
    readonly trigger: HTMLButtonElement;
}

export interface RecurringSeriesDraftBaseline {
    readonly seriesId: string;
    readonly ownerId: string;
    readonly currentRuleId: string;
    readonly state: RecurringSeries['state'];
    readonly mode: RecurringSeries['mode'];
    readonly advancingTaskId: string | null;
    readonly requireSameHead: boolean;
}

export type RecurringTaskRecoveryOperation =
    | 'complete'
    | 'skip'
    | 'restore'
    | 'reschedule'
    | 'convert';

export interface RecurringTaskRecovery {
    readonly taskId: string;
    readonly operation: RecurringTaskRecoveryOperation;
    readonly status: 'unresolved' | 'acknowledged';
}

export interface RecurringTaskActionContext {
    readonly series: RecurringSeries;
    readonly currentRule: RecurringRuleVersion;
    readonly originRule: RecurringRuleVersion | null;
}
