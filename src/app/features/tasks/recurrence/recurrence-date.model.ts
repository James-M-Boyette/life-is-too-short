import type { TaskDateField } from '@/features/tasks/models/task-schedule.model';

export type RecurrenceFrequency = 'day' | 'week' | 'month' | 'year';
export type IsoWeekday = 1 | 2 | 3 | 4 | 5 | 6 | 7;

interface RecurrenceDateRuleBase {
    readonly seriesId: string;
    readonly ruleVersionId: string;
    readonly dateField: TaskDateField;
    readonly timeZone: string;
    readonly anchorDate: string;
    readonly endDate?: string | null;
    readonly frequency: RecurrenceFrequency;
    readonly interval: number;
}

export interface FixedRecurrenceDateRule extends RecurrenceDateRuleBase {
    readonly mode: 'fixed';
    readonly unfinishedPolicy: 'replace' | 'keep';
    readonly weekdays?: readonly IsoWeekday[];
}

export interface CompletionRecurrenceDateRule extends RecurrenceDateRuleBase {
    readonly mode: 'after_completion';
    readonly unfinishedPolicy?: never;
    readonly weekdays?: never;
}

export type RecurrenceDateRule = FixedRecurrenceDateRule | CompletionRecurrenceDateRule;

/** A date in a specific zone, not a JavaScript-local midnight or a resolved instant. */
export interface RecurrenceDateBoundary {
    readonly date: string;
    readonly timeZone: string;
}

export interface RecurrenceDateSlot {
    readonly seriesId: string;
    readonly ruleVersionId: string;
    readonly slotIndex: number;
    readonly slotKey: string;
    readonly dateField: TaskDateField;
    readonly originalScheduledDate: string;
    readonly availableOn: RecurrenceDateBoundary;
    readonly expiresOn: RecurrenceDateBoundary | null;
}

export interface CompletionDateSlot extends RecurrenceDateSlot {
    readonly calendarAnchorDate: string;
}

export type CompletionDateEvent =
    | { readonly kind: 'completed'; readonly completedAt: string }
    | {
          readonly kind: 'skipped';
          readonly expectedDate: string;
          readonly calendarAnchorDate: string;
      };

export interface RecurrenceDateWindow {
    readonly fromDate: string;
    readonly throughDate: string;
    readonly limit: number;
}

export interface RecurrenceDatePage {
    readonly slots: readonly RecurrenceDateSlot[];
    readonly nextIndex: number | null;
    readonly hasMore: boolean;
}
