import type { RecurringSeriesState } from './recurrence-read.model';

export type RecurringSeriesStateOperation = 'pause' | 'end';

export interface RecurringSeriesStateRequest {
    readonly seriesId: string;
    readonly requestId: string;
    readonly expectedSeriesRevision: number;
    readonly operation: RecurringSeriesStateOperation;
}

export interface RecurringSeriesStateResponse {
    readonly operation: RecurringSeriesStateOperation;
    readonly seriesId: string;
    readonly currentRuleId: string;
    readonly appliedRevision: number;
    readonly currentSeriesRevision: number;
    readonly currentState: RecurringSeriesState;
    readonly refreshRequired: true;
}

export class RecurringSeriesStateRpcError extends Error {
    constructor(
        message: string,
        readonly code: string | null,
        /** True when the server may have committed before the response was lost or malformed. */
        readonly outcomeUncertain: boolean,
    ) {
        super(message);
        this.name = 'RecurringSeriesStateRpcError';
    }
}
