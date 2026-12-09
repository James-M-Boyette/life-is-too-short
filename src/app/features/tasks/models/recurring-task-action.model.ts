import type { RecurringSeries, RecurringRuleVersion } from '../recurrence/recurrence-read.model';
import type { TaskDateField } from './task-schedule.model';
import type { ProjectedOccurrence } from '../recurrence/recurrence-read.model';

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

export type RecurringTaskRecovery =
    | {
          readonly kind: 'task';
          readonly taskId: string;
          readonly operation: RecurringTaskRecoveryOperation;
          readonly status: 'unresolved' | 'acknowledged';
          readonly taskTitle?: string | null;
          readonly seriesTitle?: string | null;
          readonly nominalDate?: string | null;
      }
    | {
          readonly kind: 'materialization';
          readonly seriesId: string;
          readonly ruleId: string;
          readonly slotIndex: number;
          readonly status: 'unresolved' | 'acknowledged';
          readonly seriesTitle?: string | null;
          readonly nominalDate?: string | null;
      }
    | {
          readonly kind: 'series';
          readonly seriesId: string;
          readonly operation: 'state' | 'revision' | 'resume';
          readonly status: 'unresolved' | 'acknowledged';
          readonly seriesTitle?: string | null;
      };

export interface RecurringTaskActionContext {
    readonly series: RecurringSeries;
    readonly currentRule: RecurringRuleVersion;
    readonly originRule: RecurringRuleVersion | null;
}

export type ProjectedOccurrenceAction =
    | 'complete'
    | 'skip'
    | 'edit'
    | 'move-project'
    | 'reschedule';

export interface ProjectedOccurrenceActionRequest {
    readonly projection: ProjectedOccurrence;
    readonly action: ProjectedOccurrenceAction;
    readonly trigger: HTMLButtonElement;
}

export interface ProjectedSeriesActionRequest {
    readonly projection: ProjectedOccurrence;
    readonly action: 'pause' | 'end';
    readonly trigger: HTMLButtonElement;
}

export type RecurringSeriesManagementAction = 'edit' | 'pause' | 'resume' | 'end';

export interface RecurringSeriesManagementRequest {
    readonly seriesId: string;
    readonly action: RecurringSeriesManagementAction;
    readonly trigger: HTMLButtonElement;
}

export interface MaterializedTaskAction {
    readonly requestId: string;
    readonly taskId: string;
    readonly seriesId: string;
    readonly ruleVersionId: string;
    readonly slotIndex: number;
    readonly originalScheduledDate: string;
    readonly sessionGeneration: number;
    readonly route: string;
    readonly action: 'edit' | 'move-project' | 'reschedule';
    readonly dateField: TaskDateField;
}
