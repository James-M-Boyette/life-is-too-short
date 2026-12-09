import type {
    RecurringTaskConversionRequest,
    CanonicalRecurringTaskConversionRule,
} from '@/features/tasks/recurrence/recurrence-conversion.model';
import type {
    RecurringOutcomeOperation,
    RecurringOutcomeRequest,
} from '@/features/tasks/recurrence/recurrence-outcome.model';
import type { RecurringRescheduleRequest } from '@/features/tasks/recurrence/recurrence-reschedule.model';
import type { RecurringRuleRevisionRequest } from '@/features/tasks/recurrence/recurrence-rule-revision.model';
import type { RecurringSeriesResumeRequest } from '@/features/tasks/recurrence/recurrence-series-resume.model';
import type { RecurringSeriesStateRequest } from '@/features/tasks/recurrence/recurrence-series-state.model';
import type { RecurringMaterializationRequest } from '@/features/tasks/recurrence/recurrence-materialization.model';
import type { RecurrenceAwareWorkingSet } from '@/features/tasks/recurrence/recurrence-read.model';

export type RecurringRequestStatus = 'unresolved' | 'acknowledged';

export interface PendingRecurringOutcomeRequest extends RecurringOutcomeRequest {
    readonly ownerId: string;
    readonly seriesId: string;
    readonly operation: RecurringOutcomeOperation;
    readonly status: RecurringRequestStatus;
    readonly acknowledgedAfterRefreshId: number | null;
}

export interface PendingRecurringRescheduleRequest extends RecurringRescheduleRequest {
    readonly ownerId: string;
    readonly seriesId: string;
    readonly operation: 'reschedule';
    readonly status: RecurringRequestStatus;
    readonly acknowledgedAfterRefreshId: number | null;
}

export interface PendingRecurringConversionRequest extends RecurringTaskConversionRequest {
    readonly ownerId: string;
    readonly operation: 'convert';
    readonly rule: CanonicalRecurringTaskConversionRule;
    readonly status: RecurringRequestStatus;
    readonly acknowledgedAfterRefreshId: number | null;
}

export interface PendingRecurringSeriesStateRequest extends RecurringSeriesStateRequest {
    readonly ownerId: string;
    readonly status: RecurringRequestStatus;
    readonly acknowledgedAfterRefreshId: number | null;
}

export type PendingRecurringRuleRevisionRequest = RecurringRuleRevisionRequest & {
    readonly ownerId: string;
    readonly status: RecurringRequestStatus;
    readonly acknowledgedAfterRefreshId: number | null;
};

export type PendingRecurringSeriesResumeRequest = RecurringSeriesResumeRequest & {
    readonly ownerId: string;
    readonly status: RecurringRequestStatus;
    readonly acknowledgedAfterRefreshId: number | null;
};

export interface PendingRecurringMaterializationRequest extends RecurringMaterializationRequest {
    readonly ownerId: string;
    readonly originalScheduledDate: string;
    readonly operation: 'ensure';
    readonly status: RecurringRequestStatus;
    readonly acknowledgedAfterRefreshId: number | null;
}

export type PendingRecurringSeriesOperationRequest =
    | PendingRecurringSeriesStateRequest
    | PendingRecurringRuleRevisionRequest
    | PendingRecurringSeriesResumeRequest
    | PendingRecurringMaterializationRequest;

export type PendingRecurringRequest =
    | PendingRecurringOutcomeRequest
    | PendingRecurringRescheduleRequest
    | PendingRecurringConversionRequest
    | PendingRecurringSeriesOperationRequest;

export interface CoherentRecurringPublication {
    readonly ownerId: string;
    readonly sessionGeneration: number;
    readonly refreshRequestId: number;
}

/**
 * Behavioral access to state that remains owned by TasksStore.
 * This port intentionally exposes no writable signals, task collections, or mutable maps.
 */
export interface RecurringTaskOperationsHost {
    isCurrentSession(ownerId: string, generation: number): boolean;
    latestRefreshRequestId(): number;
    currentSnapshotOwnerId(): string | null;
    requireSnapshot(ownerId: string, generation: number): Promise<RecurrenceAwareWorkingSet>;
    reconcileReceipt(
        ownerId: string,
        generation: number,
        affectedTaskIds: readonly string[],
        refreshErrorMessage: string,
        validatePublication?: () => void,
    ): Promise<CoherentRecurringPublication>;
    refreshMutationIndicator(generation: number): void;
    setMutationError(message: string): void;
}

interface InFlightRecurringOperation {
    readonly intent: string;
    readonly promise: Promise<unknown>;
}

export interface RecurringSeriesOperationSpec<
    TRequest extends PendingRecurringSeriesOperationRequest,
    TReceipt,
> {
    readonly ownerId: string;
    readonly seriesId: string;
    /** A materialized natural slot has its own retry key while sharing the series guard. */
    readonly requestKey?: string;
    readonly operationLabel: string;
    readonly intent: string;
    readonly retryRequest?: TRequest;
    readonly createRequest: (snapshot: RecurrenceAwareWorkingSet, ownerId: string) => TRequest;
    readonly executeRequest: (request: TRequest) => Promise<TReceipt>;
    readonly isDefinitiveError: (error: unknown) => boolean;
    readonly affectedTaskIds?: (receipt: TReceipt) => readonly string[];
    readonly validatePublication?: (receipt: TReceipt) => void;
}

/**
 * Owns only recurrence request identity and series coordination. TasksStore remains the
 * owner of task state, task queues, authentication, snapshots, and successful publication.
 */
export class RecurringTaskOperations {
    private readonly pendingRequests = new Map<string, PendingRecurringRequest>();
    private readonly inFlightOperations = new Map<string, InFlightRecurringOperation>();
    private readonly inFlightSeries = new Map<string, symbol>();
    private sessionGeneration = 0;

    constructor(private readonly host: RecurringTaskOperationsHost) {}

    resetForSession(generation: number): void {
        this.sessionGeneration = generation;
        this.pendingRequests.clear();
        this.inFlightOperations.clear();
        this.inFlightSeries.clear();
    }

    taskRequestKey(ownerId: string, taskId: string): string {
        return `${ownerId}:task:${taskId}`;
    }

    slotRequestKey(ownerId: string, seriesId: string, ruleId: string, slotIndex: number): string {
        return `${ownerId}:slot:${JSON.stringify([seriesId, ruleId, slotIndex])}`;
    }

    seriesRequestKey(ownerId: string, seriesId: string): string {
        return `${ownerId}:series:${seriesId}`;
    }

    hasActiveSeriesOperations(): boolean {
        return this.inFlightSeries.size > 0;
    }

    hasSeriesGuard(generation: number, ownerId: string, seriesId: string): boolean {
        return this.inFlightSeries.has(this.seriesGuardKey(generation, ownerId, seriesId));
    }

    pendingRequest<TRequest extends PendingRecurringRequest>(key: string): TRequest | undefined {
        return this.pendingRequests.get(key) as TRequest | undefined;
    }

    pendingRequestsForOwner(ownerId: string): readonly PendingRecurringRequest[] {
        return [...this.pendingRequests.values()].filter((request) => request.ownerId === ownerId);
    }

    registerRequest<TRequest extends PendingRecurringRequest>(
        key: string,
        request: TRequest | undefined,
        createRequest: () => TRequest,
    ): TRequest {
        if (request) return request;
        const registered = createRequest();
        this.pendingRequests.set(key, registered);
        return registered;
    }

    acknowledgeRequest<TRequest extends PendingRecurringRequest>(
        key: string,
        request: TRequest,
        generation: number,
    ): TRequest {
        if (!this.host.isCurrentSession(request.ownerId, generation)) {
            throw new Error('Mutation cancelled: session changed');
        }
        const acknowledged = {
            ...request,
            status: 'acknowledged' as const,
            acknowledgedAfterRefreshId: this.host.latestRefreshRequestId(),
        } as TRequest;
        this.pendingRequests.set(key, acknowledged);
        return acknowledged;
    }

    discardRequest(key: string, request: PendingRecurringRequest | undefined): void {
        if (request && this.pendingRequests.get(key) === request) {
            this.pendingRequests.delete(key);
        }
    }

    runIntent<T>(
        key: string,
        intent: string,
        retryRequest: PendingRecurringRequest | undefined,
        execute: () => Promise<T>,
        unavailableRetryMessage = 'The recurring request is no longer available to retry.',
        unresolvedMessage = 'An unresolved recurring operation exists; retry it explicitly first.',
        conflictingMessage = 'A different recurring operation is already in progress.',
    ): Promise<T> {
        const pending = this.pendingRequests.get(key);
        const active = this.inFlightOperations.get(key);
        if (active) {
            if (active.intent !== intent) return Promise.reject(new Error(conflictingMessage));
            return active.promise as Promise<T>;
        }
        if (retryRequest && pending !== retryRequest) {
            return Promise.reject(new Error(unavailableRetryMessage));
        }
        if (!retryRequest && pending) return Promise.reject(new Error(unresolvedMessage));

        let execution: Promise<T>;
        try {
            execution = execute();
        } catch (error: unknown) {
            execution = Promise.reject(error);
        }
        this.inFlightOperations.set(key, { intent, promise: execution });
        const clearInFlight = () => {
            if (this.inFlightOperations.get(key)?.promise === execution) {
                this.inFlightOperations.delete(key);
            }
        };
        void execution.then(clearInFlight, clearInFlight);
        return execution;
    }

    acquireSeriesGuard(
        generation: number,
        ownerId: string,
        seriesId: string,
        rejectionMessage = 'Another recurring operation for this series is in progress.',
    ): () => void {
        if (!this.host.isCurrentSession(ownerId, generation)) {
            throw new Error('Mutation cancelled: session changed');
        }
        const key = this.seriesGuardKey(generation, ownerId, seriesId);
        if (this.inFlightSeries.has(key)) throw new Error(rejectionMessage);

        const ownership = Symbol(key);
        this.inFlightSeries.set(key, ownership);
        this.host.refreshMutationIndicator(generation);
        let released = false;
        return () => {
            if (released) return;
            released = true;
            if (this.inFlightSeries.get(key) !== ownership) return;
            this.inFlightSeries.delete(key);
            if (
                generation === this.sessionGeneration &&
                this.host.isCurrentSession(ownerId, generation)
            ) {
                this.host.refreshMutationIndicator(generation);
            }
        };
    }

    async reconcileAndRetire(
        key: string,
        request: PendingRecurringRequest,
        generation: number,
        affectedTaskIds: readonly string[],
        refreshErrorMessage: string,
        validatePublication?: () => void,
    ): Promise<void> {
        const publication = await this.host.reconcileReceipt(
            request.ownerId,
            generation,
            affectedTaskIds,
            refreshErrorMessage,
            validatePublication,
        );
        if (!this.host.isCurrentSession(request.ownerId, generation)) {
            throw new Error('Mutation cancelled: session changed');
        }
        if (
            publication.ownerId !== request.ownerId ||
            publication.sessionGeneration !== generation ||
            (request.status === 'acknowledged' &&
                request.acknowledgedAfterRefreshId !== null &&
                publication.refreshRequestId <= request.acknowledgedAfterRefreshId)
        ) {
            throw new Error(refreshErrorMessage);
        }
        if (!this.retireReconciledRequest(key, request, generation, publication)) {
            throw new Error(refreshErrorMessage);
        }
        if (this.host.currentSnapshotOwnerId() !== request.ownerId) {
            throw new Error(refreshErrorMessage);
        }
    }

    async recoverMutationError(
        error: unknown,
        key: string,
        request: PendingRecurringRequest | undefined,
        ownerId: string,
        generation: number,
        rpcAttempted: boolean,
        rpcAcknowledged: boolean,
        acknowledgedRefreshMessage: string,
        fallbackMessage: string,
        validatePublication?: () => void,
    ): Promise<void> {
        if (!this.host.isCurrentSession(ownerId, generation)) throw error;
        if (!rpcAttempted) throw error;

        let publication: CoherentRecurringPublication | undefined;
        try {
            publication = await this.host.reconcileReceipt(
                ownerId,
                generation,
                [],
                acknowledgedRefreshMessage,
            );
        } catch {
            // Preserve the operation error and its original retry identity.
        }
        if (!this.host.isCurrentSession(ownerId, generation)) throw error;

        let failure = error;
        if (rpcAcknowledged && publication && request) {
            try {
                validatePublication?.();
                if (!this.retireReconciledRequest(key, request, generation, publication)) {
                    throw new Error(acknowledgedRefreshMessage);
                }
                return;
            } catch (validationError) {
                failure = validationError;
            }
        }

        const message =
            rpcAcknowledged && !publication
                ? acknowledgedRefreshMessage
                : failure instanceof Error
                  ? failure.message
                  : fallbackMessage;
        this.host.setMutationError(message);
        throw failure;
    }

    runSeriesOperation<TRequest extends PendingRecurringSeriesOperationRequest, TReceipt>(
        spec: RecurringSeriesOperationSpec<TRequest, TReceipt>,
    ): Promise<TReceipt> {
        const key = spec.requestKey ?? this.seriesRequestKey(spec.ownerId, spec.seriesId);
        return this.runIntent(
            key,
            spec.intent,
            spec.retryRequest,
            () => this.executeSeriesOperation(key, spec),
            'The recurring series request is no longer available to retry.',
            'An unresolved recurring operation exists; retry it explicitly first.',
            'A different recurring operation is already in progress.',
        );
    }

    private async executeSeriesOperation<
        TRequest extends PendingRecurringSeriesOperationRequest,
        TReceipt,
    >(key: string, spec: RecurringSeriesOperationSpec<TRequest, TReceipt>): Promise<TReceipt> {
        const generation = this.sessionGeneration;
        let request: TRequest | undefined = spec.retryRequest;
        let rpcAttempted = false;
        let rpcAcknowledged = false;
        let releaseSeriesGuard: (() => void) | undefined;
        let receipt: TReceipt | undefined;
        const validatePublication = () => {
            if (receipt !== undefined) spec.validatePublication?.(receipt);
        };

        try {
            if (!this.host.isCurrentSession(spec.ownerId, generation)) {
                throw new Error('Mutation cancelled: session changed');
            }
            releaseSeriesGuard = this.acquireSeriesGuard(generation, spec.ownerId, spec.seriesId);
            const snapshot = await this.host.requireSnapshot(spec.ownerId, generation);
            if (!request) {
                request = this.registerRequest(key, undefined, () =>
                    spec.createRequest(snapshot, spec.ownerId),
                );
            }

            rpcAttempted = true;
            try {
                receipt = await spec.executeRequest(request);
                rpcAcknowledged = true;
                request = this.acknowledgeRequest(key, request, generation);
                await this.reconcileAndRetire(
                    key,
                    request,
                    generation,
                    spec.affectedTaskIds?.(receipt) ?? [],
                    `The ${spec.operationLabel} was acknowledged, but its coherent refresh was superseded. Refresh and retry.`,
                    validatePublication,
                );
                return receipt;
            } catch (error: unknown) {
                if (spec.isDefinitiveError(error)) {
                    this.discardRequest(key, request);
                    request = undefined;
                }
                throw error;
            }
        } catch (error: unknown) {
            if (this.host.isCurrentSession(spec.ownerId, generation) && !rpcAttempted) {
                this.host.setMutationError(
                    error instanceof Error
                        ? error.message
                        : `Recurring ${spec.operationLabel} failed`,
                );
            }
            await this.recoverMutationError(
                error,
                key,
                request,
                spec.ownerId,
                generation,
                rpcAttempted,
                rpcAcknowledged,
                `The ${spec.operationLabel} was acknowledged, but no coherent refresh was published. Refresh and retry.`,
                `Recurring ${spec.operationLabel} failed`,
                validatePublication,
            );
            if (rpcAcknowledged && receipt !== undefined) return receipt;
            throw error;
        } finally {
            releaseSeriesGuard?.();
        }
    }

    private retireReconciledRequest(
        key: string,
        request: PendingRecurringRequest,
        generation: number,
        publication: CoherentRecurringPublication,
    ): boolean {
        if (
            !this.host.isCurrentSession(request.ownerId, generation) ||
            publication.ownerId !== request.ownerId ||
            publication.sessionGeneration !== generation ||
            this.host.currentSnapshotOwnerId() !== request.ownerId
        ) {
            return false;
        }
        const current = this.pendingRequests.get(key);
        if (
            current === request &&
            current.status === 'acknowledged' &&
            current.acknowledgedAfterRefreshId !== null &&
            publication.refreshRequestId > current.acknowledgedAfterRefreshId
        ) {
            this.pendingRequests.delete(key);
            return true;
        }
        return false;
    }

    private seriesGuardKey(generation: number, ownerId: string, seriesId: string): string {
        return `${generation}:${ownerId}:${seriesId}`;
    }
}
