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

export interface RecurringTaskActionContext {
    readonly series: RecurringSeries;
    readonly currentRule: RecurringRuleVersion;
    readonly originRule: RecurringRuleVersion | null;
}
