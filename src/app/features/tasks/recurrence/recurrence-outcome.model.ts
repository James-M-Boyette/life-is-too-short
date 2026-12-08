export type RecurringOutcomeOperation = 'complete' | 'skip' | 'restore';

export interface RecurringOutcomeRequest {
    readonly taskId: string;
    readonly requestId: string;
    readonly expectedTaskRevision: number;
    readonly expectedSeriesRevision: number;
}

export interface RecurringOutcomeResponse {
    readonly operation: RecurringOutcomeOperation;
    readonly taskId: string;
    readonly seriesId: string;
    readonly affectedTaskIds: readonly string[];
    readonly appliedRevision: number;
    readonly currentTaskRevision: number;
    readonly currentSeriesRevision: number;
    readonly refreshRequired: true;
}

export class RecurringOutcomeRpcError extends Error {
    constructor(
        message: string,
        readonly code: string | null,
        /** True when the server may have committed before the response was lost or malformed. */
        readonly outcomeUncertain: boolean,
    ) {
        super(message);
        this.name = 'RecurringOutcomeRpcError';
    }
}
