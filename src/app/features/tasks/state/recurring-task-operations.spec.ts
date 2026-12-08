import { describe, expect, it, vi } from 'vitest';

import type { RecurrenceAwareWorkingSet } from '@/features/tasks/recurrence/recurrence-read.model';

import {
    RecurringTaskOperations,
    type CoherentRecurringPublication,
    type PendingRecurringRequest,
    type PendingRecurringSeriesStateRequest,
    type RecurringTaskOperationsHost,
} from './recurring-task-operations';

function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (reason: Error) => void;
    const promise = new Promise<T>((yes, no) => {
        resolve = yes;
        reject = no;
    });
    return { promise, resolve, reject };
}

function seriesRequest(
    ownerId = 'owner-a',
    seriesId = 'series-a',
): PendingRecurringSeriesStateRequest {
    return {
        ownerId,
        seriesId,
        requestId: 'request-a',
        expectedSeriesRevision: 4,
        operation: 'pause',
        status: 'unresolved',
        acknowledgedAfterRefreshId: null,
    };
}

function makeHost() {
    let currentGeneration = 1;
    let currentOwnerId: string | null = 'owner-a';
    let latestRefreshId = 10;
    let snapshotOwnerId: string | null = 'owner-a';
    let nextPublicationId = 11;
    const host: RecurringTaskOperationsHost = {
        isCurrentSession: (ownerId, generation) =>
            generation === currentGeneration && ownerId === currentOwnerId,
        latestRefreshRequestId: () => latestRefreshId,
        currentSnapshotOwnerId: () => snapshotOwnerId,
        requireSnapshot: vi.fn(async () => ({}) as RecurrenceAwareWorkingSet),
        reconcileReceipt: vi.fn(
            async (
                ownerId,
                generation,
                _affectedTaskIds,
                _refreshErrorMessage,
                validatePublication,
            ): Promise<CoherentRecurringPublication> => {
                validatePublication?.();
                return {
                    ownerId,
                    sessionGeneration: generation,
                    refreshRequestId: nextPublicationId++,
                };
            },
        ),
        refreshMutationIndicator: vi.fn(),
        setMutationError: vi.fn(),
    };
    return {
        host,
        setSession(ownerId: string | null, generation: number) {
            currentOwnerId = ownerId;
            currentGeneration = generation;
        },
        setNextPublicationId(id: number) {
            nextPublicationId = id;
        },
    };
}

describe('RecurringTaskOperations', () => {
    it('keeps task and series request namespaces separate', () => {
        const { host } = makeHost();
        const operations = new RecurringTaskOperations(host);
        const taskKey = operations.taskRequestKey('owner-a', 'same-id');
        const seriesKey = operations.seriesRequestKey('owner-a', 'same-id');
        const taskRequest = {
            ...seriesRequest(),
            operation: 'convert',
            taskId: 'same-id',
        } as unknown as PendingRecurringRequest;
        const currentSeriesRequest = seriesRequest('owner-a', 'same-id');

        operations.registerRequest(taskKey, undefined, () => taskRequest);
        operations.registerRequest(seriesKey, undefined, () => currentSeriesRequest);

        expect(taskKey).not.toBe(seriesKey);
        expect(operations.pendingRequest(taskKey)).toBe(taskRequest);
        expect(operations.pendingRequest(seriesKey)).toBe(currentSeriesRequest);
    });

    it('coalesces identical active intentions and rejects a conflicting intention', async () => {
        const { host } = makeHost();
        const operations = new RecurringTaskOperations(host);
        operations.resetForSession(1);
        const pending = deferred<void>();
        const execute = vi.fn(() => pending.promise);
        const key = operations.taskRequestKey('owner-a', 'task-a');
        const first = operations.runIntent(key, 'complete', undefined, execute);
        const duplicate = operations.runIntent(key, 'complete', undefined, execute);

        expect(duplicate).toBe(first);
        expect(execute).toHaveBeenCalledTimes(1);
        await expect(
            operations.runIntent(key, 'skip', undefined, execute),
        ).rejects.toThrow('A different recurring operation is already in progress.');

        pending.resolve();
        await first;
    });

    it('preserves the original request object and identity for an explicit retry', async () => {
        const { host } = makeHost();
        const operations = new RecurringTaskOperations(host);
        operations.resetForSession(1);
        const request = seriesRequest();
        const key = operations.seriesRequestKey(request.ownerId, request.seriesId);

        await expect(
            operations.runIntent(key, 'pause', undefined, async () => {
                operations.registerRequest(key, undefined, () => request);
                throw new Error('response lost');
            }),
        ).rejects.toThrow('response lost');

        const replay = vi.fn(async () => {
            expect(operations.pendingRequest(key)).toBe(request);
        });
        await operations.runIntent(key, 'pause', request, replay);
        expect(replay).toHaveBeenCalledOnce();
        expect(operations.pendingRequest(key)).toBe(request);
    });

    it('acquires a series guard before registering an undispatched request', async () => {
        const { host } = makeHost();
        const operations = new RecurringTaskOperations(host);
        operations.resetForSession(1);
        const request = seriesRequest();
        const releaseFirst = operations.acquireSeriesGuard(1, 'owner-a', 'series-a');
        expect(host.refreshMutationIndicator).toHaveBeenCalledOnce();
        const createRequest = vi.fn(() => request);

        await expect(
            operations.runSeriesOperation({
                ownerId: request.ownerId,
                seriesId: request.seriesId,
                operationLabel: 'Pause',
                intent: 'pause',
                createRequest,
                executeRequest: vi.fn(async () => ({ affectedTaskIds: [] })),
                isDefinitiveError: () => false,
            }),
        ).rejects.toThrow('Another recurring operation for this series is in progress.');
        expect(createRequest).not.toHaveBeenCalled();
        expect(
            operations.pendingRequest(operations.seriesRequestKey('owner-a', 'series-a')),
        ).toBeUndefined();
        expect(operations.hasActiveSeriesOperations()).toBe(true);
        expect(host.refreshMutationIndicator).toHaveBeenCalledOnce();

        releaseFirst();
        expect(operations.hasActiveSeriesOperations()).toBe(false);
        expect(host.refreshMutationIndicator).toHaveBeenCalledTimes(2);
        releaseFirst();
        expect(host.refreshMutationIndicator).toHaveBeenCalledTimes(2);
    });

    it('does not let late cleanup release guards or clear in-flight work from a reauthenticated session', async () => {
        const { host, setSession } = makeHost();
        const operations = new RecurringTaskOperations(host);
        operations.resetForSession(1);
        const releaseOld = operations.acquireSeriesGuard(1, 'owner-a', 'series-a');
        const oldPromise = deferred<void>();
        const key = operations.seriesRequestKey('owner-a', 'series-a');
        const oldWork = operations.runIntent(key, 'pause', undefined, () => oldPromise.promise);

        operations.resetForSession(2);
        setSession('owner-a', 2);
        const releaseCurrent = operations.acquireSeriesGuard(2, 'owner-a', 'series-a');
        const currentPromise = deferred<void>();
        const currentExecute = vi.fn(() => currentPromise.promise);
        const currentWork = operations.runIntent(key, 'pause', undefined, currentExecute);

        releaseOld();
        expect(operations.hasActiveSeriesOperations()).toBe(true);
        oldPromise.resolve();
        await oldWork;
        expect(operations.runIntent(key, 'pause', undefined, currentExecute)).toBe(currentWork);
        expect(currentExecute).toHaveBeenCalledOnce();

        releaseCurrent();
        expect(operations.hasActiveSeriesOperations()).toBe(false);
        currentPromise.resolve();
        await currentWork;
    });

    it('retires an acknowledged request only after its operation publishes a later snapshot', async () => {
        const { host } = makeHost();
        const operations = new RecurringTaskOperations(host);
        operations.resetForSession(1);
        const request = operations.registerRequest(
            operations.seriesRequestKey('owner-a', 'series-a'),
            undefined,
            () => seriesRequest(),
        );
        const key = operations.seriesRequestKey('owner-a', 'series-a');
        const acknowledged = operations.acknowledgeRequest(key, request, 1);

        // A refresh outside the operation has no path to retire coordinator-owned requests.
        expect(operations.pendingRequest(key)).toBe(acknowledged);

        await operations.reconcileAndRetire(
            key,
            acknowledged,
            1,
            [],
            'coherent read was not published',
        );
        expect(host.reconcileReceipt).toHaveBeenCalledOnce();
        expect(operations.pendingRequest(key)).toBeUndefined();
    });

    it('retains acknowledgement when the owning publication is superseded or belongs to another session', async () => {
        const { host, setSession, setNextPublicationId } = makeHost();
        const operations = new RecurringTaskOperations(host);
        operations.resetForSession(1);
        const request = operations.registerRequest(
            operations.seriesRequestKey('owner-a', 'series-a'),
            undefined,
            () => seriesRequest(),
        );
        const key = operations.seriesRequestKey('owner-a', 'series-a');
        const acknowledged = operations.acknowledgeRequest(key, request, 1);

        setNextPublicationId(10);
        await expect(
            operations.reconcileAndRetire(key, acknowledged, 1, [], 'refresh not published'),
        ).rejects.toThrow('refresh not published');
        expect(operations.pendingRequest(key)).toBe(acknowledged);

        setNextPublicationId(12);
        setSession('owner-a', 2);
        await expect(
            operations.reconcileAndRetire(key, acknowledged, 1, [], 'refresh not published'),
        ).rejects.toThrow('Mutation cancelled: session changed');
        expect(operations.pendingRequest(key)).toBe(acknowledged);
    });

    it('runs a series request through one guard and retires it after coherent publication', async () => {
        const { host } = makeHost();
        const operations = new RecurringTaskOperations(host);
        operations.resetForSession(1);
        const request = seriesRequest();

        await operations.runSeriesOperation({
            ownerId: request.ownerId,
            seriesId: request.seriesId,
            operationLabel: 'Pause',
            intent: 'pause',
            createRequest: () => request,
            executeRequest: async (registered) => {
                expect(registered).toBe(request);
                return { affectedTaskIds: [] };
            },
            isDefinitiveError: () => false,
            affectedTaskIds: (receipt) => receipt.affectedTaskIds,
        });

        expect(operations.pendingRequest(operations.seriesRequestKey('owner-a', 'series-a'))).toBe(
            undefined,
        );
        expect(operations.hasActiveSeriesOperations()).toBe(false);
        expect(host.refreshMutationIndicator).toHaveBeenCalledTimes(2);
    });
});
