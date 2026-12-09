import type { RecurrenceOutcome } from './recurrence-read.model';

export type RecurringMaterializationResolution = 'created' | 'existing_slot';

export interface RecurringMaterializationRequest {
    readonly seriesId: string;
    readonly ruleId: string;
    readonly slotIndex: number;
    readonly requestId: string;
    readonly expectedSeriesRevision: number;
}

export interface RecurringMaterializationResponse {
    readonly operation: 'ensure';
    readonly seriesId: string;
    readonly ruleId: string;
    readonly slotIndex: number;
    readonly taskId: string;
    readonly affectedTaskIds: readonly [string];
    readonly resolution: RecurringMaterializationResolution;
    readonly receiptReplayed: boolean;
    readonly appliedRevision: number;
    readonly currentSeriesRevision: number;
    readonly currentTaskRevision: number;
    readonly currentOutcome: RecurrenceOutcome;
    readonly refreshRequired: true;
}

export interface RecurringMaterializationResult {
    /** Canonical database identity, usable by later occurrence APIs. */
    readonly taskId: string;
    readonly slotKey: string;
    readonly receipt: RecurringMaterializationResponse;
    /** A coherent post-receipt snapshot was accepted; this does not imply the row is present. */
    readonly published: true;
    /** True only when the accepted snapshot contains a pending persisted occurrence. */
    readonly actionable: boolean;
}

export class RecurringMaterializationRpcError extends Error {
    constructor(
        message: string,
        readonly code: string | null,
        /** True when the RPC may have committed before its response was lost or malformed. */
        readonly outcomeUncertain: boolean,
    ) {
        super(message);
        this.name = 'RecurringMaterializationRpcError';
    }
}
