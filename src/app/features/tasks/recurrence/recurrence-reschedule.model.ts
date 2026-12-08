import type { RecurringOutcomeRequest } from './recurrence-outcome.model';
import type { TaskDateField } from '@/features/tasks/models/task-schedule.model';

export interface RecurringRescheduleRequest extends RecurringOutcomeRequest {
    readonly field: TaskDateField;
    readonly date: string | null;
    readonly keepOutstanding: boolean;
    readonly ruleId: string;
}

export interface RecurringRescheduleResponse {
    readonly taskId: string;
    readonly seriesId: string;
    readonly ruleId: string;
    readonly affectedTaskIds: readonly [string];
    readonly appliedRevision: number;
    readonly currentTaskRevision: number;
    readonly currentSeriesRevision: number;
    readonly refreshRequired: true;
}

export class RecurringRescheduleRpcError extends Error {
    constructor(
        message: string,
        readonly code: string | null,
        readonly outcomeUncertain: boolean,
    ) {
        super(message);
        this.name = 'RecurringRescheduleRpcError';
    }
}

export class RecurringRescheduleKeepConfirmationRequiredError extends RecurringRescheduleRpcError {
    constructor(
        readonly field: RecurringRescheduleRequest['field'],
        readonly date: string | null,
    ) {
        super(
            'This date may let the occurrence expire. Confirm that it should remain outstanding.',
            '22023',
            false,
        );
        this.name = 'RecurringRescheduleKeepConfirmationRequiredError';
    }
}
