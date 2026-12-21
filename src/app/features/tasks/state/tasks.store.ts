import { DOCUMENT } from '@angular/common';
import { Injectable, computed, effect, inject, signal } from '@angular/core';

import type { RealtimeChannel } from '@supabase/supabase-js';

import type { TaskContent } from '../models/task-content.model';
import type { TaskPlanningPlacement } from '@/features/tasks/models/task-schedule-drop.model';
import type { TaskDateField } from '@/features/tasks/models/task-schedule.model';
import type { Task } from '@/features/tasks/models/tasks.model';
import type { TaskPriority } from '@/features/tasks/models/task-priority.model';
import {
    readTaskPrioritySettings,
    saveTaskPrioritySettings as persistTaskPrioritySettings,
    type TaskPriorityDefinitionUpdate,
} from './task-priority.queries';
import type {
    RecurringSeriesDraftBaseline,
    RecurringTaskRecovery,
} from '@/features/tasks/models/recurring-task-action.model';
import type { RecurrenceAwareWorkingSet } from '@/features/tasks/recurrence/recurrence-read.model';
import type { ProjectedOccurrence } from '@/features/tasks/recurrence/recurrence-read.model';
import {
    RecurringMaterializationRpcError,
    type RecurringMaterializationResult,
    type RecurringMaterializationResponse,
} from '@/features/tasks/recurrence/recurrence-materialization.model';
import { ensureRecurringOccurrence } from '@/features/tasks/recurrence/recurrence-materialization.queries';
import { getRecurrenceSlotKey } from '@/features/tasks/recurrence/recurrence-date.util';
import { readRecurrenceAwareSnapshot } from '@/features/tasks/recurrence/recurrence-read.queries';
import {
    evaluateFixedOccurrenceProjections,
    type FixedProjectionEvaluation,
} from '@/features/tasks/recurrence/recurrence-projection.util';
import type {
    RecurringSeries,
    RecurringTask,
} from '@/features/tasks/recurrence/recurrence-read.model';
import {
    RecurringTaskConversionRpcError,
    type CanonicalRecurringTaskConversionRule,
    type CompletionRecurringTaskConversionRule,
    type FixedRecurringTaskConversionRule,
    type RecurringTaskConversionResponse,
    type RecurringTaskConversionRule,
} from '@/features/tasks/recurrence/recurrence-conversion.model';
import {
    canonicalizeRecurringTaskConversionRule,
    canonicalizeRecurringTaskRuleDefinition,
    convertTaskToRecurring,
} from '@/features/tasks/recurrence/recurrence-conversion.queries';
import {
    RecurringOutcomeRpcError,
    type RecurringOutcomeOperation,
} from '@/features/tasks/recurrence/recurrence-outcome.model';
import { applyRecurringOutcome } from '@/features/tasks/recurrence/recurrence-outcome.queries';
import {
    RecurringRescheduleRpcError,
    type RecurringRescheduleRequest,
} from '@/features/tasks/recurrence/recurrence-reschedule.model';
import { rescheduleRecurringOccurrence } from '@/features/tasks/recurrence/recurrence-reschedule.queries';
import {
    RecurringSeriesStateRpcError,
    type RecurringSeriesStateOperation,
} from '@/features/tasks/recurrence/recurrence-series-state.model';
import { applyRecurringSeriesState } from '@/features/tasks/recurrence/recurrence-series-state.queries';
import {
    RecurringRuleRevisionRpcError,
    type CanonicalCompletionRecurringRule,
    type CanonicalFixedRecurringRule,
} from '@/features/tasks/recurrence/recurrence-rule-revision.model';
import { reviseRecurringRule } from '@/features/tasks/recurrence/recurrence-rule-revision.queries';
import {
    RecurringSeriesResumeRpcError,
    type CompletionRecurringSeriesResumeIntent,
    type RecurringSeriesResumeResponse,
} from '@/features/tasks/recurrence/recurrence-series-resume.model';
import {
    resumeCompletionRecurringSeries,
    resumeRecurringSeries,
} from '@/features/tasks/recurrence/recurrence-series-resume.queries';
import {
    calculateTaskPosition,
    getFirstTaskPosition,
    getNextTaskPosition,
    getTaskPlanningContext,
    type TaskOrderField,
} from '@/features/tasks/utils/task-ordering.util';
import { AuthStore } from '@/shared/supabase/auth.store';
import { SUPABASE_CLIENT } from '@/shared/supabase/supabase.client';
import { addLocalDays, getLocalDateString } from '@/shared/utils/date.util';

import { TASK_SYNC_CONFIG } from './task-sync.config';
import {
    RecurringTaskOperations,
    type CoherentRecurringPublication,
    type PendingRecurringConversionRequest,
    type PendingRecurringMaterializationRequest,
    type PendingRecurringOutcomeRequest,
    type PendingRecurringRescheduleRequest,
    type PendingRecurringRuleRevisionRequest,
    type PendingRecurringSeriesOperationRequest,
    type PendingRecurringSeriesResumeRequest,
    type PendingRecurringSeriesStateRequest,
} from './recurring-task-operations';

/** ToDo:
    [] Split repository/data-access concerns from application state
*/

type AddTaskInput = {
    title: string;
    description: string | null;
    projectId: string | null;
    plannedDate?: string | null;
};

type RecurringOutcomeIntent = 'complete' | 'restore' | 'skip';

interface RecurringOutcomeContext {
    readonly task: RecurringTask;
    readonly series: RecurringSeries;
}

interface RecurringRescheduleContext extends RecurringOutcomeContext {
    readonly rule: RecurrenceAwareWorkingSet['rules'][number];
}

interface RecurrenceSlotIdentity {
    readonly seriesId: string;
    readonly ruleVersionId: string;
    readonly slotIndex: number;
    readonly slotKey: string;
    readonly originalScheduledDate: string;
}

@Injectable({ providedIn: 'root' })
export class TasksStore {
    readonly tasks = signal<Task[]>([]); // What Tasks are currently available?
    readonly priorities = signal<TaskPriority[]>([]);
    readonly prioritiesAvailable = signal(false);
    readonly prioritiesLoading = signal(false);
    readonly prioritiesError = signal<string | null>(null);
    readonly autoAssignDefaultPriority = signal(true);
    readonly prioritySettingsRevision = signal<number | null>(null);
    readonly prioritySettingsSaving = signal(false);
    readonly prioritySettingsError = signal<string | null>(null);
    private readonly recurrenceServerSnapshotState = signal<RecurrenceAwareWorkingSet | null>(null);
    /** Immutable server response; `tasks` may additionally contain newer local optimistic overlays. */
    readonly recurrenceServerSnapshot = this.recurrenceServerSnapshotState.asReadonly();
    private readonly recurrenceProjectionReferenceInstantState = signal<string | null>(null);
    private readonly recurrenceProjectionStatusState = signal<
        'disabled' | 'loading' | 'ready' | 'unavailable'
    >('disabled');
    private readonly supabase = inject(SUPABASE_CLIENT);
    readonly loading = signal(false); // Are we fetching them?
    readonly creating = signal(false); // Are we in the process of creating a new task (showing the form)?
    readonly mutating = signal(false); // Are we performing a mutation (add, update, delete) on the server?
    private readonly pendingTaskIds = new Set<string>();
    private readonly pendingCreations = new Map<string, Promise<void>>();
    private readonly taskMutationQueues = new Map<string, Promise<void>>();
    private readonly recurringOperations: RecurringTaskOperations;
    private readonly tasksNeedingReconciliation = new Set<string>();
    private readonly taskRevisions = new Map<string, number>();
    private sessionGeneration = 0;
    private latestRefreshRequest = 0;
    private readonly recurringManagementCursorState = signal<string | null>(null);
    /** Identity of the last fully applied snapshot, used to retire acknowledged requests safely. */
    private latestPublishedSnapshot: CoherentRecurringPublication | null = null;
    readonly error = signal<string | null>(null); // Did fetching or mutating fail?

    readonly realtimeConnected = signal(false);
    readonly syncError = signal<string | null>(null);
    readonly lastSyncedAt = signal<number | null>(null);
    readonly lastInvalidationAt = signal<number | null>(null);
    private readonly syncConfig = inject(TASK_SYNC_CONFIG);
    private readonly document = inject(DOCUMENT);
    /** Null means recurrence reads are disabled or no current coherent read is available. */
    readonly fixedOccurrenceProjections = computed<FixedProjectionEvaluation | null>(() => {
        const snapshot = this.recurrenceServerSnapshotState();
        const referenceInstant = this.recurrenceProjectionReferenceInstantState();
        if (
            !snapshot ||
            !referenceInstant ||
            !this.syncConfig.recurrenceReadEnabled ||
            this.syncConfig.mode !== 'api-only' ||
            snapshot.ownerId !== this.auth.userId()
        ) {
            return null;
        }
        const firstVisibleDate = getLocalDateString(new Date(referenceInstant));
        return evaluateFixedOccurrenceProjections(
            snapshot,
            referenceInstant,
            addLocalDays(firstVisibleDate, 2),
        );
    });
    readonly fixedOccurrenceProjectionStatus = computed(() => {
        const state = this.recurrenceProjectionStatusState();
        if (state !== 'ready') return state;
        return this.fixedOccurrenceProjections()?.status === 'unavailable' ? 'unavailable' : state;
    });
    private wakeSync: (() => void) | null = null;
    private syncConnectionFailed = false;
    private backgroundAbort: AbortController | null = null;
    private prioritiesAbort: AbortController | null = null;

    private channel: RealtimeChannel | null = null;

    private refreshMutationIndicator(generation: number): void {
        if (generation !== this.sessionGeneration) return;
        this.mutating.set(
            this.taskMutationQueues.size > 0 ||
                this.recurringOperations.hasActiveSeriesOperations(),
        );
    }

    private isCurrentSession(ownerId: string, generation: number): boolean {
        return generation === this.sessionGeneration && this.auth.userId() === ownerId;
    }

    private async runMutation<T>(
        taskId: string,
        fn: (isCurrentSession: () => boolean) => Promise<T>,
    ): Promise<T> {
        // Capture the session when the mutation is requested.
        const generationAtStart = this.sessionGeneration;

        const isCurrentSession = () => generationAtStart === this.sessionGeneration;

        const previous =
            this.taskMutationQueues.get(taskId) ??
            this.pendingCreations.get(taskId) ??
            Promise.resolve();

        const operation = previous
            .catch(() => undefined)
            .then(async () => {
                // A queued operation must not start after logout
                // or an account switch.
                if (!isCurrentSession()) {
                    throw new Error('Mutation cancelled: session changed');
                }

                this.error.set(null);
                this.markTaskChanged(taskId);

                try {
                    return await fn(isCurrentSession);
                } finally {
                    // A refresh started during this mutation must also see its
                    // settlement (confirmed save or rollback) as a newer revision.
                    // Retain revisions for deleted rows as refresh tombstones.
                    if (isCurrentSession()) this.markTaskChanged(taskId);
                }
            });

        const settled = operation.then(
            () => undefined,
            () => undefined,
        );

        this.taskMutationQueues.set(taskId, settled);
        this.pendingTaskIds.add(taskId);
        this.refreshMutationIndicator(generationAtStart);

        try {
            return await operation;
        } catch (error: unknown) {
            // Only the session that initiated this request
            // may update the shared error signal.
            if (isCurrentSession()) {
                this.error.set(error instanceof Error ? error.message : 'Failed to update task');
            }

            throw error;
        } finally {
            if (this.taskMutationQueues.get(taskId) === settled) {
                this.taskMutationQueues.delete(taskId);
                this.pendingTaskIds.delete(taskId);

                if (isCurrentSession() && this.tasksNeedingReconciliation.delete(taskId)) {
                    try {
                        await this.reconcileTask(taskId);
                    } catch (error) {
                        console.error('Failed to reconcile task after Realtime update:', error);
                    }
                }
            }

            if (isCurrentSession()) {
                this.refreshMutationIndicator(generationAtStart);
                this.wakeSync?.();
            }
        }
    }

    constructor(private readonly auth: AuthStore) {
        this.recurringOperations = new RecurringTaskOperations({
            isCurrentSession: (ownerId, generation) => this.isCurrentSession(ownerId, generation),
            latestRefreshRequestId: () => this.latestRefreshRequest,
            currentSnapshotOwnerId: () => this.recurrenceServerSnapshot()?.ownerId ?? null,
            requireSnapshot: (ownerId, generation) =>
                this.requireRecurringMutationSnapshot(
                    ownerId,
                    () => generation === this.sessionGeneration,
                    () => this.isCurrentSession(ownerId, generation),
                ),
            reconcileReceipt: (
                ownerId,
                generation,
                affectedTaskIds,
                refreshErrorMessage,
                validate,
            ) =>
                this.publishRecurringReceipt(
                    ownerId,
                    generation,
                    affectedTaskIds,
                    refreshErrorMessage,
                    validate,
                ),
            refreshMutationIndicator: (generation) => this.refreshMutationIndicator(generation),
            setMutationError: (message) => this.error.set(message),
        });

        // Baseline refresh + realtime subscription lifecycle
        effect((onCleanup) => {
            const userId = this.auth.userId();
            // Same-owner session replacement must invalidate pending writes too. Routine
            // TOKEN_REFRESHED and same-session visibility SIGNED_IN do not change this value.
            const authSessionGeneration = this.auth.sessionGeneration?.() ?? 0;
            void authSessionGeneration;

            // Invalidate requests started under the previous session.
            this.sessionGeneration++;
            this.prioritiesAbort?.abort();
            this.prioritiesAbort = null;
            this.recurringManagementCursorState.set(null);
            this.recurringOperations.resetForSession(this.sessionGeneration);

            this.taskMutationQueues.clear();
            this.pendingTaskIds.clear();
            this.pendingCreations.clear();
            this.tasksNeedingReconciliation.clear();
            this.taskRevisions.clear();

            this.mutating.set(false);
            this.creating.set(false);
            this.loading.set(false);
            this.error.set(null);
            this.syncError.set(null);
            this.syncConnectionFailed = false;
            this.lastSyncedAt.set(null);
            this.lastInvalidationAt.set(null);
            this.realtimeConnected.set(false);

            // Always tear down prior subscription when user changes/logs out
            this.teardownRealtime();

            // Clear account-owned rows on logout and direct account switches.
            this.tasks.set([]);
            this.priorities.set([]);
            this.prioritiesAvailable.set(false);
            this.prioritiesLoading.set(!!userId);
            this.prioritiesError.set(null);
            this.autoAssignDefaultPriority.set(true);
            this.prioritySettingsRevision.set(null);
            this.prioritySettingsSaving.set(false);
            this.prioritySettingsError.set(null);
            this.recurrenceServerSnapshotState.set(null);
            this.recurrenceProjectionReferenceInstantState.set(null);
            this.recurrenceProjectionStatusState.set(
                this.syncConfig.recurrenceReadEnabled &&
                    this.syncConfig.mode === 'api-only' &&
                    userId
                    ? 'loading'
                    : 'disabled',
            );
            this.latestPublishedSnapshot = null;
            // If no user, mark realtime as disconnected
            if (!userId) {
                this.prioritiesLoading.set(false);
                this.realtimeConnected.set(false);
                return;
            }

            if (this.syncConfig.recurrenceReadEnabled && this.syncConfig.mode !== 'api-only') {
                this.error.set('Recurring task integration requires API-only synchronization.');
                return;
            }

            if (this.syncConfig.mode !== 'postgres-changes') {
                const cleanup = this.startInvalidationSync(userId);
                onCleanup(cleanup);
                // Prompt initial UI load; the joined channel still requires catch-up.
                void this.refreshTasks().catch(() => undefined);
                void this.loadTaskPriorities(userId, this.sessionGeneration);
                return;
            }

            // Load current state once
            void this.refreshTasks().catch(() => {
                // refreshTasks() has already recorded the error in this.error.
            });
            void this.loadTaskPriorities(userId, this.sessionGeneration);

            // Start realtime subscription scoped to this user
            // Capture the session that owns this subscription.
            const generationAtStart = this.sessionGeneration;

            const isCurrentSession = () =>
                generationAtStart === this.sessionGeneration && this.auth.userId() === userId;

            // Start Realtime for the authenticated user.
            this.channel = this.supabase
                .channel(`tasks:${userId}`)
                .on(
                    'postgres_changes',
                    {
                        event: '*',
                        schema: 'public',
                        table: 'tasks',
                        filter: `user_id=eq.${userId}`,
                    },
                    (payload) => {
                        if (!isCurrentSession()) {
                            return;
                        }

                        this.onTasksChange(payload);
                    },
                )
                .subscribe((status, error) => {
                    if (!isCurrentSession()) {
                        return;
                    }

                    this.realtimeConnected.set(status === 'SUBSCRIBED');
                });

            onCleanup(() => this.teardownRealtime());
        });
    }

    private teardownRealtime() {
        if (this.channel) {
            void this.supabase.removeChannel(this.channel).catch(() => undefined);
            this.channel = null;
        }
    }

    private async loadTaskPriorities(ownerId: string, generation: number): Promise<void> {
        const controller = new AbortController();
        this.prioritiesAbort = controller;
        this.prioritiesLoading.set(true);
        try {
            const settings = await readTaskPrioritySettings(
                this.supabase,
                ownerId,
                controller.signal,
            );
            if (!this.isCurrentSession(ownerId, generation)) return;
            this.priorities.set([...settings.priorities]);
            this.prioritiesAvailable.set(true);
            this.autoAssignDefaultPriority.set(settings.autoAssignDefaultPriority);
            this.prioritySettingsRevision.set(settings.revision);
            this.prioritiesError.set(null);
            this.prioritySettingsError.set(null);
        } catch (error: unknown) {
            if (!this.isCurrentSession(ownerId, generation) || controller.signal.aborted) return;
            // An uninstalled additive schema is a supported task-only state.
            if (
                error instanceof Error &&
                !error.message.includes('not available until migration')
            ) {
                this.prioritiesError.set('Task priorities could not be loaded.');
            }
            this.priorities.set([]);
            this.prioritiesAvailable.set(false);
            this.prioritySettingsRevision.set(null);
        } finally {
            if (this.isCurrentSession(ownerId, generation)) this.prioritiesLoading.set(false);
        }
    }

    async retryTaskPriorities(): Promise<void> {
        const ownerId = this.auth.userId();
        if (!ownerId || this.prioritiesLoading()) return;
        const generation = this.sessionGeneration;
        this.prioritiesError.set(null);
        this.prioritiesLoading.set(true);
        await this.loadTaskPriorities(ownerId, generation);
    }

    async savePrioritySettings(
        priorities: readonly TaskPriorityDefinitionUpdate[],
        autoAssignDefaultPriority: boolean,
        expectedRevision = this.prioritySettingsRevision(),
    ): Promise<void> {
        const ownerId = this.auth.userId();
        const generation = this.sessionGeneration;
        const currentRevision = this.prioritySettingsRevision();
        if (!ownerId || !this.prioritiesAvailable() || expectedRevision === null) {
            throw new Error(
                'Priority customization is unavailable until its database migration is installed.',
            );
        }
        if (expectedRevision !== currentRevision) {
            const message =
                'Priority settings changed while you were editing. Reload the latest settings before saving again.';
            if (this.isCurrentSession(ownerId, generation)) this.prioritySettingsError.set(message);
            throw new Error(message);
        }
        if (this.prioritySettingsSaving()) {
            throw new Error('Task-priority settings are already being saved.');
        }

        this.prioritySettingsSaving.set(true);
        this.prioritySettingsError.set(null);
        try {
            const receipt = await persistTaskPrioritySettings(
                this.supabase,
                ownerId,
                priorities,
                autoAssignDefaultPriority,
                expectedRevision,
            );
            if (!this.isCurrentSession(ownerId, generation)) return;
            this.priorities.set([...receipt.priorities]);
            this.autoAssignDefaultPriority.set(receipt.autoAssignDefaultPriority);
            this.prioritySettingsRevision.set(receipt.revision);
        } catch (error: unknown) {
            if (!this.isCurrentSession(ownerId, generation)) return;
            this.prioritySettingsError.set(
                error instanceof Error
                    ? error.message
                    : 'Task-priority settings could not be saved.',
            );
            throw error;
        } finally {
            if (this.isCurrentSession(ownerId, generation)) this.prioritySettingsSaving.set(false);
        }
    }

    private startInvalidationSync(userId: string): () => void {
        const generation = this.sessionGeneration;
        let disposed = false;
        const current = () =>
            !disposed && generation === this.sessionGeneration && this.auth.userId() === userId;
        const view = this.document.defaultView;
        const available = () =>
            view?.navigator.onLine !== false && this.document.visibilityState !== 'hidden';
        let dirty = 0,
            completed = 0,
            running = false,
            protectedGeneration = 0;
        let firstDirtyAt: number | null = null;
        let attempts = 0,
            retryAt = 0;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const clearTimer = () => {
            clearTimeout(timer);
            timer = undefined;
        };
        const schedule = (immediate = false) => {
            if (
                !current() ||
                running ||
                !available() ||
                this.loading() ||
                dirty === completed ||
                attempts > 3
            )
                return;
            if (dirty <= protectedGeneration && this.pendingTaskIds.size > 0) return;
            clearTimer();
            const now = Date.now();
            firstDirtyAt ??= now;
            const delay = immediate ? 0 : Math.max(0, Math.min(150, firstDirtyAt + 1000 - now));
            timer = setTimeout(
                () => {
                    timer = undefined;
                    void run();
                },
                Math.max(delay, retryAt - now),
            );
        };
        const invalidate = (immediate = false, resetRetries = false) => {
            if (!current()) return;
            dirty++;
            if (resetRetries) {
                attempts = 0;
                retryAt = 0;
            }
            schedule(immediate);
        };
        const run = async () => {
            if (!current() || running || !available() || this.loading()) return;
            if (dirty <= protectedGeneration && this.pendingTaskIds.size > 0) return;
            running = true;
            const target = dirty;
            firstDirtyAt = null;
            const controller = new AbortController();
            this.backgroundAbort = controller;
            const snapshot = this.refreshSnapshot(true, controller.signal);
            const request = this.latestRefreshRequest;
            try {
                const result = await this.withSnapshotDeadline(
                    snapshot,
                    controller,
                    'Task synchronization timed out',
                );
                if (!current()) return;
                if (result.applied) {
                    attempts = 0;
                    retryAt = 0;
                    protectedGeneration = result.protected ? target : 0;
                    if (!result.protected) completed = target;
                }
            } catch (error) {
                if (!current()) return;
                if (request !== this.latestRefreshRequest) return;
                if (controller.signal.aborted && request === this.latestRefreshRequest) {
                    this.syncError.set(
                        `${error instanceof Error ? error.message : 'Task synchronization cancelled'}. Refresh the task list to retry.`,
                    );
                }
                attempts++;
                retryAt = Date.now() + ([1000, 5000, 15000][attempts - 1] ?? 15000);
            } finally {
                if (this.backgroundAbort === controller) this.backgroundAbort = null;
                running = false;
                if (current()) schedule();
            }
        };
        const wake = () => schedule();
        this.wakeSync = wake;
        const resume = () => {
            if (available()) invalidate(true, true);
            else clearTimer();
        };
        view?.addEventListener('online', resume);
        view?.addEventListener('offline', resume);
        view?.addEventListener('pageshow', resume);
        this.document.addEventListener('visibilitychange', resume);
        // The SDK alone owns channel reconnect/rejoin. Every successful join
        // triggers a read, including joins following a missed-event window.
        if (this.syncConfig.mode === 'broadcast') {
            this.channel = this.supabase
                .channel(`task-invalidation:${userId}`, { config: { private: true } })
                .on('broadcast', { event: 'tasks_changed_v1' }, (message) => {
                    if (!current() || message?.['payload']?.v !== 1) return;
                    this.lastInvalidationAt.set(Date.now());
                    invalidate();
                })
                .subscribe((status) => {
                    if (!current()) return;
                    this.realtimeConnected.set(status === 'SUBSCRIBED');
                    if (status === 'SUBSCRIBED') {
                        this.syncConnectionFailed = false;
                        invalidate(true, true);
                    } else if (
                        status === 'CHANNEL_ERROR' ||
                        status === 'TIMED_OUT' ||
                        status === 'CLOSED'
                    ) {
                        this.syncConnectionFailed = true;
                        this.syncError.set(
                            'Live task connection unavailable. Refresh the task list to catch up.',
                        );
                    }
                });
        }
        // Best-effort notifications can be lost even while the socket is joined.
        // This modest safety read is paused when hidden/offline; it is not a
        // second websocket reconnect loop or a claim of durable replay.
        const safety =
            this.syncConfig.safetyRefreshMs > 0
                ? setInterval(() => {
                      if (available()) invalidate(false, true);
                  }, this.syncConfig.safetyRefreshMs)
                : undefined;
        return () => {
            disposed = true;
            this.backgroundAbort?.abort(new Error('Task synchronization session ended'));
            clearTimer();
            clearInterval(safety);
            view?.removeEventListener('online', resume);
            view?.removeEventListener('offline', resume);
            view?.removeEventListener('pageshow', resume);
            this.document.removeEventListener('visibilitychange', resume);
            if (this.wakeSync === wake) this.wakeSync = null;
            this.teardownRealtime();
        };
    }

    // Payload typing is annoyingly loose in supabase-js; we’re keeping it safe for now ...
    private onTasksChange(payload: any) {
        const eventType: string = payload.eventType;

        if (eventType === 'INSERT' || eventType === 'UPDATE') {
            const row = payload.new as Task;
            // The HTTP response confirms this creation echo, including defaults.
            // UPDATE events still use deferred reconciliation for newer server edits.
            if (eventType === 'INSERT' && this.pendingCreations.has(row.id)) return;
            this.upsertFromRealtime(row);
            return;
        }

        if (eventType === 'DELETE') {
            const oldRow = payload.old as Task;
            if (oldRow?.id) this.removeFromRealtime(oldRow.id);
        }
    }

    private markTaskChanged(taskId: string): void {
        const currentRevision = this.taskRevisions.get(taskId) ?? 0;
        this.taskRevisions.set(taskId, currentRevision + 1);
    }

    private upsertFromRealtime(row: Task): void {
        // Record that we've observed another Realtime event.
        this.markTaskChanged(row.id);

        // Protect optimistic mutations from incoming updates.
        if (this.pendingTaskIds.has(row.id)) {
            this.tasksNeedingReconciliation.add(row.id);
            return;
        }

        this.tasks.update((tasks) =>
            this.sortDesc([row, ...tasks.filter((task) => task.id !== row.id)]),
        );
    }

    private removeFromRealtime(id: string): void {
        this.markTaskChanged(id);

        this.tasks.update((tasks) => tasks.filter((task) => task.id !== id));
    }

    private sortDesc(list: Task[]) {
        // Defensive normalization for refresh, creation, and Realtime entry points.
        return [...new Map(list.map((task) => [task.id, task])).values()].sort(
            (a, b) => b.created_at.localeCompare(a.created_at) || a.id.localeCompare(b.id),
        );
    }

    async refreshTasks(): Promise<boolean> {
        return this.refreshTasksAtManagementCursor(this.recurringManagementCursorState());
    }

    recurringManagementPageCursor(): string | null {
        return this.recurringManagementCursorState();
    }

    async refreshRecurringManagementPage(after: string | null): Promise<boolean> {
        if (!this.syncConfig.recurrenceReadEnabled || this.syncConfig.mode !== 'api-only') {
            throw new Error('Recurring series management requires the API-only recurrence reader.');
        }
        return this.refreshTasksAtManagementCursor(after);
    }

    private async refreshTasksAtManagementCursor(after: string | null): Promise<boolean> {
        this.backgroundAbort?.abort(new Error('Task synchronization superseded by manual refresh'));
        const generation = this.sessionGeneration;
        const userId = this.auth.userId();
        const controller = new AbortController();
        const timeoutMessage = 'Task refresh timed out. Check your connection and try again.';
        const snapshot = this.refreshSnapshot(false, controller.signal, after);
        const request = this.latestRefreshRequest;
        try {
            const result = await this.withSnapshotDeadline(snapshot, controller, timeoutMessage);
            return result.applied;
        } catch (error: unknown) {
            // A timed-out transport may never run refreshSnapshot's finally block.
            if (
                controller.signal.aborted &&
                request === this.latestRefreshRequest &&
                generation === this.sessionGeneration &&
                userId === this.auth.userId()
            ) {
                this.error.set(timeoutMessage);
                this.loading.set(false);
                if (this.syncConfig.recurrenceReadEnabled)
                    this.recurrenceProjectionStatusState.set('unavailable');
                this.wakeSync?.();
            }
            throw error;
        }
    }

    private async withSnapshotDeadline<T>(
        snapshot: Promise<T>,
        controller: AbortController,
        message: string,
    ): Promise<T> {
        // Bound the complete snapshot even if the transport ignores cancellation.
        const { signal } = controller;
        const deadline = setTimeout(() => controller.abort(new Error(message)), 30_000);
        let rejectAbort!: () => void;
        const aborted = new Promise<never>((_, reject) => {
            rejectAbort = () => reject(signal.reason);
            if (signal.aborted) rejectAbort();
            else signal.addEventListener('abort', rejectAbort, { once: true });
        });
        try {
            return await Promise.race([snapshot, aborted]);
        } finally {
            clearTimeout(deadline);
            signal.removeEventListener('abort', rejectAbort);
        }
    }

    private async refreshSnapshot(
        background: boolean,
        signal: AbortSignal,
        managementAfter: string | null = this.recurringManagementCursorState(),
    ): Promise<{ applied: boolean; protected: boolean }> {
        const generationAtStart = this.sessionGeneration;
        const userIdAtStart = this.auth.userId();
        const requestId = ++this.latestRefreshRequest;
        // Latest-started refresh owns all refresh state. Check auth directly
        // as well, covering a switch before the constructor effect runs.
        const ownsRefresh = () =>
            generationAtStart === this.sessionGeneration &&
            userIdAtStart === this.auth.userId() &&
            requestId === this.latestRefreshRequest &&
            !signal.aborted;

        // Snapshot the revisions when this particular query starts.
        const revisionsAtStart = new Map(this.taskRevisions);

        if (!background) {
            this.loading.set(true);
            this.error.set(null);
        }
        if (this.syncConfig.recurrenceReadEnabled) {
            this.recurrenceProjectionStatusState.set('loading');
            this.recurrenceProjectionReferenceInstantState.set(null);
        }

        try {
            const fetchedTasks: Task[] = [];
            let recurrenceSnapshot: RecurrenceAwareWorkingSet | null = null;
            let projectionReferenceInstant: string | null = null;
            if (this.syncConfig.recurrenceReadEnabled) {
                if (this.syncConfig.mode !== 'api-only') {
                    throw new Error(
                        'Recurring task integration requires API-only synchronization.',
                    );
                }
                if (!userIdAtStart) throw new Error('An authenticated owner ID is required');
                const projectionReference = new Date();
                projectionReferenceInstant = projectionReference.toISOString();
                const fromDate = getLocalDateString(projectionReference);
                // Never keep an old projection set actionable while a new
                // coherent snapshot is pending, fails, or gets superseded.
                this.recurrenceProjectionReferenceInstantState.set(null);
                recurrenceSnapshot = await readRecurrenceAwareSnapshot(
                    this.supabase,
                    userIdAtStart,
                    {
                        projectionHorizon: { fromDate, throughDate: addLocalDays(fromDate, 89) },
                        managementAfter,
                        signal,
                    },
                );
                if (!ownsRefresh()) return { applied: false, protected: false };
                fetchedTasks.push(...recurrenceSnapshot.tasks);
            } else {
                let cursor: string | undefined;
                // ID is unique and is not changed by normal task mutations. Offset
                // pagination can skip rows when an earlier row is deleted mid-fetch.
                // Keep presentation ordering in sortDesc(), separate from retrieval.
                while (ownsRefresh()) {
                    let query = this.supabase
                        .from('tasks')
                        .select('*')
                        .order('id', { ascending: true });
                    if (cursor !== undefined) query = query.gt('id', cursor);
                    const { data, error } = await query.abortSignal(signal).limit(500);
                    if (error) throw error;
                    if (!ownsRefresh()) return { applied: false, protected: false };
                    if (!Array.isArray(data))
                        throw new Error('Incomplete task snapshot: invalid page');
                    // An API response cap can be below the requested limit. Only
                    // an empty page establishes completion of this legacy read.
                    if (data.length === 0) break;
                    for (const task of data as Task[]) {
                        if (
                            typeof task?.id !== 'string' ||
                            !task.id ||
                            (cursor !== undefined && task.id <= cursor) ||
                            (userIdAtStart !== null && task.user_id !== userIdAtStart)
                        ) {
                            throw new Error(
                                'Incomplete task snapshot: invalid ownership or ID order',
                            );
                        }
                        cursor = task.id;
                        fetchedTasks.push(task);
                    }
                }
            }
            if (!ownsRefresh()) return { applied: false, protected: false };

            let protectedTasks = this.pendingTaskIds.size > 0;
            this.tasks.update((currentTasks) => {
                const currentById = new Map(currentTasks.map((task) => [task.id, task]));

                const merged = new Map<string, Task>();

                for (const fetched of fetchedTasks) {
                    const previousRevision = revisionsAtStart.get(fetched.id) ?? 0;

                    const currentRevision = this.taskRevisions.get(fetched.id) ?? 0;

                    const changedDuringRefresh = previousRevision !== currentRevision;

                    const isPending = this.pendingTaskIds.has(fetched.id);

                    if (changedDuringRefresh || isPending) {
                        protectedTasks = true;
                        // A newer change occurred. Keep its current state,
                        // or leave it deleted if no current row exists.
                        const current = currentById.get(fetched.id);

                        if (current) {
                            merged.set(fetched.id, current);
                        }

                        continue;
                    }

                    merged.set(fetched.id, fetched);
                }

                // Preserve tasks added or modified locally after the
                // refresh started, even if they weren't in its response.
                for (const current of currentTasks) {
                    if (merged.has(current.id)) continue;

                    const changedDuringRefresh =
                        (this.taskRevisions.get(current.id) ?? 0) !==
                        (revisionsAtStart.get(current.id) ?? 0);

                    if (changedDuringRefresh || this.pendingTaskIds.has(current.id)) {
                        protectedTasks = true;
                        merged.set(current.id, current);
                    }
                }

                return this.sortDesc([...merged.values()]);
            });
            this.recurrenceServerSnapshotState.set(recurrenceSnapshot);
            if (recurrenceSnapshot) this.recurringManagementCursorState.set(managementAfter);
            this.recurrenceProjectionReferenceInstantState.set(
                recurrenceSnapshot ? projectionReferenceInstant : null,
            );
            this.recurrenceProjectionStatusState.set(recurrenceSnapshot ? 'ready' : 'disabled');
            this.latestPublishedSnapshot = userIdAtStart
                ? {
                      ownerId: userIdAtStart,
                      sessionGeneration: generationAtStart,
                      refreshRequestId: requestId,
                  }
                : null;
            this.syncError.set(
                this.syncConnectionFailed
                    ? 'Live task connection unavailable. Refresh the task list to catch up.'
                    : null,
            );
            if (!protectedTasks) this.lastSyncedAt.set(Date.now());
            return { applied: true, protected: protectedTasks };
        } catch (error: unknown) {
            if (ownsRefresh()) {
                if (this.syncConfig.recurrenceReadEnabled)
                    this.recurrenceProjectionStatusState.set('unavailable');
                const message = error instanceof Error ? error.message : 'Failed to load tasks';
                if (background)
                    this.syncError.set(
                        `Task synchronization failed: ${message}. Refresh the task list to retry.`,
                    );
                else this.error.set(message);
            }
            // Supersession suppresses store writes, not rejection to the caller.
            throw error;
        } finally {
            if (!background && ownsRefresh()) this.loading.set(false);
            if (
                !background &&
                !signal.aborted &&
                generationAtStart === this.sessionGeneration &&
                userIdAtStart === this.auth.userId()
            )
                this.wakeSync?.();
        }
    }

    async addTask(input: AddTaskInput) {
        const userId = this.auth.userId();

        if (!userId) throw new Error(`✋⛔ User not authenticated`);

        const generationAtStart = this.sessionGeneration;

        const isCurrentSession = () =>
            generationAtStart === this.sessionGeneration && this.auth.userId() === userId;

        const existingTasks = this.tasks().filter((task) => task.user_id === userId);

        // Find tasks belonging to the same project.
        // null represents Inbox.
        const projectTasks = existingTasks.filter((task) => task.project_id === input.projectId);

        const projectPosition = getFirstTaskPosition(projectTasks, 'project_position');

        const plannedDate = input.plannedDate ?? null;
        const defaultPriorityId = this.autoAssignDefaultPriority()
            ? (this.priorities().find((priority) => priority.is_default)?.id ?? null)
            : null;

        const destinationTask = {
            planned_date: plannedDate,
            due_date: null,
        } as Task;

        const destinationContext = getTaskPlanningContext(destinationTask);

        const destinationTasks = existingTasks.filter(
            (task) => getTaskPlanningContext(task) === destinationContext,
        );

        const plannedPosition = getFirstTaskPosition(destinationTasks, 'planned_position');

        this.error.set(null);
        this.creating.set(true);

        const taskId = crypto.randomUUID();
        let finishCreation!: () => void;
        const creationSettled = new Promise<void>((resolve) => {
            finishCreation = resolve;
        });
        this.pendingCreations.set(taskId, creationSettled);

        const optimistic: Task = {
            id: taskId,
            user_id: userId,
            project_id: input.projectId,

            title: input.title,
            is_done: false,
            completed_at: null,

            description: input.description,

            planned_date: plannedDate,
            due_date: null,
            due_at: null,

            project_position: projectPosition,
            planned_position: plannedPosition,

            status: 'todo',
            priority_id: defaultPriorityId,

            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
        };

        // Use the same identity for optimistic state, INSERT, and Realtime.
        // Mutations targeting this row wait for creation through the existing queue.
        this.pendingTaskIds.add(taskId);
        this.markTaskChanged(taskId);

        this.tasks.update((prev) => [optimistic, ...prev.filter((task) => task.id !== taskId)]);

        try {
            const { data, error } = await this.supabase
                .from('tasks')
                .insert({
                    id: taskId,
                    user_id: userId,
                    title: input.title,
                    description: input.description,
                    project_id: input.projectId,
                    planned_date: plannedDate,
                    project_position: projectPosition,
                    planned_position: plannedPosition,
                })
                .select('*')
                .single();

            if (error) {
                throw error;
            }

            if (!isCurrentSession()) {
                return;
            }

            const saved = data as Task;
            if (saved.id !== taskId || saved.user_id !== userId) {
                throw new Error('Created task identity does not match the request');
            }
            this.tasks.update((prev) =>
                this.sortDesc([saved, ...prev.filter((task) => task.id !== taskId)]),
            );
        } catch (e: unknown) {
            if (isCurrentSession()) {
                // Remove the failed optimistic task.
                this.tasks.update((prev) => prev.filter((task) => task.id !== taskId));

                this.error.set(e instanceof Error ? e.message : 'Failed to create task');
            }

            throw e;
        } finally {
            if (isCurrentSession()) {
                // Preserve a confirmed insert or rollback against overlapping refreshes.
                this.markTaskChanged(taskId);
                this.pendingCreations.delete(taskId);
                this.creating.set(this.pendingCreations.size > 0);
                // A queued mutation owns pending/reconciliation state until it settles.
                if (!this.taskMutationQueues.has(taskId)) {
                    this.pendingTaskIds.delete(taskId);
                    if (this.tasksNeedingReconciliation.delete(taskId)) {
                        try {
                            await this.reconcileTask(taskId);
                        } catch (error) {
                            console.error('Failed to reconcile task after creation:', error);
                        }
                    }
                }
            }
            finishCreation();
            if (isCurrentSession()) this.wakeSync?.();
        }
    }

    async setTaskPriority(taskId: string, priorityId: string | null): Promise<void> {
        if (!this.prioritiesAvailable()) throw new Error('Task priorities are not available.');
        if (
            priorityId !== null &&
            !this.priorities().some(
                (priority) => priority.id === priorityId && !priority.archived_at,
            )
        ) {
            throw new Error('Choose an available task priority.');
        }
        await this.runMutation(taskId, async (isCurrentSession) => {
            const task = this.tasks().find((current) => current.id === taskId);
            if (!task) throw new Error('Task no longer exists');
            if (task.user_id !== this.auth.userId()) throw new Error('Task ownership changed');
            const previousPriorityId = task.priority_id ?? null;
            if (previousPriorityId === priorityId) return;
            this.tasks.update((tasks) =>
                tasks.map((current) =>
                    current.id === taskId ? { ...current, priority_id: priorityId } : current,
                ),
            );
            try {
                const { data, error } = await this.supabase
                    .from('tasks')
                    .update({ priority_id: priorityId })
                    .eq('id', task.id)
                    .eq('user_id', task.user_id)
                    .select('*')
                    .single();
                if (error) throw error;
                if (!isCurrentSession()) return;
                if (data.id !== task.id || data.user_id !== task.user_id)
                    throw new Error('Updated task identity does not match the request');
                this.tasks.update((tasks) =>
                    tasks.map((current) =>
                        current.id === taskId ? ({ ...current, ...data } as Task) : current,
                    ),
                );
            } catch (error) {
                if (isCurrentSession())
                    this.tasks.update((tasks) =>
                        tasks.map((current) =>
                            current.id === taskId
                                ? { ...current, priority_id: previousPriorityId }
                                : current,
                        ),
                    );
                throw error;
            }
        });
    }

    async updateContent(task: Task, content: TaskContent): Promise<void> {
        const title = content.title.trim();
        if (!title) throw new Error('A task title is required');
        const source = content.description ?? '';
        const description = source.trim() ? source : null;

        await this.runMutation(task.id, async (isCurrentSession) => {
            const currentTask = this.tasks().find((current) => current.id === task.id);
            if (!currentTask) throw new Error('Task no longer exists');
            if (currentTask.user_id !== task.user_id) throw new Error('Task ownership changed');
            if (currentTask.title === title && currentTask.description === description) return;
            const previous = { title: currentTask.title, description: currentTask.description };
            const next = { title, description };
            this.tasks.update((tasks) =>
                tasks.map((current) =>
                    current.id === task.id ? { ...current, ...next } : current,
                ),
            );
            try {
                const { data, error } = await this.supabase
                    .from('tasks')
                    .update(next)
                    .eq('id', currentTask.id)
                    .eq('user_id', currentTask.user_id)
                    .select('title, description')
                    .single();
                if (error) throw error;
                if (!isCurrentSession()) return;
                // Merge only content fields; unrelated local state may have changed during the request.
                this.tasks.update((tasks) =>
                    tasks.map((current) =>
                        current.id === task.id
                            ? { ...current, title: data.title, description: data.description }
                            : current,
                    ),
                );
            } catch (error) {
                if (isCurrentSession()) {
                    this.tasks.update((tasks) =>
                        tasks.map((current) =>
                            current.id === task.id ? { ...current, ...previous } : current,
                        ),
                    );
                }
                throw error;
            }
        });
    }

    async updateTitle(task: Task, title: string): Promise<void> {
        const nextTitle = title.trim();

        if (!nextTitle) {
            return;
        }

        await this.runMutation(task.id, async (isCurrentSession) => {
            // Read the latest state when this queued operation begins,
            // rather than using the snapshot supplied by the component.
            const currentTask = this.tasks().find((current) => current.id === task.id);

            if (!currentTask) {
                throw new Error('Task no longer exists');
            }

            if (currentTask.title === nextTitle) {
                return;
            }

            const previousTitle = currentTask.title;

            // Change only the properties owned by this mutation.
            this.tasks.update((tasks) =>
                tasks.map((current) =>
                    current.id === task.id
                        ? {
                              ...current,
                              title: nextTitle,
                          }
                        : current,
                ),
            );

            try {
                const { data, error } = await this.supabase
                    .from('tasks')
                    .update({ title: nextTitle })
                    .eq('id', task.id)
                    .eq('user_id', task.user_id)
                    .select('*')
                    .single();

                if (error) {
                    throw error;
                }

                // This request may have completed after an account switch.
                if (!isCurrentSession()) {
                    return;
                }

                // Only apply the response if its session is still active.
                this.tasks.update((tasks) =>
                    tasks.map((current) => (current.id === task.id ? (data as Task) : current)),
                );
            } catch (error) {
                if (isCurrentSession()) {
                    this.tasks.update((tasks) =>
                        tasks.map((current) =>
                            current.id === task.id ? { ...current, title: previousTitle } : current,
                        ),
                    );
                }

                throw error;
            }
        });
    }

    async updateDescription(task: Task, description: string | null): Promise<void> {
        const value = description ?? '';
        const normalized = value.trim() ? value : null;

        await this.runMutation(task.id, async (isCurrentSession) => {
            const currentTask = this.tasks().find((current) => current.id === task.id);

            if (!currentTask) {
                throw new Error('Task no longer exists');
            }

            if (currentTask.description === normalized) {
                return;
            }

            const previousDescription = currentTask.description;

            this.tasks.update((tasks) =>
                tasks.map((current) =>
                    current.id === task.id ? { ...current, description: normalized } : current,
                ),
            );

            try {
                const { data, error } = await this.supabase
                    .from('tasks')
                    .update({ description: normalized })
                    .eq('id', task.id)
                    .eq('user_id', task.user_id)
                    .select('*')
                    .single();

                if (error) throw error;

                if (!isCurrentSession()) {
                    return;
                }

                this.tasks.update((tasks) =>
                    tasks.map((current) => (current.id === task.id ? (data as Task) : current)),
                );
            } catch (error) {
                if (isCurrentSession()) {
                    this.tasks.update((tasks) =>
                        tasks.map((current) =>
                            current.id === task.id
                                ? { ...current, description: previousDescription }
                                : current,
                        ),
                    );
                }

                throw error;
            }
        });
    }

    async updateTaskPosition(task: Task, field: TaskOrderField, position: number): Promise<void> {
        if (!Number.isFinite(position)) {
            throw new Error('Invalid task position');
        }

        await this.runMutation(task.id, async (isCurrentSession) => {
            await this.updateTaskPositionInMutation(task, field, position, isCurrentSession);
        });
    }

    private async updateTaskPositionInMutation(
        suppliedTask: Task,
        field: TaskOrderField,
        position: number,
        isCurrentSession: () => boolean,
    ): Promise<void> {
        const task = this.tasks().find((current) => current.id === suppliedTask.id);
        if (!task) throw new Error('Task no longer exists');
        if (task[field] === position) return;
        const previousPosition = task[field];
        this.tasks.update((tasks) =>
            tasks.map((current) =>
                current.id === task.id ? { ...current, [field]: position } : current,
            ),
        );
        try {
            const { data, error } = await this.supabase
                .from('tasks')
                .update({ [field]: position })
                .eq('id', task.id)
                .eq('user_id', task.user_id)
                .select('*')
                .single();
            if (error) throw error;
            if (!isCurrentSession()) return;
            this.tasks.update((tasks) =>
                tasks.map((current) => (current.id === task.id ? (data as Task) : current)),
            );
        } catch (error) {
            if (isCurrentSession()) {
                this.tasks.update((tasks) =>
                    tasks.map((current) =>
                        current.id === task.id
                            ? { ...current, [field]: previousPosition }
                            : current,
                    ),
                );
            }
            throw error;
        }
    }

    async updateProject(task: Task, projectId: string | null): Promise<void> {
        await this.runMutation(task.id, async (isCurrentSession) => {
            const currentTask = this.tasks().find((current) => current.id === task.id);

            if (!currentTask) {
                throw new Error('Task no longer exists');
            }

            // Check against the latest state, not the caller's snapshot.
            if (currentTask.project_id === projectId) {
                return;
            }

            const previousProjectId = currentTask.project_id;
            const previousPosition = currentTask.project_position;

            // Determine the next position in the destination project.
            // A null projectId represents Inbox.
            const destinationTasks = this.tasks().filter(
                (current) =>
                    current.id !== task.id &&
                    current.user_id === currentTask.user_id &&
                    current.project_id === projectId,
            );

            const position = getNextTaskPosition(destinationTasks, 'project_position');

            // Update both related fields together.
            this.tasks.update((tasks) =>
                tasks.map((current) =>
                    current.id === task.id
                        ? {
                              ...current,
                              project_id: projectId,
                              project_position: position,
                          }
                        : current,
                ),
            );

            try {
                const { data, error } = await this.supabase
                    .from('tasks')
                    .update({
                        project_id: projectId,
                        project_position: position,
                    })
                    .eq('id', task.id)
                    .eq('user_id', currentTask.user_id)
                    .select('*')
                    .single();

                if (error) throw error;

                if (!isCurrentSession()) {
                    return;
                }

                this.tasks.update((tasks) =>
                    tasks.map((current) => (current.id === task.id ? (data as Task) : current)),
                );
            } catch (error) {
                if (isCurrentSession()) {
                    // Restore only the fields owned by this operation.
                    this.tasks.update((tasks) =>
                        tasks.map((current) =>
                            current.id === task.id
                                ? {
                                      ...current,
                                      project_id: previousProjectId,
                                      project_position: previousPosition,
                                  }
                                : current,
                        ),
                    );
                }

                throw error;
            }
        });
    }

    async updatePlannedDate(
        task: Task,
        plannedDate: string | null,
        placement?: TaskPlanningPlacement,
    ): Promise<void> {
        if (this.syncConfig.recurrenceReadEnabled) {
            await this.runRecurringRescheduleIntent(
                task.id,
                'planned_date',
                plannedDate,
                false,
                placement,
            );
            return;
        }

        await this.runMutation(task.id, async (isCurrentSession) => {
            await this.updateOrdinaryScheduleInMutation(
                task,
                'planned_date',
                plannedDate,
                isCurrentSession,
                placement,
            );
        });
    }

    private plannedInsertionPosition(
        task: Task,
        plannedDate: string | null,
        placement: TaskPlanningPlacement,
    ): number {
        if (!plannedDate) throw new Error('An insertion requires a planned date');
        const candidates = this.tasks().filter(
            (current) =>
                current.id !== task.id &&
                current.user_id === task.user_id &&
                !current.is_done &&
                current.planned_date === plannedDate,
        );
        const positionOf = (id: string | null): number | null => {
            if (id === null) return null;
            const neighbor = candidates.find((current) => current.id === id);
            if (
                !neighbor ||
                neighbor.planned_position === null ||
                !Number.isFinite(neighbor.planned_position)
            ) {
                throw new Error('The destination order has changed. Please try the drop again.');
            }
            return neighbor.planned_position;
        };
        if (
            placement.previousTaskId === null &&
            placement.nextTaskId === null &&
            candidates.length
        ) {
            throw new Error('The destination list is no longer empty. Please try the drop again.');
        }
        return calculateTaskPosition(
            positionOf(placement.previousTaskId),
            positionOf(placement.nextTaskId),
        );
    }

    async updateDueDate(task: Task, dueDate: string | null): Promise<void> {
        if (this.syncConfig.recurrenceReadEnabled) {
            await this.runRecurringRescheduleIntent(task.id, 'due_date', dueDate, false);
            return;
        }

        await this.runMutation(task.id, async (isCurrentSession) => {
            await this.updateOrdinaryScheduleInMutation(
                task,
                'due_date',
                dueDate,
                isCurrentSession,
            );
        });
    }

    private async updateOrdinaryScheduleInMutation(
        suppliedTask: Task,
        field: TaskDateField,
        date: string | null,
        isCurrentSession: () => boolean,
        placement?: TaskPlanningPlacement,
        authoritativeTask?: Task,
    ): Promise<void> {
        const visibleTask = this.tasks().find((current) => current.id === suppliedTask.id);
        if (!visibleTask) throw new Error('Task no longer exists');
        const task = authoritativeTask ?? visibleTask;
        this.assertTaskSupportsOrdinaryLifecycle(task, suppliedTask, 'rescheduling');

        const previousDate = task[field];
        if (previousDate === date && (field === 'due_date' || !placement)) {
            if (authoritativeTask) {
                this.tasks.update((tasks) =>
                    tasks.map((current) =>
                        current.id === task.id ? { ...current, ...authoritativeTask } : current,
                    ),
                );
            }
            return;
        }
        const previousPosition = task.planned_position;
        const destinationTask = { ...task, [field]: date } as Task;
        const currentContext = getTaskPlanningContext(task);
        const destinationContext = getTaskPlanningContext(destinationTask);
        const position =
            field === 'planned_date' && placement
                ? this.plannedInsertionPosition(task, date, placement)
                : destinationContext === currentContext && previousPosition !== null
                  ? previousPosition
                  : getNextTaskPosition(
                        this.tasks().filter(
                            (current) =>
                                current.id !== task.id &&
                                current.user_id === task.user_id &&
                                getTaskPlanningContext(current) === destinationContext,
                        ),
                        'planned_position',
                    );
        if (!Number.isFinite(position)) throw new Error('Task positions require rebalancing');
        if (previousDate === date && previousPosition === position) return;

        this.tasks.update((tasks) =>
            tasks.map((current) =>
                current.id === task.id
                    ? { ...current, ...task, [field]: date, planned_position: position }
                    : current,
            ),
        );
        try {
            const { data, error } = await this.supabase
                .from('tasks')
                .update({ [field]: date, planned_position: position })
                .eq('id', task.id)
                .eq('user_id', task.user_id)
                .select('*')
                .single();
            if (error) throw error;
            if (!isCurrentSession()) return;
            this.tasks.update((tasks) =>
                tasks.map((current) => (current.id === task.id ? (data as Task) : current)),
            );
        } catch (error) {
            if (isCurrentSession()) {
                this.tasks.update((tasks) =>
                    tasks.map((current) =>
                        current.id === task.id
                            ? {
                                  ...current,
                                  [field]: previousDate,
                                  planned_position: previousPosition,
                              }
                            : current,
                    ),
                );
            }
            throw error;
        }
    }

    private async requireRecurringMutationSnapshot(
        ownerId: string,
        isCurrentSession: () => boolean,
        isOwnerCurrent: () => boolean,
    ): Promise<RecurrenceAwareWorkingSet> {
        if (!isOwnerCurrent()) throw new Error('Mutation cancelled: session changed');
        if (!this.syncConfig.recurrenceReadEnabled || this.syncConfig.mode !== 'api-only') {
            throw new Error(
                'Recurring occurrence actions require the API-only recurrence read path.',
            );
        }

        const preflightPublished = await this.refreshTasks();
        if (!preflightPublished) {
            throw new Error('The recurrence snapshot was superseded; refresh and retry.');
        }
        if (!isCurrentSession() || !isOwnerCurrent()) {
            throw new Error('Mutation cancelled: session changed');
        }
        const snapshot = this.recurrenceServerSnapshot();
        if (!snapshot || snapshot.ownerId !== ownerId) {
            throw new Error('A current owner-scoped recurrence snapshot is required.');
        }
        return snapshot;
    }

    private markRecurringReceiptTasks(affectedTaskIds: readonly string[]): void {
        for (const taskId of affectedTaskIds) this.markTaskChanged(taskId);
    }

    private async publishRecurringReceipt(
        ownerId: string,
        generation: number,
        affectedTaskIds: readonly string[],
        refreshErrorMessage: string,
        validatePublication?: () => void,
    ): Promise<CoherentRecurringPublication> {
        this.markRecurringReceiptTasks(affectedTaskIds);
        if (!(await this.refreshTasks())) throw new Error(refreshErrorMessage);
        if (!this.isCurrentSession(ownerId, generation)) {
            throw new Error('Mutation cancelled: session changed');
        }
        validatePublication?.();
        const publication = this.latestPublishedSnapshot;
        if (
            !publication ||
            publication.ownerId !== ownerId ||
            publication.sessionGeneration !== generation ||
            this.recurrenceServerSnapshot()?.ownerId !== ownerId
        ) {
            throw new Error(refreshErrorMessage);
        }
        return publication;
    }

    async toggleDone(task: Task): Promise<void> {
        if (this.syncConfig.recurrenceReadEnabled) {
            await this.runRecurringOutcomeIntent(task.id, task.is_done ? 'restore' : 'complete');
            return;
        }

        if (this.hasRecurringTaskHint(task.id, task)) {
            throw new Error(
                'Recurring completion requires the recurrence-aware API-only read path.',
            );
        }

        await this.runMutation(task.id, async (isCurrentSession) => {
            const currentTask = this.tasks().find((current) => current.id === task.id);

            if (!currentTask) {
                throw new Error('Task no longer exists');
            }

            this.assertTaskSupportsOrdinaryLifecycle(currentTask, task, 'completion');

            const previousIsDone = currentTask.is_done;
            const previousStatus = currentTask.status;
            const previousCompletedAt = currentTask.completed_at;

            const isDone = !currentTask.is_done;
            const status = isDone ? 'done' : 'todo';
            const completedAt = isDone ? new Date().toISOString() : null;

            this.tasks.update((tasks) =>
                tasks.map((current) =>
                    current.id === task.id
                        ? { ...current, is_done: isDone, status, completed_at: completedAt }
                        : current,
                ),
            );

            try {
                const { data, error } = await this.supabase
                    .from('tasks')
                    .update({ is_done: isDone, status })
                    .eq('id', task.id)
                    .eq('user_id', task.user_id)
                    .select('*')
                    .single();

                if (error) throw error;

                if (!isCurrentSession()) {
                    return;
                }

                this.tasks.update((tasks) =>
                    tasks.map((current) => (current.id === task.id ? (data as Task) : current)),
                );
            } catch (error) {
                if (isCurrentSession()) {
                    this.tasks.update((tasks) =>
                        tasks.map((current) =>
                            current.id === task.id
                                ? {
                                      ...current,
                                      is_done: previousIsDone,
                                      status: previousStatus,
                                      completed_at: previousCompletedAt,
                                  }
                                : current,
                        ),
                    );
                }

                throw error;
            }
        });
    }

    async skipRecurringOccurrence(taskId: string): Promise<void> {
        await this.runRecurringOutcomeIntent(taskId, 'skip');
    }

    async completeRecurringOccurrence(taskId: string): Promise<void> {
        await this.runRecurringOutcomeIntent(taskId, 'complete');
    }

    async convertTaskToRecurring(taskId: string, rule: RecurringTaskConversionRule): Promise<void> {
        await this.runRecurringConversionIntent(taskId, rule);
    }

    hasPendingRecurringTaskConversion(taskId: string): boolean {
        const ownerId = this.auth.userId();
        if (!ownerId) return false;
        const request = this.recurringOperations.pendingRequest<PendingRecurringConversionRequest>(
            this.recurringOperations.taskRequestKey(ownerId, taskId),
        );
        return request?.operation === 'convert';
    }

    hasPendingRecurringSeriesState(seriesId: string): boolean {
        const ownerId = this.auth.userId();
        if (!ownerId) return false;
        const request = this.recurringOperations.pendingRequest<PendingRecurringSeriesStateRequest>(
            this.recurringOperations.seriesRequestKey(ownerId, seriesId),
        );
        return request?.operation === 'pause' || request?.operation === 'end';
    }

    hasPendingRecurringSeriesRuleRevision(seriesId: string): boolean {
        const ownerId = this.auth.userId();
        if (!ownerId) return false;
        const request =
            this.recurringOperations.pendingRequest<PendingRecurringRuleRevisionRequest>(
                this.recurringOperations.seriesRequestKey(ownerId, seriesId),
            );
        return request?.operation === 'revise_fixed' || request?.operation === 'revise_completion';
    }

    hasPendingRecurringSeriesResume(seriesId: string): boolean {
        const ownerId = this.auth.userId();
        if (!ownerId) return false;
        const request =
            this.recurringOperations.pendingRequest<PendingRecurringSeriesResumeRequest>(
                this.recurringOperations.seriesRequestKey(ownerId, seriesId),
            );
        return request?.operation === 'resume_fixed' || request?.operation === 'resume_completion';
    }

    pendingRecurringSeriesOperation(seriesId: string): 'state' | 'revision' | 'resume' | null {
        if (this.hasPendingRecurringSeriesState(seriesId)) return 'state';
        if (this.hasPendingRecurringSeriesRuleRevision(seriesId)) return 'revision';
        if (this.hasPendingRecurringSeriesResume(seriesId)) return 'resume';
        return null;
    }

    pendingRecurringTaskRecoveries(): readonly RecurringTaskRecovery[] {
        const ownerId = this.auth.userId();
        if (!ownerId) return [];
        const snapshot = this.recurrenceServerSnapshot();
        const seriesTitle = (seriesId: string) =>
            [...(snapshot?.series ?? []), ...(snapshot?.managementPage.series ?? [])].find(
                (series) => series.id === seriesId && series.user_id === ownerId,
            )?.template_title ?? null;
        return this.recurringOperations
            .pendingRequestsForOwner(ownerId)
            .flatMap<RecurringTaskRecovery>((request) => {
                if (
                    request.operation === 'complete' ||
                    request.operation === 'skip' ||
                    request.operation === 'restore' ||
                    request.operation === 'reschedule' ||
                    request.operation === 'convert'
                ) {
                    const serverTask = snapshot?.tasks.find((task) => task.id === request.taskId);
                    const slot = snapshot?.materializedSlots.find(
                        (candidate) => candidate.taskId === request.taskId,
                    );
                    const visibleTask = this.tasks().find(
                        (task) => task.id === request.taskId && task.user_id === ownerId,
                    );
                    const requestSeriesId =
                        request.operation === 'complete' ||
                        request.operation === 'skip' ||
                        request.operation === 'restore' ||
                        request.operation === 'reschedule'
                            ? request.seriesId
                            : slot?.seriesId;
                    return [
                        {
                            kind: 'task' as const,
                            taskId: request.taskId,
                            operation: request.operation,
                            status: request.status,
                            taskTitle: serverTask?.title ?? visibleTask?.title ?? null,
                            seriesTitle: requestSeriesId ? seriesTitle(requestSeriesId) : null,
                            nominalDate:
                                slot?.originalScheduledDate ??
                                (
                                    serverTask as
                                        | Partial<{ original_scheduled_date: string }>
                                        | undefined
                                )?.original_scheduled_date ??
                                null,
                        },
                    ];
                }
                if (request.operation === 'ensure') {
                    return [
                        {
                            kind: 'materialization' as const,
                            seriesId: request.seriesId,
                            ruleId: request.ruleId,
                            slotIndex: request.slotIndex,
                            status: request.status,
                            seriesTitle: seriesTitle(request.seriesId),
                            nominalDate: request.originalScheduledDate,
                        },
                    ];
                }
                if (
                    request.operation === 'pause' ||
                    request.operation === 'end' ||
                    request.operation === 'revise_fixed' ||
                    request.operation === 'revise_completion' ||
                    request.operation === 'resume_fixed' ||
                    request.operation === 'resume_completion'
                ) {
                    return [
                        {
                            kind: 'series' as const,
                            seriesId: request.seriesId,
                            operation:
                                request.operation === 'pause' || request.operation === 'end'
                                    ? 'state'
                                    : request.operation === 'revise_fixed' ||
                                        request.operation === 'revise_completion'
                                      ? 'revision'
                                      : 'resume',
                            status: request.status,
                            seriesTitle: seriesTitle(request.seriesId),
                        },
                    ];
                }
                return [];
            });
    }

    hasPendingRecurringOccurrenceReschedule(taskId: string): boolean {
        const ownerId = this.auth.userId();
        if (!ownerId) return false;
        const request = this.recurringOperations.pendingRequest<PendingRecurringRescheduleRequest>(
            this.recurringOperations.taskRequestKey(ownerId, taskId),
        );
        return request?.operation === 'reschedule';
    }

    async retryRecurringTaskConversion(taskId: string): Promise<void> {
        const ownerId = this.auth.userId();
        if (!ownerId) throw new Error('User not authenticated');
        const request = this.recurringOperations.pendingRequest<PendingRecurringConversionRequest>(
            this.recurringOperations.taskRequestKey(ownerId, taskId),
        );
        if (!request || request.operation !== 'convert') {
            throw new Error('There is no unresolved recurring task conversion to retry.');
        }
        await this.runRecurringConversionIntent(taskId, undefined, request);
    }

    async retryRecurringOccurrenceOutcome(taskId: string): Promise<void> {
        const ownerId = this.auth.userId();
        if (!ownerId) throw new Error('User not authenticated');
        const request = this.recurringOperations.pendingRequest<PendingRecurringOutcomeRequest>(
            this.recurringOperations.taskRequestKey(ownerId, taskId),
        );
        if (
            !request ||
            (request.operation !== 'complete' &&
                request.operation !== 'skip' &&
                request.operation !== 'restore')
        ) {
            throw new Error('There is no unresolved recurring outcome to retry.');
        }
        await this.runRecurringOutcomeIntent(taskId, request.operation, request);
    }

    async retryRecurringOccurrenceReschedule(taskId: string): Promise<void> {
        const ownerId = this.auth.userId();
        if (!ownerId) throw new Error('User not authenticated');
        const request = this.recurringOperations.pendingRequest<PendingRecurringRescheduleRequest>(
            this.recurringOperations.taskRequestKey(ownerId, taskId),
        );
        if (!request || request.operation !== 'reschedule') {
            throw new Error('There is no unresolved recurring reschedule to retry.');
        }
        await this.runRecurringRescheduleIntent(
            taskId,
            request.field,
            request.date,
            request.keepOutstanding,
            undefined,
            request,
        );
    }

    async materializeRecurringOccurrence(
        projection: ProjectedOccurrence,
    ): Promise<RecurringMaterializationResult> {
        return this.runRecurringMaterializationIntent(projection);
    }

    async retryRecurringOccurrenceMaterialization(
        seriesId: string,
        ruleId: string,
        slotIndex: number,
    ): Promise<RecurringMaterializationResult> {
        const ownerId = this.auth.userId();
        if (!ownerId) throw new Error('User not authenticated');
        const key = this.recurringOperations.slotRequestKey(ownerId, seriesId, ruleId, slotIndex);
        const request =
            this.recurringOperations.pendingRequest<PendingRecurringMaterializationRequest>(key);
        if (!request || request.operation !== 'ensure') {
            throw new Error('There is no unresolved recurring materialization to retry.');
        }
        return this.runRecurringMaterializationIntent(
            {
                seriesId,
                ruleVersionId: ruleId,
                slotIndex,
                slotKey: getRecurrenceSlotKey(seriesId, ruleId, slotIndex),
                originalScheduledDate: request.originalScheduledDate,
            },
            request,
        );
    }

    async pauseRecurringSeries(seriesId: string): Promise<void> {
        await this.runRecurringSeriesStateIntent(seriesId, 'pause');
    }

    async endRecurringSeries(seriesId: string): Promise<void> {
        await this.runRecurringSeriesStateIntent(seriesId, 'end');
    }

    async retryRecurringSeriesState(seriesId: string): Promise<void> {
        const ownerId = this.auth.userId();
        if (!ownerId) throw new Error('User not authenticated');
        const request = this.recurringOperations.pendingRequest<PendingRecurringSeriesStateRequest>(
            this.recurringOperations.seriesRequestKey(ownerId, seriesId),
        );
        if (!request || (request.operation !== 'pause' && request.operation !== 'end')) {
            throw new Error('There is no unresolved recurring series-state request to retry.');
        }
        await this.runRecurringSeriesStateIntent(seriesId, request.operation, request);
    }

    async reviseFixedRecurringRule(
        seriesId: string,
        firstOccurrenceDate: string,
        rule: FixedRecurringTaskConversionRule,
        baseline?: RecurringSeriesDraftBaseline,
    ): Promise<void> {
        await this.runRecurringSeriesRuleRevisionIntent(
            seriesId,
            rule,
            firstOccurrenceDate,
            undefined,
            baseline,
        );
    }

    async reviseCompletionRecurringRule(
        seriesId: string,
        rule: CompletionRecurringTaskConversionRule,
        baseline?: RecurringSeriesDraftBaseline,
    ): Promise<void> {
        await this.runRecurringSeriesRuleRevisionIntent(
            seriesId,
            rule,
            undefined,
            undefined,
            baseline,
        );
    }

    async retryRecurringSeriesRuleRevision(seriesId: string): Promise<void> {
        const ownerId = this.auth.userId();
        if (!ownerId) throw new Error('User not authenticated');
        const request =
            this.recurringOperations.pendingRequest<PendingRecurringRuleRevisionRequest>(
                this.recurringOperations.seriesRequestKey(ownerId, seriesId),
            );
        if (
            !request ||
            (request.operation !== 'revise_fixed' && request.operation !== 'revise_completion')
        ) {
            throw new Error('There is no unresolved recurring rule revision to retry.');
        }
        await this.runRecurringSeriesRuleRevisionIntent(seriesId, undefined, undefined, request);
    }

    async resumeFixedRecurringSeries(
        seriesId: string,
        firstOccurrenceDate: string,
        rule: FixedRecurringTaskConversionRule,
        baseline?: RecurringSeriesDraftBaseline,
    ): Promise<void> {
        const canonicalRule = canonicalizeRecurringTaskRuleDefinition(
            rule,
        ) as CanonicalFixedRecurringRule;
        await this.runRecurringSeriesResumeIntent(seriesId, {
            operation: 'resume_fixed',
            firstOccurrenceDate,
            rule: canonicalRule,
            baseline,
        });
    }

    async resumeCompletionRecurringSeries(
        seriesId: string,
        intention: CompletionRecurringSeriesResumeIntent,
        baseline?: RecurringSeriesDraftBaseline,
    ): Promise<void> {
        const canonicalRule = canonicalizeRecurringTaskRuleDefinition(
            intention.rule,
        ) as CanonicalCompletionRecurringRule;
        if (intention.kind === 'retain_head') {
            await this.runRecurringSeriesResumeIntent(seriesId, {
                operation: 'resume_completion',
                kind: 'retain_head',
                expectedHeadId: intention.expectedHeadId,
                restartDate: null,
                rule: canonicalRule,
                baseline,
            });
        } else {
            await this.runRecurringSeriesResumeIntent(seriesId, {
                operation: 'resume_completion',
                kind: 'restart_headless',
                expectedHeadId: null,
                restartDate: intention.restartDate,
                rule: canonicalRule,
                baseline,
            });
        }
    }

    async retryRecurringSeriesResume(seriesId: string): Promise<void> {
        const ownerId = this.auth.userId();
        if (!ownerId) throw new Error('User not authenticated');
        const request =
            this.recurringOperations.pendingRequest<PendingRecurringSeriesResumeRequest>(
                this.recurringOperations.seriesRequestKey(ownerId, seriesId),
            );
        if (
            !request ||
            (request.operation !== 'resume_fixed' && request.operation !== 'resume_completion')
        ) {
            throw new Error('There is no unresolved recurring Resume request to retry.');
        }
        await this.runRecurringSeriesResumeIntent(seriesId, request, request);
    }

    private runRecurringSeriesResumeIntent(
        seriesId: string,
        intention:
            | {
                  readonly operation: 'resume_fixed';
                  readonly firstOccurrenceDate: string;
                  readonly rule: CanonicalFixedRecurringRule;
                  readonly baseline?: RecurringSeriesDraftBaseline;
              }
            | {
                  readonly operation: 'resume_completion';
                  readonly kind: 'retain_head';
                  readonly expectedHeadId: string;
                  readonly restartDate: null;
                  readonly rule: CanonicalCompletionRecurringRule;
                  readonly baseline?: RecurringSeriesDraftBaseline;
              }
            | {
                  readonly operation: 'resume_completion';
                  readonly kind: 'restart_headless';
                  readonly expectedHeadId: null;
                  readonly restartDate: string;
                  readonly rule: CanonicalCompletionRecurringRule;
                  readonly baseline?: RecurringSeriesDraftBaseline;
              },
        retryRequest?: PendingRecurringSeriesResumeRequest,
    ): Promise<void> {
        const intentValue = retryRequest
            ? retryRequest.operation === 'resume_fixed'
                ? {
                      operation: retryRequest.operation,
                      firstOccurrenceDate: retryRequest.firstOccurrenceDate,
                      rule: retryRequest.rule,
                  }
                : {
                      operation: retryRequest.operation,
                      kind: retryRequest.kind,
                      expectedHeadId: retryRequest.expectedHeadId,
                      restartDate: retryRequest.restartDate,
                      rule: retryRequest.rule,
                  }
            : intention;
        const intent = JSON.stringify(intentValue);
        return this.runRecurringSeriesOperationIntent(
            seriesId,
            intent,
            retryRequest,
            (snapshot, ownerId) => {
                const series = this.recurringSeriesForAction(snapshot, ownerId, seriesId);
                if (!retryRequest && intention.baseline) {
                    this.assertRecurringSeriesDraftBaseline(
                        snapshot,
                        ownerId,
                        series,
                        intention.baseline,
                    );
                }
                if (series.state !== 'paused') {
                    throw new Error('Only Paused recurring series can Resume.');
                }
                if (intention.operation === 'resume_fixed') {
                    if (series.mode !== 'fixed') {
                        throw new Error('Fixed Resume requires a fixed recurring series.');
                    }
                    return Object.freeze({
                        ownerId,
                        seriesId,
                        operation: 'resume_fixed' as const,
                        requestId: crypto.randomUUID(),
                        expectedSeriesRevision: series.generation_revision,
                        firstOccurrenceDate: intention.firstOccurrenceDate,
                        rule: intention.rule,
                        status: 'unresolved' as const,
                        acknowledgedAfterRefreshId: null,
                    });
                }

                if (series.mode !== 'after_completion') {
                    throw new Error(
                        'Completion Resume requires a completion-based recurring series.',
                    );
                }
                if (intention.kind === 'retain_head') {
                    if (
                        !intention.expectedHeadId ||
                        series.advancing_task_id !== intention.expectedHeadId
                    ) {
                        throw new Error(
                            'The retained completion head changed; refresh before resuming.',
                        );
                    }
                    this.assertRecurringSeriesAdvancingHead(snapshot, ownerId, series);
                    return Object.freeze({
                        ownerId,
                        seriesId,
                        operation: 'resume_completion' as const,
                        kind: 'retain_head' as const,
                        requestId: crypto.randomUUID(),
                        expectedSeriesRevision: series.generation_revision,
                        expectedHeadId: intention.expectedHeadId,
                        restartDate: null,
                        rule: intention.rule,
                        status: 'unresolved' as const,
                        acknowledgedAfterRefreshId: null,
                    });
                }

                if (series.advancing_task_id !== null) {
                    throw new Error(
                        'A completion head now exists; the explicit headless restart is stale.',
                    );
                }
                return Object.freeze({
                    ownerId,
                    seriesId,
                    operation: 'resume_completion' as const,
                    kind: 'restart_headless' as const,
                    requestId: crypto.randomUUID(),
                    expectedSeriesRevision: series.generation_revision,
                    expectedHeadId: null,
                    restartDate: intention.restartDate,
                    rule: intention.rule,
                    status: 'unresolved' as const,
                    acknowledgedAfterRefreshId: null,
                });
            },
            (request): Promise<RecurringSeriesResumeResponse> =>
                request.operation === 'resume_fixed'
                    ? resumeRecurringSeries(this.supabase, request)
                    : resumeCompletionRecurringSeries(this.supabase, request),
            (error) => error instanceof RecurringSeriesResumeRpcError && !error.outcomeUncertain,
            'series Resume',
            (receipt) => ('affectedTaskIds' in receipt ? receipt.affectedTaskIds : []),
        );
    }

    private runRecurringSeriesStateIntent(
        seriesId: string,
        operation: RecurringSeriesStateOperation,
        retryRequest?: PendingRecurringSeriesStateRequest,
    ): Promise<void> {
        return this.runRecurringSeriesOperationIntent(
            seriesId,
            operation,
            retryRequest,
            (snapshot, ownerId) => {
                const series = this.recurringSeriesForAction(snapshot, ownerId, seriesId);
                return {
                    ownerId,
                    seriesId,
                    operation,
                    requestId: crypto.randomUUID(),
                    expectedSeriesRevision: series.generation_revision,
                    status: 'unresolved',
                    acknowledgedAfterRefreshId: null,
                };
            },
            (request) => applyRecurringSeriesState(this.supabase, request),
            (error) => error instanceof RecurringSeriesStateRpcError && !error.outcomeUncertain,
            `series ${operation}`,
        );
    }

    private runRecurringSeriesRuleRevisionIntent(
        seriesId: string,
        ruleInput?: FixedRecurringTaskConversionRule | CompletionRecurringTaskConversionRule,
        firstOccurrenceDate?: string,
        retryRequest?: PendingRecurringRuleRevisionRequest,
        baseline?: RecurringSeriesDraftBaseline,
    ): Promise<void> {
        const canonicalRule =
            retryRequest?.rule ??
            (ruleInput?.mode === 'fixed'
                ? (canonicalizeRecurringTaskRuleDefinition(
                      ruleInput,
                  ) as CanonicalFixedRecurringRule)
                : ruleInput?.mode === 'after_completion'
                  ? (canonicalizeRecurringTaskRuleDefinition(
                        ruleInput,
                    ) as CanonicalCompletionRecurringRule)
                  : null);
        if (!canonicalRule) {
            return Promise.reject(new Error('A recurrence rule is required for revision.'));
        }
        if (firstOccurrenceDate !== undefined && retryRequest) {
            return Promise.reject(
                new Error('A retry must use its original first occurrence date.'),
            );
        }
        if (canonicalRule.mode === 'fixed' && !retryRequest && !firstOccurrenceDate) {
            return Promise.reject(
                new Error('A first occurrence date is required for fixed revision.'),
            );
        }
        if (canonicalRule.mode === 'after_completion' && firstOccurrenceDate !== undefined) {
            return Promise.reject(
                new Error('Completion-based revision does not accept a first occurrence date.'),
            );
        }

        const operation = canonicalRule.mode === 'fixed' ? 'revise_fixed' : 'revise_completion';
        const fixedDate =
            retryRequest?.operation === 'revise_fixed'
                ? retryRequest.firstOccurrenceDate
                : firstOccurrenceDate;
        const intent = JSON.stringify({
            operation,
            rule: canonicalRule,
            firstOccurrenceDate: fixedDate,
        });

        return this.runRecurringSeriesOperationIntent(
            seriesId,
            intent,
            retryRequest,
            (snapshot, ownerId) => {
                const series = this.recurringSeriesForAction(snapshot, ownerId, seriesId);
                if (!retryRequest && baseline) {
                    this.assertRecurringSeriesDraftBaseline(snapshot, ownerId, series, baseline);
                }
                if (series.state !== 'active') {
                    throw new Error('Only Active recurring series can have their rule revised.');
                }
                if (series.mode !== canonicalRule.mode) {
                    throw new Error('A recurring rule revision cannot change the series mode.');
                }
                if (canonicalRule.mode === 'after_completion') {
                    this.assertRecurringSeriesAdvancingHead(snapshot, ownerId, series);
                    return Object.freeze({
                        ownerId,
                        seriesId,
                        operation: 'revise_completion' as const,
                        requestId: crypto.randomUUID(),
                        expectedSeriesRevision: series.generation_revision,
                        rule: canonicalRule,
                        status: 'unresolved' as const,
                        acknowledgedAfterRefreshId: null,
                    });
                }
                if (!fixedDate) {
                    throw new Error('A first occurrence date is required for fixed revision.');
                }
                return Object.freeze({
                    ownerId,
                    seriesId,
                    operation: 'revise_fixed' as const,
                    requestId: crypto.randomUUID(),
                    expectedSeriesRevision: series.generation_revision,
                    firstOccurrenceDate: fixedDate,
                    rule: canonicalRule,
                    status: 'unresolved' as const,
                    acknowledgedAfterRefreshId: null,
                });
            },
            (request) => reviseRecurringRule(this.supabase, request),
            (error) => error instanceof RecurringRuleRevisionRpcError && !error.outcomeUncertain,
            'series rule revision',
        );
    }

    private runRecurringSeriesOperationIntent<
        TRequest extends PendingRecurringSeriesOperationRequest,
        TReceipt = unknown,
    >(
        seriesId: string,
        intent: string,
        retryRequest: TRequest | undefined,
        createRequest: (snapshot: RecurrenceAwareWorkingSet, ownerId: string) => TRequest,
        executeRequest: (request: TRequest) => Promise<TReceipt>,
        isDefinitiveError: (error: unknown) => boolean,
        operationLabel: string,
        affectedTaskIds?: (receipt: TReceipt) => readonly string[],
    ): Promise<void> {
        const ownerId = this.auth.userId();
        if (!ownerId) return Promise.reject(new Error('User not authenticated'));
        if (!this.syncConfig.recurrenceReadEnabled) {
            return Promise.reject(new Error('Recurring series actions are disabled.'));
        }
        if (this.syncConfig.mode !== 'api-only') {
            return Promise.reject(
                new Error('Recurring series actions require API-only synchronization.'),
            );
        }
        return this.recurringOperations
            .runSeriesOperation({
                ownerId,
                seriesId,
                operationLabel,
                intent,
                retryRequest,
                createRequest,
                executeRequest,
                isDefinitiveError,
                affectedTaskIds,
            })
            .then(() => undefined);
    }

    private assertRecurringSeriesDraftBaseline(
        snapshot: RecurrenceAwareWorkingSet,
        ownerId: string,
        series: RecurringSeries,
        baseline: RecurringSeriesDraftBaseline,
    ): void {
        if (
            baseline.ownerId !== ownerId ||
            baseline.seriesId !== series.id ||
            baseline.currentRuleId !== series.current_rule_id ||
            baseline.state !== series.state ||
            baseline.mode !== series.mode ||
            (baseline.requireSameHead && baseline.advancingTaskId !== series.advancing_task_id)
        ) {
            throw new Error(
                'This repetition changed while the editor was open. Refresh and reopen it before saving.',
            );
        }
        if (
            snapshot.ownerId !== ownerId ||
            snapshot.consistency.status !== 'consistent' ||
            ![...snapshot.rules, ...snapshot.managementPage.currentRuleVersions].some(
                (rule) =>
                    rule.id === baseline.currentRuleId && rule.series_id === baseline.seriesId,
            )
        ) {
            throw new Error('The current repetition rule is unavailable in the coherent snapshot.');
        }
    }

    private runRecurringConversionIntent(
        taskId: string,
        rule: RecurringTaskConversionRule | undefined,
        retryRequest?: PendingRecurringConversionRequest,
    ): Promise<void> {
        const ownerId = this.auth.userId();
        if (!ownerId) return Promise.reject(new Error('User not authenticated'));
        if (!this.syncConfig.recurrenceReadEnabled) {
            return Promise.reject(new Error('Recurring task conversion is disabled.'));
        }
        if (this.syncConfig.mode !== 'api-only') {
            return Promise.reject(
                new Error('Recurring task conversion requires API-only synchronization.'),
            );
        }

        const canonicalRule =
            retryRequest?.rule ?? (rule ? canonicalizeRecurringTaskConversionRule(rule) : null);
        if (!canonicalRule) {
            return Promise.reject(new Error('A recurrence rule is required for conversion.'));
        }
        const intent = JSON.stringify({ operation: 'convert', rule: canonicalRule });
        return this.recurringOperations.runIntent(
            this.recurringOperations.taskRequestKey(ownerId, taskId),
            intent,
            retryRequest,
            () => this.executeRecurringConversion(taskId, ownerId, canonicalRule, retryRequest),
            'The recurring task conversion is no longer available to retry.',
            'An unresolved recurring operation exists; retry it explicitly first.',
            'A different recurring operation is already in progress.',
        );
    }

    private runRecurringMaterializationIntent(
        identity: RecurrenceSlotIdentity,
        retryRequest?: PendingRecurringMaterializationRequest,
    ): Promise<RecurringMaterializationResult> {
        const ownerId = this.auth.userId();
        if (!ownerId) return Promise.reject(new Error('User not authenticated'));
        if (!this.syncConfig.recurrenceReadEnabled) {
            return Promise.reject(new Error('Recurring occurrence materialization is disabled.'));
        }
        if (this.syncConfig.mode !== 'api-only') {
            return Promise.reject(
                new Error(
                    'Recurring occurrence materialization requires API-only synchronization.',
                ),
            );
        }

        let canonicalSlotKey: string;
        try {
            canonicalSlotKey = getRecurrenceSlotKey(
                identity.seriesId,
                identity.ruleVersionId,
                identity.slotIndex,
            );
        } catch {
            return Promise.reject(new Error('Invalid recurring projection identity.'));
        }
        if (identity.slotKey !== canonicalSlotKey) {
            return Promise.reject(new Error('Recurring projection identity is inconsistent.'));
        }
        if (
            retryRequest &&
            (retryRequest.ownerId !== ownerId ||
                retryRequest.seriesId !== identity.seriesId ||
                retryRequest.ruleId !== identity.ruleVersionId ||
                retryRequest.slotIndex !== identity.slotIndex)
        ) {
            return Promise.reject(
                new Error('The recurring materialization retry identity changed.'),
            );
        }

        const generation = this.sessionGeneration;
        const requestKey = this.recurringOperations.slotRequestKey(
            ownerId,
            identity.seriesId,
            identity.ruleVersionId,
            identity.slotIndex,
        );
        const intent = JSON.stringify({ operation: 'ensure', slotKey: canonicalSlotKey });
        return this.recurringOperations
            .runSeriesOperation({
                ownerId,
                seriesId: identity.seriesId,
                requestKey,
                operationLabel: 'occurrence materialization',
                intent,
                retryRequest,
                createRequest: (snapshot, requestOwnerId) => {
                    this.assertProjectionIsCurrent(snapshot, requestOwnerId, identity);
                    const series = snapshot.series.find(
                        (row) => row.id === identity.seriesId && row.user_id === requestOwnerId,
                    );
                    if (!series || series.mode !== 'fixed' || series.state !== 'active') {
                        throw new Error(
                            'Only a current Active fixed projection can be materialized.',
                        );
                    }
                    const rule = snapshot.rules.find(
                        (row) =>
                            row.id === identity.ruleVersionId &&
                            row.series_id === series.id &&
                            row.user_id === requestOwnerId,
                    );
                    if (!rule || rule.mode !== 'fixed') {
                        throw new Error(
                            'The projection rule is missing from the coherent snapshot.',
                        );
                    }
                    return {
                        ownerId: requestOwnerId,
                        seriesId: series.id,
                        ruleId: rule.id,
                        slotIndex: identity.slotIndex,
                        originalScheduledDate: identity.originalScheduledDate,
                        requestId: crypto.randomUUID(),
                        expectedSeriesRevision: series.generation_revision,
                        operation: 'ensure' as const,
                        status: 'unresolved' as const,
                        acknowledgedAfterRefreshId: null,
                    };
                },
                executeRequest: (request) => ensureRecurringOccurrence(this.supabase, request),
                isDefinitiveError: (error) =>
                    error instanceof RecurringMaterializationRpcError && !error.outcomeUncertain,
                affectedTaskIds: (response) => response.affectedTaskIds,
                validatePublication: (response) =>
                    this.assertMaterializationMatchesSnapshot(ownerId, identity, response),
            })
            .then((receipt) => {
                if (generation !== this.sessionGeneration || this.auth.userId() !== ownerId) {
                    throw new Error('Mutation cancelled: session changed');
                }
                const snapshot = this.recurrenceServerSnapshot();
                if (!snapshot || snapshot.ownerId !== ownerId) {
                    throw new Error('The materialization snapshot belongs to another account.');
                }
                const task = snapshot.tasks.find((row) => row.id === receipt.taskId) as
                    | RecurringTask
                    | undefined;
                const actionable = Boolean(
                    task &&
                    task.user_id === ownerId &&
                    task.recurring_series_id === identity.seriesId &&
                    task.recurrence_rule_id === identity.ruleVersionId &&
                    task.recurrence_index === identity.slotIndex &&
                    task.recurrence_outcome === 'pending' &&
                    !task.is_done &&
                    task.completed_at === null,
                );
                return {
                    taskId: receipt.taskId,
                    slotKey: canonicalSlotKey,
                    receipt,
                    published: true as const,
                    actionable,
                };
            });
    }

    private assertProjectionIsCurrent(
        snapshot: RecurrenceAwareWorkingSet,
        ownerId: string,
        identity: RecurrenceSlotIdentity,
    ): void {
        if (
            snapshot.ownerId !== ownerId ||
            snapshot.consistency.status !== 'consistent' ||
            this.recurrenceServerSnapshot() !== snapshot
        ) {
            throw new Error('A current owner-scoped recurrence snapshot is required.');
        }
        const evaluation = this.fixedOccurrenceProjections();
        if (
            !evaluation ||
            evaluation.status !== 'complete' ||
            !evaluation.projections.some(
                (projection) =>
                    projection.slotKey === identity.slotKey &&
                    projection.seriesId === identity.seriesId &&
                    projection.ruleVersionId === identity.ruleVersionId &&
                    projection.slotIndex === identity.slotIndex &&
                    projection.originalScheduledDate === identity.originalScheduledDate,
            )
        ) {
            throw new Error(
                'This recurring projection is stale or no longer eligible. Refresh and retry.',
            );
        }
    }

    private assertMaterializationMatchesSnapshot(
        ownerId: string,
        identity: RecurrenceSlotIdentity,
        receipt: RecurringMaterializationResponse,
    ): void {
        const snapshot = this.recurrenceServerSnapshot();
        if (!snapshot || snapshot.ownerId !== ownerId) {
            throw new Error('The materialization snapshot belongs to another account.');
        }

        const series = snapshot.series.find((row) => row.id === receipt.seriesId);
        const rule = snapshot.rules.find((row) => row.id === receipt.ruleId);
        const task = snapshot.tasks.find((row) => row.id === receipt.taskId) as
            | RecurringTask
            | undefined;
        const slotForTask = snapshot.materializedSlots.filter(
            (slot) => slot.taskId === receipt.taskId,
        );
        const slotForIdentity = snapshot.materializedSlots.find(
            (slot) =>
                slot.seriesId === identity.seriesId &&
                slot.ruleVersionId === identity.ruleVersionId &&
                slot.slotIndex === identity.slotIndex,
        );

        const receiptIdentityMatches =
            receipt.seriesId === identity.seriesId &&
            receipt.ruleId === identity.ruleVersionId &&
            receipt.slotIndex === identity.slotIndex;
        const taskMatches =
            !task ||
            (task.user_id === ownerId &&
                task.recurring_series_id === identity.seriesId &&
                task.recurrence_rule_id === identity.ruleVersionId &&
                task.recurrence_index === identity.slotIndex &&
                task.original_scheduled_date === identity.originalScheduledDate &&
                task.recurrence_revision >= receipt.currentTaskRevision &&
                (task.recurrence_revision !== receipt.currentTaskRevision ||
                    task.recurrence_outcome === receipt.currentOutcome));
        const slotMatches =
            slotForTask.every(
                (slot) =>
                    slot.seriesId === identity.seriesId &&
                    slot.ruleVersionId === identity.ruleVersionId &&
                    slot.slotIndex === identity.slotIndex &&
                    slot.originalScheduledDate === identity.originalScheduledDate,
            ) &&
            (!slotForIdentity ||
                (slotForIdentity.taskId === receipt.taskId &&
                    slotForIdentity.originalScheduledDate === identity.originalScheduledDate));
        const seriesMatches =
            (!series ||
                (series.user_id === ownerId &&
                    series.generation_revision >= receipt.currentSeriesRevision)) &&
            (!rule || (rule.user_id === ownerId && rule.series_id === identity.seriesId));
        const taskHasSlot = !task || slotForTask.length === 1;
        const archivedSlotCanOmitTask =
            !task &&
            slotForIdentity !== undefined &&
            (slotForIdentity.outcome === 'missed' || slotForIdentity.outcome === 'skipped');
        const boundedArchivedOmission =
            !task &&
            !slotForIdentity &&
            (receipt.currentOutcome === 'missed' || receipt.currentOutcome === 'skipped') &&
            (identity.originalScheduledDate < snapshot.projectionHorizon.fromDate ||
                identity.originalScheduledDate > snapshot.projectionHorizon.throughDate);

        if (
            !receiptIdentityMatches ||
            !taskMatches ||
            !slotMatches ||
            !seriesMatches ||
            !taskHasSlot ||
            (!task && slotForIdentity !== undefined && !archivedSlotCanOmitTask) ||
            (!task && !slotForIdentity && !boundedArchivedOmission)
        ) {
            throw new Error(
                'The materialization receipt did not match the coherent task and slot snapshot.',
            );
        }
    }

    private assertConversionMatchesSnapshot(
        ownerId: string,
        response: RecurringTaskConversionResponse,
    ): void {
        const snapshot = this.recurrenceServerSnapshot();
        const series = snapshot?.series.find((row) => row.id === response.seriesId);
        const rule = snapshot?.rules.find((row) => row.id === response.ruleId);
        const task = snapshot?.tasks.find((row) => row.id === response.taskId);
        const slotRows =
            snapshot?.materializedSlots.filter((row) => row.taskId === response.taskId) ?? [];
        const matchingSlot =
            slotRows.length > 0 &&
            slotRows.every(
                (row) =>
                    row.seriesId === response.seriesId && row.ruleVersionId === response.ruleId,
            );
        const taskMatches = task
            ? (
                  task as Task & {
                      recurring_series_id?: string | null;
                      recurrence_rule_id?: string | null;
                  }
              ).recurring_series_id === response.seriesId &&
              (task as Task & { recurrence_rule_id?: string | null }).recurrence_rule_id ===
                  response.ruleId
            : true;

        if (
            !snapshot ||
            snapshot.ownerId !== ownerId ||
            (series !== undefined && series.user_id !== ownerId) ||
            (rule !== undefined &&
                (rule.user_id !== ownerId || rule.series_id !== response.seriesId)) ||
            !taskMatches ||
            (task !== undefined && !matchingSlot) ||
            (slotRows.length > 0 && !matchingSlot)
        ) {
            throw new Error(
                'The conversion receipt did not match the coherent recurrence snapshot.',
            );
        }
    }

    private async executeRecurringConversion(
        taskId: string,
        ownerId: string,
        rule: CanonicalRecurringTaskConversionRule,
        retryRequest?: PendingRecurringConversionRequest,
    ): Promise<void> {
        const generationAtStart = this.sessionGeneration;
        const isOwnerCurrent = () =>
            generationAtStart === this.sessionGeneration && this.auth.userId() === ownerId;
        const key = this.recurringOperations.taskRequestKey(ownerId, taskId);
        let request = retryRequest;
        let rpcAttempted = false;
        let rpcAcknowledged = false;
        let releaseSeriesGuard: (() => void) | undefined;
        let receipt: RecurringTaskConversionResponse | undefined;

        const validatePublication = () => {
            if (!receipt) {
                throw new Error('The conversion receipt is unavailable for snapshot validation.');
            }
            this.assertConversionMatchesSnapshot(ownerId, receipt);
        };

        try {
            const result = await this.runMutation(taskId, async (isCurrentSession) => {
                const snapshot = await this.requireRecurringMutationSnapshot(
                    ownerId,
                    isCurrentSession,
                    isOwnerCurrent,
                );
                const authoritativeTask = snapshot.tasks.find((task) => task.id === taskId);
                if (!request) {
                    if (!authoritativeTask) {
                        throw new Error('Task is missing from the complete task snapshot.');
                    }
                    if (this.hasRecurringTaskHint(taskId, authoritativeTask)) {
                        throw new Error('Only ordinary tasks can be converted to recurring tasks.');
                    }
                    if (
                        authoritativeTask.is_done ||
                        authoritativeTask.completed_at !== null ||
                        !['todo', 'in_progress', 'waiting', 'deferred'].includes(
                            authoritativeTask.status,
                        )
                    ) {
                        throw new Error('Only active incomplete tasks can be converted.');
                    }

                    request = this.recurringOperations.registerRequest(key, request, () => ({
                        ownerId,
                        taskId,
                        requestId: crypto.randomUUID(),
                        expectedUpdatedAt: authoritativeTask.updated_at,
                        rule,
                        operation: 'convert',
                        status: 'unresolved',
                        acknowledgedAfterRefreshId: null,
                    }));
                }

                // A receipt retry is still replayed after eligibility or recurrence metadata changes.
                const currentTask = authoritativeTask as
                    | (Task & { recurring_series_id?: string | null })
                    | undefined;
                if (currentTask?.recurring_series_id) {
                    releaseSeriesGuard = this.recurringOperations.acquireSeriesGuard(
                        generationAtStart,
                        ownerId,
                        currentTask.recurring_series_id,
                    );
                }

                rpcAttempted = true;
                try {
                    const response = await convertTaskToRecurring(this.supabase, request);
                    receipt = response;
                    rpcAcknowledged = true;
                    request = this.recurringOperations.acknowledgeRequest(
                        key,
                        request,
                        generationAtStart,
                    );
                    if (
                        !releaseSeriesGuard &&
                        !this.recurringOperations.hasSeriesGuard(
                            generationAtStart,
                            ownerId,
                            response.seriesId,
                        )
                    ) {
                        releaseSeriesGuard = this.recurringOperations.acquireSeriesGuard(
                            generationAtStart,
                            ownerId,
                            response.seriesId,
                        );
                    }
                    this.markRecurringReceiptTasks([response.taskId]);
                    return { response };
                } catch (error: unknown) {
                    if (
                        error instanceof RecurringTaskConversionRpcError &&
                        !error.outcomeUncertain
                    ) {
                        this.recurringOperations.discardRequest(key, request);
                        request = undefined;
                    }
                    throw error;
                }
            });

            if (!isOwnerCurrent()) return;
            await this.recurringOperations.reconcileAndRetire(
                key,
                request!,
                generationAtStart,
                [result.response.taskId],
                'The conversion was acknowledged, but its coherent refresh was superseded. Refresh and retry.',
                validatePublication,
            );
        } catch (error: unknown) {
            await this.recurringOperations.recoverMutationError(
                error,
                key,
                request,
                ownerId,
                generationAtStart,
                rpcAttempted,
                rpcAcknowledged,
                'The conversion was acknowledged, but no coherent refresh was published. Refresh and retry.',
                'Recurring task conversion failed',
                validatePublication,
            );
        } finally {
            releaseSeriesGuard?.();
        }
    }

    async confirmRecurringOccurrenceKeep(
        taskId: string,
        field: TaskDateField,
        date: string | null,
    ): Promise<void> {
        await this.runRecurringRescheduleIntent(taskId, field, date, true);
    }

    private runRecurringRescheduleIntent(
        taskId: string,
        field: TaskDateField,
        date: string | null,
        keepOutstanding: boolean,
        placement?: TaskPlanningPlacement,
        retryRequest?: PendingRecurringRescheduleRequest,
    ): Promise<void> {
        const ownerId = this.auth.userId();
        if (!ownerId) return Promise.reject(new Error('User not authenticated'));
        if (!this.syncConfig.recurrenceReadEnabled) {
            return Promise.reject(new Error('Recurring occurrence actions are disabled.'));
        }
        if (this.syncConfig.mode !== 'api-only') {
            return Promise.reject(
                new Error('Recurring occurrence actions require API-only synchronization.'),
            );
        }

        const intent = JSON.stringify({
            operation: 'reschedule',
            field,
            date,
            keepOutstanding,
            placement: placement ? [placement.previousTaskId, placement.nextTaskId] : null,
        });
        return this.recurringOperations.runIntent(
            this.recurringOperations.taskRequestKey(ownerId, taskId),
            intent,
            retryRequest,
            () =>
                this.executeRecurringReschedule(
                    taskId,
                    ownerId,
                    field,
                    date,
                    keepOutstanding,
                    placement,
                    retryRequest,
                ),
            'The recurring reschedule is no longer available to retry.',
            'An unresolved recurring operation exists; retry it explicitly first.',
            'A different recurring operation is already in progress.',
        );
    }

    private async executeRecurringReschedule(
        taskId: string,
        ownerId: string,
        field: TaskDateField,
        date: string | null,
        keepOutstanding: boolean,
        placement?: TaskPlanningPlacement,
        retryRequest?: PendingRecurringRescheduleRequest,
    ): Promise<void> {
        const generationAtStart = this.sessionGeneration;
        const isOwnerCurrent = () =>
            generationAtStart === this.sessionGeneration && this.auth.userId() === ownerId;
        const key = this.recurringOperations.taskRequestKey(ownerId, taskId);
        let request = retryRequest;
        let rpcAttempted = false;
        let rpcAcknowledged = false;
        let releaseSeriesGuard: (() => void) | undefined;

        try {
            const result = await this.runMutation(taskId, async (isCurrentSession) => {
                const snapshot = await this.requireRecurringMutationSnapshot(
                    ownerId,
                    isCurrentSession,
                    isOwnerCurrent,
                );

                const context = this.recurringRescheduleContext(snapshot, taskId);
                if (!request && !context) {
                    if (keepOutstanding) {
                        throw new Error(
                            'Keep confirmation requires a persisted recurring occurrence.',
                        );
                    }
                    const currentTask = this.tasks().find((task) => task.id === taskId);
                    if (this.hasRecurringTaskHint(taskId, currentTask)) {
                        throw new Error(
                            'Recurring task metadata is missing from the coherent snapshot.',
                        );
                    }
                    const authoritativeTask = snapshot.tasks.find((task) => task.id === taskId);
                    if (!currentTask || !authoritativeTask) {
                        throw new Error('Task is missing from the complete task snapshot.');
                    }
                    await this.updateOrdinaryScheduleInMutation(
                        currentTask,
                        field,
                        date,
                        isCurrentSession,
                        placement,
                        authoritativeTask,
                    );
                    return { response: null };
                }

                if (context && !request && context.task.recurrence_outcome !== 'pending') {
                    throw new Error('Only pending recurring occurrences can be rescheduled.');
                }

                if (context && placement) {
                    if (field !== 'planned_date' || date !== context.task.planned_date) {
                        throw new Error(
                            'Recurring drag-to-reschedule with ordering placement is unsupported. Reschedule the date separately.',
                        );
                    }
                    const position = this.plannedInsertionPosition(context.task, date, placement);
                    await this.updateTaskPositionInMutation(
                        context.task,
                        'planned_position',
                        position,
                        isCurrentSession,
                    );
                    return { response: null };
                }
                if (
                    context &&
                    context.task[field] === date &&
                    !request &&
                    (!keepOutstanding || context.task.keep_outstanding_override)
                ) {
                    this.tasks.update((tasks) =>
                        tasks.map((task) =>
                            task.id === taskId ? { ...task, ...context.task } : task,
                        ),
                    );
                    return { response: null };
                }

                const seriesId = request?.seriesId ?? context?.series.id;
                const ruleId = request?.ruleId ?? context?.task.recurrence_rule_id;
                if (!seriesId || !ruleId) {
                    throw new Error('The occurrence series and originating rule are required.');
                }
                if (context && context.series.id !== seriesId) {
                    throw new Error('The occurrence series changed before rescheduling.');
                }
                if (context && context.task.recurrence_rule_id !== ruleId) {
                    throw new Error('The occurrence rule changed before rescheduling.');
                }

                releaseSeriesGuard = this.recurringOperations.acquireSeriesGuard(
                    generationAtStart,
                    ownerId,
                    seriesId,
                    'Another recurring operation for this series is in progress.',
                );

                request = this.recurringOperations.registerRequest(key, request, () => {
                    if (!context) throw new Error('A persisted recurring occurrence is required.');
                    return {
                        taskId,
                        requestId: crypto.randomUUID(),
                        expectedTaskRevision: context.task.recurrence_revision,
                        expectedSeriesRevision: context.series.generation_revision,
                        field,
                        date,
                        keepOutstanding,
                        ruleId,
                        ownerId,
                        seriesId,
                        operation: 'reschedule',
                        status: 'unresolved',
                        acknowledgedAfterRefreshId: null,
                    };
                });

                rpcAttempted = true;
                try {
                    const response = await rescheduleRecurringOccurrence(
                        this.supabase,
                        request,
                        request.seriesId,
                    );
                    rpcAcknowledged = true;
                    request = this.recurringOperations.acknowledgeRequest(
                        key,
                        request,
                        generationAtStart,
                    );
                    this.markRecurringReceiptTasks(response.affectedTaskIds);
                    return { response };
                } catch (error: unknown) {
                    if (error instanceof RecurringRescheduleRpcError && !error.outcomeUncertain) {
                        this.recurringOperations.discardRequest(key, request);
                        request = undefined;
                    }
                    throw error;
                }
            });

            if (!isOwnerCurrent() || !result.response) return;
            await this.recurringOperations.reconcileAndRetire(
                key,
                request!,
                generationAtStart,
                result.response.affectedTaskIds,
                'The reschedule was acknowledged, but its coherent refresh was superseded. Refresh and retry.',
            );
        } catch (error: unknown) {
            await this.recurringOperations.recoverMutationError(
                error,
                key,
                request,
                ownerId,
                generationAtStart,
                rpcAttempted,
                rpcAcknowledged,
                'The reschedule was acknowledged, but no coherent refresh was published. Refresh and retry.',
                'Recurring reschedule failed',
            );
        } finally {
            releaseSeriesGuard?.();
        }
    }

    private runRecurringOutcomeIntent(
        taskId: string,
        intent: RecurringOutcomeIntent,
        retryRequest?: PendingRecurringOutcomeRequest,
    ): Promise<void> {
        const ownerId = this.auth.userId();
        if (!ownerId) return Promise.reject(new Error('User not authenticated'));
        if (!this.syncConfig.recurrenceReadEnabled) {
            return Promise.reject(new Error('Recurring occurrence actions are disabled.'));
        }
        if (this.syncConfig.mode !== 'api-only') {
            return Promise.reject(
                new Error('Recurring occurrence actions require API-only synchronization.'),
            );
        }

        const requestedOperation = retryRequest?.operation ?? intent;
        return this.recurringOperations.runIntent(
            this.recurringOperations.taskRequestKey(ownerId, taskId),
            requestedOperation,
            retryRequest,
            () => this.executeRecurringOutcome(taskId, ownerId, intent, retryRequest),
            'The recurring outcome is no longer available to retry.',
            'An unresolved recurring operation exists; retry it explicitly first.',
            'A different recurring operation is already in progress.',
        );
    }

    private async executeRecurringOutcome(
        taskId: string,
        ownerId: string,
        intent: RecurringOutcomeIntent,
        retryRequest?: PendingRecurringOutcomeRequest,
    ): Promise<void> {
        const generationAtStart = this.sessionGeneration;
        const isOwnerCurrent = () =>
            generationAtStart === this.sessionGeneration && this.auth.userId() === ownerId;
        const key = this.recurringOperations.taskRequestKey(ownerId, taskId);
        let request = retryRequest;
        let rpcAttempted = false;
        let rpcAcknowledged = false;
        let releaseSeriesGuard: (() => void) | undefined;

        try {
            const result = await this.runMutation(taskId, async (isCurrentSession) => {
                // The shared preflight runs inside the task queue so revisions include prior writes.
                const snapshot = await this.requireRecurringMutationSnapshot(
                    ownerId,
                    isCurrentSession,
                    isOwnerCurrent,
                );

                const context = this.recurringOutcomeContext(snapshot, taskId);
                if (!request && !context) {
                    const visibleTask = this.tasks().find((task) => task.id === taskId);
                    if (this.hasRecurringTaskHint(taskId, visibleTask)) {
                        throw new Error(
                            'Recurring task metadata is missing from the coherent snapshot.',
                        );
                    }
                    if (intent === 'skip') {
                        throw new Error('Only persisted recurring occurrences can be skipped.');
                    }
                    if (!visibleTask) throw new Error('Task no longer exists');
                    const serverTask = snapshot.tasks.find((task) => task.id === taskId);
                    if (!serverTask) {
                        throw new Error('Task is missing from the complete task snapshot.');
                    }
                    const currentTask = this.tasks().find((task) => task.id === taskId);
                    if (!currentTask) throw new Error('Task no longer exists');
                    await this.toggleOrdinaryTask(
                        currentTask,
                        serverTask,
                        taskId,
                        isCurrentSession,
                        intent === 'complete',
                    );
                    return { response: null, request: null, alreadySatisfied: false };
                }

                const newRequestContext = context;
                if (!request) {
                    if (!newRequestContext) {
                        throw new Error('A persisted recurring occurrence is required.');
                    }
                    if (this.isRequestedOutcomeVisible(intent, newRequestContext.task)) {
                        const satisfiedTask = newRequestContext.task;
                        this.tasks.update((tasks) =>
                            tasks.map((task) =>
                                task.id === satisfiedTask.id ? satisfiedTask : task,
                            ),
                        );
                        return { response: null, request: null, alreadySatisfied: true };
                    }
                    this.assertOutcomeEligible(intent, newRequestContext.task);
                }

                const seriesId = request?.seriesId ?? newRequestContext?.series.id;
                if (!seriesId) throw new Error('A recurring series is required.');
                releaseSeriesGuard = this.recurringOperations.acquireSeriesGuard(
                    generationAtStart,
                    ownerId,
                    seriesId,
                    'Another outcome for this series is already in progress.',
                );

                request = this.recurringOperations.registerRequest(key, request, () => {
                    if (!newRequestContext) {
                        throw new Error('A persisted recurring occurrence is required.');
                    }
                    return {
                        ownerId,
                        taskId,
                        seriesId: newRequestContext.series.id,
                        operation: intent,
                        requestId: crypto.randomUUID(),
                        expectedTaskRevision: newRequestContext.task.recurrence_revision,
                        expectedSeriesRevision: newRequestContext.series.generation_revision,
                        status: 'unresolved',
                        acknowledgedAfterRefreshId: null,
                    };
                });

                rpcAttempted = true;
                try {
                    const response = await applyRecurringOutcome(
                        this.supabase,
                        request.operation,
                        request,
                        request.seriesId,
                    );
                    rpcAcknowledged = true;
                    request = this.recurringOperations.acknowledgeRequest(
                        key,
                        request,
                        generationAtStart,
                    );
                    this.markRecurringReceiptTasks(response.affectedTaskIds);
                    return { response, request, alreadySatisfied: false };
                } catch (error: unknown) {
                    if (error instanceof RecurringOutcomeRpcError && !error.outcomeUncertain) {
                        this.recurringOperations.discardRequest(key, request);
                        request = undefined;
                    }
                    throw error;
                }
            });

            if (!isOwnerCurrent()) return;
            if (result.alreadySatisfied) return;
            if (result.response) {
                // runMutation has settled, so its pending-task protection no longer hides Skip.
                await this.recurringOperations.reconcileAndRetire(
                    key,
                    result.request!,
                    generationAtStart,
                    result.response.affectedTaskIds,
                    'The outcome was acknowledged, but its coherent refresh was superseded. Refresh and retry.',
                );
            }
        } catch (error: unknown) {
            await this.recurringOperations.recoverMutationError(
                error,
                key,
                request,
                ownerId,
                generationAtStart,
                rpcAttempted,
                rpcAcknowledged,
                'The outcome was acknowledged, but no coherent refresh was published. Refresh and retry.',
                'Recurring outcome failed',
            );
        } finally {
            releaseSeriesGuard?.();
        }
    }

    private async toggleOrdinaryTask(
        currentTask: Task,
        authoritativeTask: Task,
        taskId: string,
        isCurrentSession: () => boolean,
        desiredIsDone: boolean,
    ): Promise<void> {
        this.assertTaskSupportsOrdinaryLifecycle(currentTask, undefined, 'completion');
        if (authoritativeTask.is_done === desiredIsDone) {
            this.tasks.update((tasks) =>
                tasks.map((current) => (current.id === taskId ? authoritativeTask : current)),
            );
            return;
        }
        const previousIsDone = authoritativeTask.is_done;
        const previousStatus = authoritativeTask.status;
        const previousCompletedAt = authoritativeTask.completed_at;
        const isDone = desiredIsDone;
        const status = isDone ? 'done' : 'todo';
        const completedAt = isDone ? new Date().toISOString() : null;

        this.tasks.update((tasks) =>
            tasks.map((current) =>
                current.id === taskId
                    ? { ...current, is_done: isDone, status, completed_at: completedAt }
                    : current,
            ),
        );

        try {
            const { data, error } = await this.supabase
                .from('tasks')
                .update({ is_done: isDone, status })
                .eq('id', taskId)
                .eq('user_id', authoritativeTask.user_id)
                .select('*')
                .single();
            if (error) throw error;
            if (!isCurrentSession()) return;
            this.tasks.update((tasks) =>
                tasks.map((current) => (current.id === taskId ? (data as Task) : current)),
            );
        } catch (error) {
            if (isCurrentSession()) {
                this.tasks.update((tasks) =>
                    tasks.map((current) =>
                        current.id === taskId
                            ? {
                                  ...current,
                                  is_done: previousIsDone,
                                  status: previousStatus,
                                  completed_at: previousCompletedAt,
                              }
                            : current,
                    ),
                );
            }
            throw error;
        }
    }

    private assertOutcomeEligible(operation: RecurringOutcomeOperation, task: RecurringTask): void {
        if (operation === 'complete' || operation === 'skip') {
            if (task.recurrence_outcome !== 'pending') {
                throw new Error('Only pending recurring occurrences can be completed or skipped.');
            }
            return;
        }
        if (task.recurrence_outcome !== 'completed' || !task.is_done) {
            throw new Error('Only completed recurring occurrences can be restored.');
        }
    }

    private isRequestedOutcomeVisible(
        operation: RecurringOutcomeOperation,
        task: RecurringTask,
    ): boolean {
        if (operation === 'complete') return task.recurrence_outcome === 'completed';
        if (operation === 'restore') return task.recurrence_outcome === 'pending';
        return false;
    }

    private recurringSeriesForAction(
        snapshot: RecurrenceAwareWorkingSet,
        ownerId: string,
        seriesId: string,
    ): RecurringSeries {
        const workingSeries = snapshot.series.find((row) => row.id === seriesId);
        const managementSeries = snapshot.managementPage.series.find((row) => row.id === seriesId);
        if (!workingSeries && !managementSeries) {
            throw new Error(
                'The recurring series is outside the current working set and management page. Load its management page before acting.',
            );
        }
        if (
            (workingSeries && workingSeries.user_id !== ownerId) ||
            (managementSeries && managementSeries.user_id !== ownerId)
        ) {
            throw new Error('The recurring series is not available to this account.');
        }
        if (
            workingSeries &&
            managementSeries &&
            (workingSeries.generation_revision !== managementSeries.generation_revision ||
                workingSeries.state !== managementSeries.state ||
                workingSeries.current_rule_id !== managementSeries.current_rule_id)
        ) {
            throw new Error(
                'The coherent recurrence snapshot contains conflicting series metadata.',
            );
        }
        return workingSeries ?? managementSeries!;
    }

    private assertRecurringSeriesAdvancingHead(
        snapshot: RecurrenceAwareWorkingSet,
        ownerId: string,
        series: RecurringSeries,
    ): void {
        if (!series.advancing_task_id) {
            throw new Error('A valid pending advancing head is required to revise this series.');
        }
        const task = snapshot.tasks.find((candidate) => candidate.id === series.advancing_task_id);
        const head = task as Partial<RecurringTask> | undefined;
        if (
            !head ||
            head.user_id !== ownerId ||
            head.recurring_series_id !== series.id ||
            head.recurrence_outcome !== 'pending' ||
            head.recurrence_advanced_at !== null ||
            snapshot.tasks.some(
                (candidate) =>
                    (candidate as Partial<RecurringTask>).generated_from_task_id === head.id,
            )
        ) {
            throw new Error('A valid pending advancing head is required to revise this series.');
        }
    }

    private recurringOutcomeContext(
        snapshot: RecurrenceAwareWorkingSet,
        taskId: string,
    ): RecurringOutcomeContext | null {
        const task = snapshot.tasks.find((row) => row.id === taskId);
        if (!task || typeof (task as Partial<RecurringTask>).recurring_series_id !== 'string') {
            return null;
        }
        const recurringTask = task as RecurringTask;
        const series = snapshot.series.find((row) => row.id === recurringTask.recurring_series_id);
        if (!series || series.user_id !== snapshot.ownerId) {
            throw new Error('The occurrence series is missing from the coherent read.');
        }
        return { task: recurringTask, series };
    }

    private recurringRescheduleContext(
        snapshot: RecurrenceAwareWorkingSet,
        taskId: string,
    ): RecurringRescheduleContext | null {
        const context = this.recurringOutcomeContext(snapshot, taskId);
        if (!context) return null;
        const rule = snapshot.rules.find(
            (row) =>
                row.id === context.task.recurrence_rule_id &&
                row.series_id === context.series.id &&
                row.user_id === snapshot.ownerId,
        );
        if (!rule) {
            throw new Error('The occurrence originating rule is missing from the coherent read.');
        }
        return { ...context, rule };
    }

    private hasRecurringTaskHint(taskId: string, suppliedTask?: Task): boolean {
        const visibleTask = this.tasks().find((task) => task.id === taskId);
        const serverTask = this.recurrenceServerSnapshot()?.tasks.find(
            (task) => task.id === taskId,
        );
        return [visibleTask, serverTask, suppliedTask].some(
            (task) =>
                typeof (task as Partial<RecurringTask> | undefined)?.recurring_series_id ===
                'string',
        );
    }

    private assertTaskSupportsOrdinaryLifecycle(
        currentTask: Task,
        suppliedTask: Task | undefined,
        action: 'completion' | 'rescheduling' | 'deletion',
    ): void {
        if (this.hasRecurringTaskHint(currentTask.id, suppliedTask)) {
            const guidance =
                action === 'completion'
                    ? 'complete, skip, or restore'
                    : action === 'rescheduling'
                      ? 'reschedule'
                      : 'delete';
            throw new Error(
                `Recurring occurrence ${guidance} requires a supported recurrence operation.`,
            );
        }
    }

    private async reconcileTask(taskId: string): Promise<void> {
        const generationAtStart = this.sessionGeneration;
        const userIdAtStart = this.auth.userId();
        const task = this.tasks().find((current) => current.id === taskId);

        if (!task) return;

        // Remember the revision when this query begins.
        const revisionAtStart = this.taskRevisions.get(taskId) ?? 0;

        const { data, error } = await this.supabase
            .from('tasks')
            .select('*')
            .eq('id', taskId)
            .eq('user_id', task.user_id)
            .single();

        if (error) throw error;

        if (generationAtStart !== this.sessionGeneration || userIdAtStart !== this.auth.userId())
            return;

        // If another local mutation started, don't overwrite it.
        if (this.pendingTaskIds.has(taskId)) {
            this.tasksNeedingReconciliation.add(taskId);
            return;
        }

        // If Realtime delivered another update during this query,
        // the response might represent an older database snapshot.
        const currentRevision = this.taskRevisions.get(taskId) ?? 0;

        if (currentRevision !== revisionAtStart) {
            return;
        }

        this.markTaskChanged(taskId);
        this.tasks.update((tasks) =>
            tasks.map((current) => (current.id === taskId ? (data as Task) : current)),
        );
    }

    async remove(taskId: string): Promise<void> {
        await this.runMutation(taskId, async (isCurrentSession) => {
            const tasks = this.tasks();
            const originalIndex = tasks.findIndex((task) => task.id === taskId);

            if (originalIndex === -1) {
                throw new Error('Task no longer exists');
            }

            const deletedTask = tasks[originalIndex];
            this.assertTaskSupportsOrdinaryLifecycle(deletedTask, undefined, 'deletion');

            // Optimistically remove only the requested task.
            this.tasks.update((current) => current.filter((task) => task.id !== taskId));

            try {
                const { error } = await this.supabase
                    .from('tasks')
                    .delete()
                    .eq('id', taskId)
                    .eq('user_id', deletedTask.user_id);

                if (error) {
                    throw error;
                }
            } catch (error) {
                // Never restore an old user's task after a session change.
                if (isCurrentSession()) {
                    this.tasks.update((current) => {
                        // Avoid duplicates if the task was already restored.
                        if (current.some((task) => task.id === taskId)) {
                            return current;
                        }

                        const restored = [...current];

                        // Restore the task to its approximate original position
                        // without overwriting changes to other tasks.
                        const insertionIndex = Math.min(originalIndex, restored.length);

                        restored.splice(insertionIndex, 0, deletedTask);

                        return restored;
                    });
                }

                throw error;
            }
        });
    }
}
