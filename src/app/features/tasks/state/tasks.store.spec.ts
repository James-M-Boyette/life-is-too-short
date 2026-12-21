import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { TasksStore } from './tasks.store';
import { AuthStore } from '@/shared/supabase/auth.store';
import type { Task } from '@/features/tasks/models/tasks.model';
import type { TaskPriority } from '@/features/tasks/models/task-priority.model';
import type { TaskPriorityDefinitionUpdate } from './task-priority.queries';
import { SUPABASE_CLIENT } from '@/shared/supabase/supabase.client';
import { TASK_SYNC_CONFIG } from './task-sync.config';
import { addLocalDays, getLocalDateString } from '@/shared/utils/date.util';

function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (reason: Error) => void;
    const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
    return { promise, resolve, reject };
}

function createTask(overrides: Partial<Task> = {}): Task {
    return {
        id: 'task-1',
        user_id: 'user-1',
        project_id: null,
        title: 'Test task',
        description: null,
        status: 'todo',
        is_done: false,
        completed_at: null,
        planned_date: null,
        due_date: null,
        due_at: null,
        project_position: 1000,
        planned_position: 1000,
        created_at: '2026-10-29T12:00:00Z',
        updated_at: '2026-10-29T12:00:00Z',
        ...overrides,
    };
}

function snapshotQuery(response: unknown, continuation = false) {
    const query = {
        order: vi.fn().mockReturnThis(),
        gt: vi.fn().mockImplementation(() => continuation ? query : {
            abortSignal: vi.fn().mockReturnThis(),
            limit: vi.fn().mockResolvedValue({ data: [], error: null }),
        }),
        abortSignal: vi.fn().mockReturnThis(),
        limit: vi.fn().mockReturnValue(response),
    };
    return query;
}

describe('TasksStore', () => {
    let store: TasksStore;
    let userId: ReturnType<typeof signal<string | null>>;
    let authSessionGeneration: ReturnType<typeof signal<number>>;
    let single: ReturnType<typeof vi.fn>;
    let from: ReturnType<typeof vi.fn>;
    let update: ReturnType<typeof vi.fn>;
    let eq: ReturnType<typeof vi.fn>;
    let select: ReturnType<typeof vi.fn>;
    let rpc: ReturnType<typeof vi.fn>;
    let realtimeEvent: (payload: { eventType: string; new?: Task; old?: Task }) => void;

    afterEach(() => vi.useRealTimers());

    beforeEach(() => {
        from = vi.fn();
        update = vi.fn();
        eq = vi.fn();
        select = vi.fn();
        rpc = vi.fn();
        single = vi.fn();
        userId = signal<string | null>(null);
        authSessionGeneration = signal(0);

        const channel = {
            on: vi.fn(),
            subscribe: vi.fn(),
        };

        channel.on.mockImplementation((_event, _filter, callback) => {
            realtimeEvent = callback;
            return channel;
        });
        channel.subscribe.mockReturnValue(channel);

        const query = {
            update,
            eq,
            select,
            single,
            order: vi.fn().mockReturnValue(snapshotQuery({ data: [], error: null })),
        };

        update.mockReturnValue(query);
        eq.mockReturnValue(query);
        select.mockReturnValue(query);

        from.mockReturnValue(query);

        TestBed.configureTestingModule({
            providers: [
                TasksStore,
                // Keep raw-event regressions independent of the production rollout mode.
                { provide: TASK_SYNC_CONFIG, useValue: { mode: 'postgres-changes', recurrenceReadEnabled: false, safetyRefreshMs: 120_000 } },
                {
                    provide: AuthStore,
                    useValue: { userId, sessionGeneration: authSessionGeneration },
                },
                {
                    provide: SUPABASE_CLIENT,
                    useValue: {
                        from,
                        rpc: (name: string, args?: Record<string, unknown>) => {
                            if (name === 'read_task_priority_settings') {
                                return Promise.resolve({
                                    data: {
                                        user_id: userId() ?? 'user-1',
                                        priorities: [{
                                            id: 'test-default-priority',
                                            user_id: userId() ?? 'user-1',
                                            name: 'Focus',
                                            sort_order: 0,
                                            text_color: '#FFFFFF',
                                            background_color: '#176C84',
                                            icon_identifier: null,
                                            is_default: true,
                                            archived_at: null,
                                            created_at: '2026-12-17T00:00:00Z',
                                            updated_at: '2026-12-17T00:00:00Z',
                                        }],
                                        auto_assign_default_priority: true,
                                        revision: 1,
                                    },
                                    error: null,
                                });
                            }
                            return (rpc as unknown as (
                                rpcName: string,
                                rpcArgs?: Record<string, unknown>,
                            ) => unknown)(name, args);
                        },
                        channel: vi.fn().mockReturnValue(channel),
                        removeChannel: vi.fn().mockResolvedValue(undefined),
                    },
                },
            ],
        });

        store = TestBed.inject(TasksStore);

        // Run the constructor effect before individual tests populate the task signal. Our mocked user is unauthenticated, so the effect will clear the initially empty task list ...
        TestBed.tick();
    });

    async function authenticateForCreation(id = 'user-1') {
        const loaded = deferred<{ data: Task[]; error: null }>();
        from.mockReturnValueOnce({ select: vi.fn().mockReturnValue(snapshotQuery(loaded.promise)) });
        userId.set(id); TestBed.tick();
        loaded.resolve({ data: [], error: null }); await loaded.promise; await vi.waitFor(() => expect(store.loading()).toBe(false));
    }

    it('invalidates same-owner pending task state only when the auth session identity changes', async () => {
        await authenticateForCreation();
        store.tasks.set([createTask()]);
        authSessionGeneration.set(1);
        TestBed.tick();

        expect(store.tasks()).toEqual([]);
    });

    async function authenticateApiOnly() {
        const config = TestBed.inject(TASK_SYNC_CONFIG);
        config.mode = 'api-only';
        await authenticateForCreation();
        config.recurrenceReadEnabled = true;
    }

    it('assigns and clears priorities through the owner-scoped queued task mutation', async () => {
        await authenticateForCreation();
        const task = createTask();
        const priority = {
            id: 'priority-high',
            user_id: 'user-1',
            name: 'High',
            sort_order: 10,
            text_color: '#FFFFFF',
            background_color: '#AD3029',
            icon_identifier: 'flag',
            is_default: false,
            archived_at: null,
            created_at: '2026-12-17T00:00:00Z',
            updated_at: '2026-12-17T00:00:00Z',
        } as const;
        store.tasks.set([task]);
        store.priorities.set([priority]);
        store.prioritiesAvailable.set(true);
        single
            .mockResolvedValueOnce({ data: { ...task, priority_id: priority.id }, error: null })
            .mockResolvedValueOnce({ data: { ...task, priority_id: null }, error: null });

        await store.setTaskPriority(task.id, priority.id);
        expect(store.tasks()[0].priority_id).toBe(priority.id);
        await store.setTaskPriority(task.id, null);
        expect(store.tasks()[0].priority_id).toBeNull();
        expect(from).toHaveBeenCalledWith('tasks');
        expect(update).toHaveBeenNthCalledWith(1, { priority_id: priority.id });
        expect(update).toHaveBeenNthCalledWith(2, { priority_id: null });
    });

    it.each([true, false])(
        'leaves new ordinary task priority assignment to Postgres when automatic assignment is %s',
        async (autoAssign) => {
            await authenticateForCreation();
            const priority = {
                id: 'default-priority', user_id: 'user-1', name: 'Focus', sort_order: 20,
                text_color: '#FFFFFF', background_color: '#176C84', icon_identifier: null,
                is_default: true, archived_at: null, created_at: '2026-12-17T00:00:00Z',
                updated_at: '2026-12-17T00:00:00Z',
            } as const;
            store.priorities.set([priority]);
            store.prioritiesAvailable.set(true);
            store.autoAssignDefaultPriority.set(autoAssign);
            const insert = vi.fn((payload: Record<string, unknown>) => ({
                select: () => ({ single: async () => ({
                    data: createTask({
                        ...payload as Partial<Task>,
                        priority_id: autoAssign ? priority.id : null,
                    }),
                    error: null,
                }) }),
            }));
            from.mockReturnValueOnce({ insert });

            const creation = store.addTask({ title: 'Preference-controlled task', description: null, projectId: null });
            expect(store.tasks()[0].priority_id ?? null).toBe(autoAssign ? priority.id : null);
            await creation;

            expect(insert).toHaveBeenCalledOnce();
            expect(insert.mock.calls[0][0]).not.toHaveProperty('priority_id');
            expect(store.tasks()[0].priority_id ?? null).toBe(autoAssign ? priority.id : null);
        },
    );

    it('publishes only a validated settings receipt and protects it from a logout race', async () => {
        await authenticateForCreation();
        const priority: TaskPriority = {
            id: 'priority-custom', user_id: 'user-1', name: 'Focus', sort_order: 0,
            text_color: '#FFFFFF', background_color: '#176C84', icon_identifier: 'star',
            is_default: true, archived_at: null, created_at: '2026-12-20T00:00:00Z',
            updated_at: '2026-12-20T00:00:00Z',
        };
        store.priorities.set([priority]);
        store.prioritiesAvailable.set(true);
        store.prioritySettingsRevision.set(1);
        const update: TaskPriorityDefinitionUpdate = {
            id: priority.id, name: priority.name, sort_order: priority.sort_order,
            text_color: priority.text_color, background_color: priority.background_color,
            icon_identifier: priority.icon_identifier, is_default: priority.is_default,
        };
        const pending = deferred<{ data: unknown; error: null }>();
        rpc.mockReturnValueOnce(pending.promise);

        const save = store.savePrioritySettings([update], false);
        expect(store.prioritySettingsSaving()).toBe(true);
        userId.set(null);
        TestBed.tick();
        pending.resolve({
            data: {
                priorities: [{ ...priority, updated_at: '2026-12-21T00:00:00Z' }],
                auto_assign_default_priority: false,
                revision: 2,
            },
            error: null,
        });
        await save;

        expect(store.priorities()).toEqual([]);
        expect(store.autoAssignDefaultPriority()).toBe(true);
        expect(store.prioritySettingsRevision()).toBeNull();
        expect(store.prioritySettingsSaving()).toBe(false);
    });

    it('rejects a stale editor revision without dispatching a save with the current revision', async () => {
        await authenticateForCreation();
        store.prioritySettingsRevision.set(4);
        const priority: TaskPriority = {
            id: 'stale-revision-priority',
            user_id: 'user-1',
            name: 'Focus',
            sort_order: 0,
            text_color: '#FFFFFF',
            background_color: '#176C84',
            icon_identifier: null,
            is_default: true,
            archived_at: null,
            created_at: '2026-12-17T00:00:00Z',
            updated_at: '2026-12-17T00:00:00Z',
        };
        store.priorities.set([priority]);
        store.prioritiesAvailable.set(true);
        const update: TaskPriorityDefinitionUpdate = {
            id: priority.id,
            name: priority.name,
            sort_order: priority.sort_order,
            text_color: priority.text_color,
            background_color: priority.background_color,
            icon_identifier: priority.icon_identifier,
            is_default: priority.is_default,
        };

        await expect(store.savePrioritySettings([update], true, 3)).rejects.toThrow(
            'changed while you were editing',
        );
        expect(rpc).not.toHaveBeenCalled();
        expect(store.prioritySettingsError()).toContain('Reload the latest settings');
    });

    it('preserves the explicitly selected PostgreSQL Changes contract for pre-cutover development', async () => {
        expect(TestBed.inject(TASK_SYNC_CONFIG).mode).toBe('postgres-changes');
        await authenticateForCreation();
        const client = TestBed.inject(SUPABASE_CLIENT);
        expect(client.channel).toHaveBeenCalledExactlyOnceWith('tasks:user-1');
        realtimeEvent({ eventType: 'INSERT', new: createTask() });
        expect(store.tasks()).toEqual([createTask()]);
    });

    it('performs authenticated CRUD, scheduling and project reassignment in API-only mode without a channel', async () => {
        TestBed.inject(TASK_SYNC_CONFIG).mode = 'api-only';
        await authenticateForCreation();
        const insert = vi.fn(payload => ({ select: () => ({
            single: async () => ({ data: createTask(payload), error: null }),
        }) }));
        from.mockReturnValueOnce({ insert });
        await store.addTask({ title: 'API bridge', description: '**Source**', projectId: null });
        expect(store.tasks()).toHaveLength(1);
        expect(store.tasks()[0].id).toBe(insert.mock.calls[0][0].id);
        single.mockImplementation(async () => ({ data: { ...store.tasks()[0] }, error: null }));
        await store.updateContent(store.tasks()[0], { title: 'Edited', description: '**Kept**' });
        await store.updatePlannedDate(store.tasks()[0], '2026-11-10');
        await store.updateDueDate(store.tasks()[0], '2026-11-11');
        await store.updateProject(store.tasks()[0], 'project-b');
        await store.toggleDone(store.tasks()[0]);
        expect(store.tasks()[0]).toMatchObject({ title: 'Edited', description: '**Kept**',
            planned_date: '2026-11-10', due_date: '2026-11-11', project_id: 'project-b', is_done: true });
        const deletion = { eq: vi.fn().mockReturnThis(), error: null };
        from.mockReturnValueOnce({ delete: vi.fn().mockReturnValue(deletion) });
        await store.remove(store.tasks()[0].id);
        expect(store.tasks()).toEqual([]);
        expect(TestBed.inject(SUPABASE_CLIENT).channel).not.toHaveBeenCalled();
    });

    function coherentResponse(
        tasks: Task[],
        owner = 'user-1',
        recurrence: {
            series?: unknown[];
            rules?: unknown[];
            slots?: unknown[];
            managementSeries?: unknown[];
            managementRules?: unknown[];
            managementHasMore?: boolean;
            managementNextCursor?: string | null;
        } = {},
    ) {
        const rpcArguments = rpc.mock.calls.at(-1)?.[1] as
            | { p_projection_from?: string; p_projection_through?: string }
            | undefined;
        const rows = tasks.map((task) => ({
            recurring_series_id: null,
            recurrence_rule_id: null,
            recurrence_index: null,
            original_scheduled_date: null,
            original_available_at: null,
            original_expires_on: null,
            original_expires_at: null,
            recurrence_policy: null,
            keep_outstanding_override: null,
            recurrence_outcome: null,
            outcome_effective_at: null,
            outcome_recorded_at: null,
            recurrence_revision: null,
            recurrence_advanced_at: null,
            recurrence_calendar_anchor_date: null,
            generated_from_task_id: null,
            ...task,
        }));
        const series = recurrence.series ?? [];
        const rules = recurrence.rules ?? [];
        const slots = recurrence.slots ?? [];
        return {
            contract_version: 1,
            owner_id: owner,
            complete: true,
            tasks: rows,
            task_count: rows.length,
            series,
            series_count: series.length,
            rule_versions: rules,
            rule_version_count: rules.length,
            materialized_slots: slots,
            materialized_slot_count: slots.length,
            projection_horizon: {
                from_date: rpcArguments?.p_projection_from,
                through_date: rpcArguments?.p_projection_through,
                inclusive: true,
            },
            management_page: {
                series: recurrence.managementSeries ?? [],
                current_rule_versions: recurrence.managementRules ?? [],
                page_size: 50,
                has_more: recurrence.managementHasMore ?? false,
                next_cursor: recurrence.managementNextCursor ?? null,
            },
            resource_limits: {
                max_projection_horizon_days: 90,
                management_page_size_max: 100,
                max_response_bytes: 33_554_432,
                statement_timeout_ms: 25_000,
                working_set_task_limit: null,
            },
        };
    }

    function pendingRpc() {
        const request = deferred<{ data: unknown; error: Error | null }>();
        const started = deferred<void>();
        let signal: AbortSignal | undefined;
        const query = {
            abortSignal: vi.fn((value: AbortSignal) => { signal = value; return query; }),
            then: request.promise.then.bind(request.promise),
        };
        rpc.mockImplementationOnce(() => { started.resolve(); return query; });
        return { request, started: started.promise, query, signal: () => signal };
    }

    function mockCoherentReadOnce(
        tasks: Task[],
        owner = 'user-1',
        recurrence: Parameters<typeof coherentResponse>[2] = {},
    ) {
        rpc.mockReturnValueOnce({
            abortSignal: vi.fn().mockReturnThis(),
            then: (resolve: (result: unknown) => void) =>
                Promise.resolve({ data: coherentResponse(tasks, owner, recurrence), error: null }).then(
                    resolve,
                ),
        });
    }

    function mockCoherentReadErrorOnce(error: Error) {
        rpc.mockReturnValueOnce({
            abortSignal: vi.fn().mockReturnThis(),
            then: (resolve: (result: unknown) => void) =>
                Promise.resolve({ data: null, error }).then(resolve),
        });
    }

    const recurringTaskId = '11111111-1111-4111-8111-111111111111';
    const recurringSeriesId = '22222222-2222-4222-8222-222222222222';
    const recurringRuleId = '33333333-3333-4333-8333-333333333333';

    function recurringTask(outcome: 'pending' | 'completed', revision = 5): Task {
        return {
            ...createTask({
                id: recurringTaskId,
                status: outcome === 'completed' ? 'done' : 'todo',
                is_done: outcome === 'completed',
                completed_at: outcome === 'completed' ? '2026-12-08T12:00:00Z' : null,
            }),
            recurring_series_id: recurringSeriesId,
            recurrence_rule_id: recurringRuleId,
            recurrence_index: 0,
            original_scheduled_date: '2026-12-08',
            original_available_at: '2026-12-08T00:00:00Z',
            original_expires_on: null,
            original_expires_at: null,
            recurrence_policy: 'keep',
            keep_outstanding_override: false,
            recurrence_outcome: outcome,
            outcome_effective_at: outcome === 'completed' ? '2026-12-08T12:00:00Z' : null,
            outcome_recorded_at: outcome === 'completed' ? '2026-12-08T12:00:01Z' : null,
            recurrence_revision: revision,
            recurrence_advanced_at: null,
            recurrence_calendar_anchor_date: '2026-12-08',
            generated_from_task_id: null,
        } as Task;
    }

    function withOccurrenceDate(task: Task, date: string): Task {
        return {
            ...task,
            planned_date: date,
            original_scheduled_date: date,
            original_available_at: `${date}T00:00:00Z`,
        } as Task;
    }

    const recurringSeries = {
        id: recurringSeriesId,
        user_id: 'user-1',
        state: 'active',
        mode: 'fixed',
        template_title: 'Recurring task',
        template_description: null,
        template_project_id: null,
        current_rule_id: recurringRuleId,
        generation_revision: 4,
        last_generated_rule_id: recurringRuleId,
        last_generated_index: 0,
        reconciled_through: null,
        advancing_task_id: null,
        next_work_at: null,
        created_at: '2026-12-08T00:00:00Z',
        updated_at: '2026-12-08T00:00:00Z',
    };
    const recurringRule = {
        id: recurringRuleId,
        user_id: 'user-1',
        series_id: recurringSeriesId,
        mode: 'fixed',
        version_no: 1,
        definition_version: 1,
        frequency: 'day',
        interval: 1,
        weekdays: null,
        anchor_date: '2026-12-08',
        end_date: null,
        date_field: 'planned_date',
        timezone: 'UTC',
        unfinished_policy: 'keep',
        calendar_policy: 'clamp',
        generation_from: '2026-12-08T00:00:00Z',
        generation_until: null,
        created_at: '2026-12-08T00:00:00Z',
    };

    function completionBasedTask(
        id: string,
        outcome: 'pending' | 'completed',
        recurrenceIndex: number,
        scheduledDate: string,
        revision: number,
        advancedAt: string | null = null,
        generatedFromTaskId: string | null = null,
    ): Task {
        return {
            ...recurringTask(outcome, revision),
            id,
            planned_date: scheduledDate,
            recurrence_index: recurrenceIndex,
            original_scheduled_date: scheduledDate,
            original_available_at: `${scheduledDate}T00:00:00Z`,
            recurrence_policy: null,
            recurrence_advanced_at: advancedAt,
            generated_from_task_id: generatedFromTaskId,
        } as Task;
    }

    function completionBasedMetadata(
        tasks: Task[],
        generationRevision: number,
        advancingTaskId: string | null,
    ) {
        return {
            series: [
                {
                    ...recurringSeries,
                    mode: 'after_completion',
                    generation_revision: generationRevision,
                    last_generated_index: tasks.length - 1,
                    advancing_task_id: advancingTaskId,
                },
            ],
            rules: [
                {
                    ...recurringRule,
                    mode: 'after_completion',
                    unfinished_policy: null,
                },
            ],
            slots: tasks.map((task) => {
                const row = task as Task & {
                    recurrence_outcome: string;
                    recurrence_index: number;
                    recurrence_advanced_at: string | null;
                    original_scheduled_date: string;
                };
                return {
                    task_id: task.id,
                    series_id: recurringSeriesId,
                    rule_id: recurringRuleId,
                    recurrence_index: row.recurrence_index,
                    outcome: row.recurrence_outcome,
                    recurrence_advanced_at: row.recurrence_advanced_at,
                    original_scheduled_date: row.original_scheduled_date,
                };
            }),
        };
    }

    function recurringMetadata(task: Task, outcome?: 'pending' | 'completed' | 'skipped') {
        const row = task as Task & {
            recurrence_outcome: string;
            recurrence_revision: number;
            original_scheduled_date: string;
            recurrence_advanced_at: null;
        };
        return {
            series: [recurringSeries],
            rules: [recurringRule],
            slots: [
                {
                    task_id: task.id,
                    series_id: recurringSeriesId,
                    rule_id: recurringRuleId,
                    recurrence_index: 0,
                    outcome: outcome ?? row.recurrence_outcome,
                    recurrence_advanced_at: row.recurrence_advanced_at,
                    original_scheduled_date: row.original_scheduled_date,
                },
            ],
        };
    }

    function mockOutcomeReceipt(
        operation: 'complete' | 'skip' | 'restore',
        affectedTaskIds = [recurringTaskId],
    ) {
        rpc.mockResolvedValueOnce({
            data: {
                operation,
                task_id: recurringTaskId,
                series_id: recurringSeriesId,
                affected_task_ids: affectedTaskIds,
                applied_revision: 5,
                current_task_revision: 6,
                current_series_revision: 5,
                refresh_required: true,
            },
            error: null,
        });
    }

    function mockRescheduleReceipt(overrides: Record<string, unknown> = {}) {
        rpc.mockResolvedValueOnce({
            data: {
                operation: 'reschedule',
                task_id: recurringTaskId,
                series_id: recurringSeriesId,
                rule_id: recurringRuleId,
                affected_task_ids: [recurringTaskId],
                applied_revision: 4,
                current_task_revision: 6,
                current_series_revision: 4,
                refresh_required: true,
                ...overrides,
            },
            error: null,
        });
    }

    function mockConversionReceipt(overrides: Record<string, unknown> = {}) {
        rpc.mockResolvedValueOnce({
            data: {
                task_id: conversionTaskId,
                series_id: recurringSeriesId,
                rule_id: recurringRuleId,
                applied_revision: 1,
                current_series_revision: 1,
                current_task_revision: 1,
                current_task_updated_at: '2026-12-08T12:00:01.123456+00:00',
                refresh_required: true,
                ...overrides,
            },
            error: null,
        });
    }

    function seriesStateMetadata(
        series: Record<string, unknown> = recurringSeries,
        managementOnly = false,
        rule: Record<string, unknown> = recurringRule,
    ) {
        return managementOnly
            ? {
                  managementSeries: [series],
                  managementRules: [rule],
              }
            : { series: [series], rules: [rule] };
    }

    function mockSeriesStateReceipt(
        operation: 'pause' | 'end',
        overrides: Record<string, unknown> = {},
    ) {
        rpc.mockResolvedValueOnce({
            data: {
                operation,
                series_id: recurringSeriesId,
                current_rule_id: recurringRuleId,
                applied_revision: 5,
                current_series_revision: 5,
                current_state: operation === 'pause' ? 'paused' : 'ended',
                refresh_required: true,
                ...overrides,
            },
            error: null,
        });
    }

    const revisedRuleId = '55555555-5555-4555-8555-555555555555';

    function mockRuleRevisionReceipt(
        request: {
            operation: 'revise_fixed' | 'revise_completion';
            expectedSeriesRevision: number;
            firstOccurrenceDate?: string;
        },
        overrides: Record<string, unknown> = {},
    ) {
        rpc.mockResolvedValueOnce({
            data: {
                operation: 'revise',
                series_id: recurringSeriesId,
                rule_id: revisedRuleId,
                rule_version_no: 2,
                cutover_at: '2026-12-08T12:00:00.123456+00:00',
                ...(request.operation === 'revise_fixed'
                    ? { first_occurrence_date: request.firstOccurrenceDate }
                    : {}),
                applied_revision: request.expectedSeriesRevision + 1,
                current_rule_id: revisedRuleId,
                current_series_revision: request.expectedSeriesRevision + 1,
                current_state: 'active',
                refresh_required: true,
                ...overrides,
            },
            error: null,
        });
    }

    function mockFixedResumeReceipt(
        expectedSeriesRevision: number,
        firstOccurrenceDate: string,
        overrides: Record<string, unknown> = {},
    ) {
        rpc.mockResolvedValueOnce({
            data: {
                operation: 'resume',
                series_id: recurringSeriesId,
                rule_id: revisedRuleId,
                rule_version_no: 2,
                cutover_at: '2026-12-08T12:00:00.123456+00:00',
                first_occurrence_date: firstOccurrenceDate,
                applied_revision: expectedSeriesRevision + 1,
                current_rule_id: revisedRuleId,
                current_series_revision: expectedSeriesRevision + 1,
                current_state: 'active',
                refresh_required: true,
                ...overrides,
            },
            error: null,
        });
    }

    function mockCompletionResumeReceipt(
        expectedSeriesRevision: number,
        retainedHead: boolean,
        overrides: Record<string, unknown> = {},
    ) {
        const appliedHeadId = retainedHead ? recurringTaskId : 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
        rpc.mockResolvedValueOnce({
            data: {
                operation: 'resume',
                mode: 'after_completion',
                series_id: recurringSeriesId,
                rule_id: revisedRuleId,
                rule_version_no: 2,
                activation_at: '2026-12-08T12:00:00.123456+00:00',
                applied_revision: expectedSeriesRevision + 1,
                applied_head_id: appliedHeadId,
                retained_head: retainedHead,
                created_task_id: retainedHead ? null : appliedHeadId,
                affected_task_ids: retainedHead ? [] : [appliedHeadId],
                current_rule_id: revisedRuleId,
                current_advancing_task_id: retainedHead ? recurringTaskId : appliedHeadId,
                current_series_revision: expectedSeriesRevision + 1,
                current_state: 'active',
                refresh_required: true,
                ...overrides,
            },
            error: null,
        });
    }

    const conversionTaskId = '66666666-6666-4666-8666-666666666666';

    const fixedConversionRule = {
        mode: 'fixed' as const,
        frequency: 'week' as const,
        interval: 2,
        weekdays: [1, 5] as const,
        anchorDate: '2026-12-07',
        endDate: null,
        dateField: 'planned_date' as const,
        timeZone: 'America/New_York',
        unfinishedPolicy: 'replace' as const,
    };

    const completionConversionRule = {
        mode: 'after_completion' as const,
        frequency: 'month' as const,
        interval: 1,
        anchorDate: '2026-12-08',
        dateField: 'due_date' as const,
        timeZone: 'UTC',
    };

    it('pauses an active series without changing pending or completed occurrence rows', async () => {
        await authenticateApiOnly();
        const pending = recurringTask('pending');
        const completed = {
            ...recurringTask('completed', 3),
            id: 'completed-series-history',
            planned_date: '2026-12-09',
            recurrence_index: 1,
            original_scheduled_date: '2026-12-09',
            original_available_at: '2026-12-09T00:00:00Z',
        } as Task;
        const beforeMetadata = {
            ...recurringMetadata(pending),
            slots: [
                ...recurringMetadata(pending).slots,
                {
                    ...recurringMetadata(pending).slots[0],
                    task_id: completed.id,
                    recurrence_index: 1,
                    outcome: 'completed',
                    original_scheduled_date: '2026-12-09',
                },
            ],
        };
        const pausedSeries = {
            ...recurringSeries,
            state: 'paused',
            generation_revision: 5,
        };
        const afterMetadata = {
            ...beforeMetadata,
            series: [pausedSeries],
            rules: [{ ...recurringRule, generation_until: '2026-12-08T12:00:00Z' }],
        };
        mockCoherentReadOnce([pending, completed], 'user-1', beforeMetadata);
        mockSeriesStateReceipt('pause');
        mockCoherentReadOnce([pending, completed], 'user-1', afterMetadata);

        await store.pauseRecurringSeries(recurringSeriesId);

        expect(rpc.mock.calls[1]).toEqual([
            'pause_recurring_series',
            {
                p_series_id: recurringSeriesId,
                p_request_id: expect.any(String),
                p_expected_series_revision: 4,
            },
        ]);
        expect(store.tasks().map((task) => task.id).sort()).toEqual(
            [pending.id, completed.id].sort(),
        );
        expect(store.tasks().find((task) => task.id === completed.id)).toMatchObject({
            is_done: true,
            recurrence_outcome: 'completed',
            recurrence_index: 1,
        });
        expect(update).not.toHaveBeenCalled();
    });

    it.each([
        ['active', 4],
        ['paused', 7],
    ] as const)('ends a %s series using its authoritative revision', async (state, revision) => {
        await authenticateApiOnly();
        const beforeSeries = {
            ...recurringSeries,
            state,
            generation_revision: revision,
        };
        const closedRule = {
            ...recurringRule,
            generation_until: state === 'paused' ? '2026-12-08T11:00:00Z' : null,
        };
        const afterSeries = {
            ...beforeSeries,
            state: 'ended',
            generation_revision: revision + 1,
        };
        const afterRule = {
            ...closedRule,
            generation_until: '2026-12-08T12:00:00Z',
        };
        mockCoherentReadOnce([], 'user-1', seriesStateMetadata(beforeSeries, false, closedRule));
        mockSeriesStateReceipt('end', {
            applied_revision: revision + 1,
            current_series_revision: revision + 1,
        });
        mockCoherentReadOnce([], 'user-1', seriesStateMetadata(afterSeries, false, afterRule));

        await store.endRecurringSeries(recurringSeriesId);

        expect(rpc.mock.calls[1]).toMatchObject([
            'end_recurring_series',
            {
                p_series_id: recurringSeriesId,
                p_expected_series_revision: revision,
            },
        ]);
        expect(store.recurrenceServerSnapshot()?.series[0]).toMatchObject({
            state: 'ended',
            generation_revision: revision + 1,
        });
    });

    it('sends a revision-checked Pause no-op when the series is already paused', async () => {
        await authenticateApiOnly();
        const pausedSeries = {
            ...recurringSeries,
            state: 'paused',
            generation_revision: 5,
        };
        const closedRule = { ...recurringRule, generation_until: '2026-12-08T12:00:00Z' };
        const metadata = seriesStateMetadata(pausedSeries, false, closedRule);
        mockCoherentReadOnce([], 'user-1', metadata);
        mockSeriesStateReceipt('pause', {
            applied_revision: 5,
            current_series_revision: 5,
        });
        mockCoherentReadOnce([], 'user-1', metadata);

        await store.pauseRecurringSeries(recurringSeriesId);

        expect(rpc.mock.calls[1][1]).toMatchObject({
            p_series_id: recurringSeriesId,
            p_expected_series_revision: 5,
        });
        expect(store.recurrenceServerSnapshot()?.series[0].generation_revision).toBe(5);
    });

    it('revises a fixed rule with a future slot while retaining its earlier calendar anchor and old tasks', async () => {
        await authenticateApiOnly();
        const existingTask = recurringTask('pending');
        const request = {
            operation: 'revise_fixed' as const,
            expectedSeriesRevision: 4,
            firstOccurrenceDate: '2026-12-21',
        };
        const afterSeries = {
            ...recurringSeries,
            current_rule_id: revisedRuleId,
            generation_revision: 5,
        };
        const newRule = {
            ...recurringRule,
            id: revisedRuleId,
            version_no: 2,
            frequency: fixedConversionRule.frequency,
            interval: fixedConversionRule.interval,
            weekdays: fixedConversionRule.weekdays,
            anchor_date: fixedConversionRule.anchorDate,
            generation_from: '2026-12-08T12:00:00.123456+00:00',
        };
        mockCoherentReadOnce([existingTask], 'user-1', recurringMetadata(existingTask));
        mockRuleRevisionReceipt(request);
        mockCoherentReadOnce([existingTask], 'user-1', {
            series: [afterSeries],
            rules: [recurringRule, newRule],
            slots: recurringMetadata(existingTask).slots,
        });

        await store.reviseFixedRecurringRule(
            recurringSeriesId,
            request.firstOccurrenceDate,
            fixedConversionRule,
        );

        expect(rpc.mock.calls.find(([name]) => name === 'revise_recurring_rule')?.[1]).toEqual({
            p_series_id: recurringSeriesId,
            p_request_id: expect.stringMatching(/^[\da-f-]{36}$/i),
            p_expected_series_revision: 4,
            p_first_occurrence_date: request.firstOccurrenceDate,
            p_rule: expect.objectContaining({
                mode: 'fixed',
                anchor_date: '2026-12-07',
                frequency: 'week',
                interval: 2,
            }),
        });
        expect(store.tasks()[0]).toEqual(existingTask);
        expect(store.recurrenceServerSnapshot()?.rules.map((rule) => rule.id)).toEqual([
            recurringRuleId,
            revisedRuleId,
        ]);
        expect(store.mutating()).toBe(false);
        expect(update).not.toHaveBeenCalled();
    });

    it('allows a fixed revision anchor before its selected first-occurrence weekday', async () => {
        await authenticateApiOnly();
        const existingTask = recurringTask('pending');
        const thursdayRule = {
            ...fixedConversionRule,
            weekdays: [4] as const,
        };
        const firstOccurrenceDate = '2026-12-10';
        const afterSeries = {
            ...recurringSeries,
            current_rule_id: revisedRuleId,
            generation_revision: 5,
        };
        const newRule = {
            ...recurringRule,
            id: revisedRuleId,
            version_no: 2,
            frequency: 'week',
            interval: 2,
            weekdays: [4],
            anchor_date: thursdayRule.anchorDate,
            generation_from: '2026-12-08T12:00:00.123456+00:00',
        };
        mockCoherentReadOnce([existingTask], 'user-1', recurringMetadata(existingTask));
        mockRuleRevisionReceipt({
            operation: 'revise_fixed',
            expectedSeriesRevision: 4,
            firstOccurrenceDate,
        });
        mockCoherentReadOnce([existingTask], 'user-1', {
            series: [afterSeries],
            rules: [recurringRule, newRule],
            slots: recurringMetadata(existingTask).slots,
        });

        await store.reviseFixedRecurringRule(recurringSeriesId, firstOccurrenceDate, thursdayRule);

        expect(rpc.mock.calls.find(([name]) => name === 'revise_recurring_rule')?.[1]).toMatchObject(
            {
                p_first_occurrence_date: firstOccurrenceDate,
                p_rule: {
                    frequency: 'week',
                    interval: 2,
                    weekdays: [4],
                    anchor_date: '2026-12-07',
                },
            },
        );
        expect(store.tasks()[0]).toEqual(existingTask);
    });

    it('revises a completion rule with a generated pending head without changing its chain', async () => {
        await authenticateApiOnly();
        const predecessorId = '77777777-7777-4777-8777-777777777777';
        const headId = '88888888-8888-4888-8888-888888888888';
        const predecessor = completionBasedTask(
            predecessorId,
            'completed',
            0,
            '2026-12-08',
            6,
            '2026-12-08T12:00:00Z',
        );
        const head = completionBasedTask(
            headId,
            'pending',
            1,
            '2026-12-09',
            5,
            null,
            predecessorId,
        );
        const chain = [predecessor, head];
        const before = completionBasedMetadata(chain, 4, head.id);
        const afterSeries = {
            ...before.series[0],
            current_rule_id: revisedRuleId,
            generation_revision: 5,
        };
        const newRule = {
            ...before.rules[0],
            id: revisedRuleId,
            version_no: 2,
            frequency: completionConversionRule.frequency,
            interval: completionConversionRule.interval,
            anchor_date: completionConversionRule.anchorDate,
            date_field: completionConversionRule.dateField,
            timezone: completionConversionRule.timeZone,
            generation_from: '2026-12-08T12:00:00.123456+00:00',
        };
        mockCoherentReadOnce(chain, 'user-1', before);
        mockRuleRevisionReceipt({ operation: 'revise_completion', expectedSeriesRevision: 4 });
        mockCoherentReadOnce(chain, 'user-1', {
            series: [afterSeries],
            rules: [before.rules[0], newRule],
            slots: before.slots,
        });

        await store.reviseCompletionRecurringRule(recurringSeriesId, completionConversionRule);

        const call = rpc.mock.calls.find(
            ([name]) => name === 'revise_completion_recurring_rule',
        );
        expect(call?.[1]).toMatchObject({
            p_series_id: recurringSeriesId,
            p_expected_series_revision: 4,
            p_rule: {
                mode: 'after_completion',
                anchor_date: completionConversionRule.anchorDate,
                unfinished_policy: null,
            },
        });
        expect(call?.[1]).not.toHaveProperty('p_first_occurrence_date');
        expect(store.tasks()).toEqual(chain);
        expect(
            store
                .tasks()
                .map((task) => (task as Task & { recurrence_rule_id: string }).recurrence_rule_id),
        ).toEqual([recurringRuleId, recurringRuleId]);
        expect(store.tasks()[0]).toMatchObject({
            recurrence_outcome: 'completed',
            recurrence_advanced_at: '2026-12-08T12:00:00Z',
        });
        expect(store.tasks()[1]).toMatchObject({
            recurrence_outcome: 'pending',
            recurrence_advanced_at: null,
            generated_from_task_id: predecessorId,
        });
        expect(store.recurrenceServerSnapshot()?.series[0]).toMatchObject({
            advancing_task_id: head.id,
            current_rule_id: revisedRuleId,
        });
        expect(store.mutating()).toBe(false);
        expect(update).not.toHaveBeenCalled();
    });

    it('rejects inactive or mode-changing rule edits before dispatch', async () => {
        await authenticateApiOnly();
        const pausedFixedSeries = { ...recurringSeries, state: 'paused' };
        mockCoherentReadOnce([], 'user-1', seriesStateMetadata(pausedFixedSeries));
        await expect(
            store.reviseFixedRecurringRule(
                recurringSeriesId,
                '2026-12-21',
                fixedConversionRule,
            ),
        ).rejects.toThrow('Only Active recurring series can have their rule revised.');

        const activeCompletionSeries = { ...recurringSeries, mode: 'after_completion' };
        mockCoherentReadOnce(
            [],
            'user-1',
            seriesStateMetadata(activeCompletionSeries, false, {
                ...recurringRule,
                mode: 'after_completion',
                unfinished_policy: null,
            }),
        );
        await expect(
            store.reviseFixedRecurringRule(
                recurringSeriesId,
                '2026-12-21',
                fixedConversionRule,
            ),
        ).rejects.toThrow('A recurring rule revision cannot change the series mode.');
        expect(rpc.mock.calls.some(([name]) => name === 'revise_recurring_rule')).toBe(false);
    });

    it('requires a visible, pending, unadvanced completion head without a successor', async () => {
        await authenticateApiOnly();
        const missingHeadSeries = {
            ...recurringSeries,
            mode: 'after_completion',
            advancing_task_id: null,
        };
        mockCoherentReadOnce([], 'user-1', {
            series: [missingHeadSeries],
            rules: [{ ...recurringRule, mode: 'after_completion', unfinished_policy: null }],
        });
        await expect(
            store.reviseCompletionRecurringRule(recurringSeriesId, completionConversionRule),
        ).rejects.toThrow('A valid pending advancing head is required to revise this series.');

        const consumedHead = completionBasedTask(
            recurringTaskId,
            'pending',
            0,
            '2026-12-08',
            6,
            '2026-12-08T12:00:00Z',
        );
        mockCoherentReadOnce(
            [consumedHead],
            'user-1',
            completionBasedMetadata([consumedHead], 4, consumedHead.id),
        );
        await expect(
            store.reviseCompletionRecurringRule(recurringSeriesId, completionConversionRule),
        ).rejects.toThrow('A valid pending advancing head is required to revise this series.');

        const completedHead = completionBasedTask(
            recurringTaskId,
            'completed',
            0,
            '2026-12-08',
            6,
            '2026-12-08T12:00:00Z',
        );
        mockCoherentReadOnce(
            [completedHead],
            'user-1',
            completionBasedMetadata([completedHead], 4, completedHead.id),
        );
        await expect(
            store.reviseCompletionRecurringRule(recurringSeriesId, completionConversionRule),
        ).rejects.toThrow('Inconsistent recurrence snapshot: series');
        expect(
            rpc.mock.calls.some(([name]) => name === 'revise_completion_recurring_rule'),
        ).toBe(false);
    });

    it('supports a series found only on the bounded management page', async () => {
        await authenticateApiOnly();
        const managementOnly = seriesStateMetadata(recurringSeries, true, recurringRule);
        mockCoherentReadOnce([], 'user-1', managementOnly);
        mockRuleRevisionReceipt({
            operation: 'revise_fixed',
            expectedSeriesRevision: 4,
            firstOccurrenceDate: '2026-12-21',
        });
        mockCoherentReadOnce([]);

        await store.reviseFixedRecurringRule(
            recurringSeriesId,
            '2026-12-21',
            fixedConversionRule,
        );

        expect(rpc.mock.calls.some(([name]) => name === 'revise_recurring_rule')).toBe(true);
        expect(store.mutating()).toBe(false);
    });

    it('resumes fixed recurrence with a retained Monday anchor and a Thursday first slot', async () => {
        await authenticateApiOnly();
        const existing = recurringTask('pending');
        const pausedSeries = { ...recurringSeries, state: 'paused' };
        const closedRule = {
            ...recurringRule,
            generation_until: '2026-12-08T12:00:00.123456+00:00',
        };
        const before = {
            ...recurringMetadata(existing),
            series: [pausedSeries],
            rules: [closedRule],
        };
        const afterSeries = {
            ...pausedSeries,
            state: 'active',
            current_rule_id: revisedRuleId,
            generation_revision: 5,
        };
        const resumedRule = {
            ...closedRule,
            id: revisedRuleId,
            version_no: 2,
            frequency: 'week',
            interval: 2,
            weekdays: [4],
            anchor_date: '2026-12-07',
            generation_until: null,
            generation_from: '2026-12-08T12:00:00.123456+00:00',
        };
        mockCoherentReadOnce([existing], 'user-1', before);
        mockFixedResumeReceipt(4, '2026-12-10');
        mockCoherentReadOnce([existing], 'user-1', {
            series: [afterSeries],
            rules: [closedRule, resumedRule],
            slots: before.slots,
        });

        await store.resumeFixedRecurringSeries(recurringSeriesId, '2026-12-10', {
            ...fixedConversionRule,
            weekdays: [4],
        });

        expect(rpc.mock.calls.find(([name]) => name === 'resume_recurring_series')?.[1]).toMatchObject({
            p_series_id: recurringSeriesId,
            p_expected_series_revision: 4,
            p_first_occurrence_date: '2026-12-10',
            p_rule: { anchor_date: '2026-12-07', weekdays: [4], interval: 2 },
        });
        expect(store.tasks()).toEqual([existing]);
        expect(store.recurrenceServerSnapshot()?.series[0]).toMatchObject({
            state: 'active',
            current_rule_id: revisedRuleId,
        });
        expect(store.mutating()).toBe(false);
        expect(update).not.toHaveBeenCalled();
    });

    it('retains a generated completion head without rewriting either task', async () => {
        await authenticateApiOnly();
        const predecessorId = '77777777-7777-4777-8777-777777777777';
        const predecessor = completionBasedTask(
            predecessorId,
            'completed',
            0,
            '2026-12-08',
            6,
            '2026-12-08T12:00:00Z',
        );
        const head = completionBasedTask(
            recurringTaskId,
            'pending',
            1,
            '2026-12-09',
            5,
            null,
            predecessorId,
        );
        const pausedSeries = { ...recurringSeries, state: 'paused' };
        const oldRule = {
            ...recurringRule,
            mode: 'after_completion',
            unfinished_policy: null,
            generation_until: '2026-12-08T12:00:00.123456+00:00',
        };
        const base = completionBasedMetadata([predecessor, head], 4, head.id);
        const before = {
            ...base,
            series: [{ ...base.series[0], state: pausedSeries.state }],
            rules: [{ ...base.rules[0], generation_until: oldRule.generation_until }],
        };
        const afterSeries = {
            ...before.series[0],
            state: 'active',
            current_rule_id: revisedRuleId,
            generation_revision: 5,
        };
        const resumedRule = {
            ...oldRule,
            id: revisedRuleId,
            version_no: 2,
            anchor_date: completionConversionRule.anchorDate,
            generation_from: '2026-12-08T12:00:00.123456+00:00',
            generation_until: null,
        };
        mockCoherentReadOnce([predecessor, head], 'user-1', before);
        mockCompletionResumeReceipt(4, true);
        mockCoherentReadOnce([predecessor, head], 'user-1', {
            series: [afterSeries],
            rules: [oldRule, resumedRule],
            slots: before.slots,
        });

        await store.resumeCompletionRecurringSeries(recurringSeriesId, {
            kind: 'retain_head',
            expectedHeadId: head.id,
            rule: completionConversionRule,
        });

        expect(
            rpc.mock.calls.find(([name]) => name === 'resume_completion_recurring_series')?.[1],
        ).toMatchObject({
            p_expected_head_id: head.id,
            p_restart_date: null,
        });
        expect(store.tasks()).toHaveLength(2);
        expect(store.tasks()).toEqual(expect.arrayContaining([predecessor, head]));
        expect(store.tasks().find((task) => task.id === head.id)).toMatchObject({
            generated_from_task_id: predecessorId,
            recurrence_rule_id: recurringRuleId,
            original_scheduled_date: '2026-12-09',
            recurrence_advanced_at: null,
        });
        expect(store.mutating()).toBe(false);
        expect(update).not.toHaveBeenCalled();
    });

    it('preserves the completed witness and server-created root against an overlapping stale read', async () => {
        await authenticateApiOnly();
        const witness = completionBasedTask(
            recurringTaskId,
            'completed',
            0,
            '2026-12-08',
            6,
            '2026-12-08T12:00:00Z',
        );
        const base = completionBasedMetadata([witness], 4, null);
        const before = {
            ...base,
            series: [{ ...base.series[0], state: 'paused' }],
            rules: [
                { ...base.rules[0], generation_until: '2026-12-08T12:00:00.123456+00:00' },
            ],
        };
        mockCoherentReadOnce([witness], 'user-1', before);
        const resumeRpc = pendingRpc();
        const resume = store.resumeCompletionRecurringSeries(recurringSeriesId, {
            kind: 'restart_headless',
            restartDate: '2026-12-10',
            rule: completionConversionRule,
        });
        await resumeRpc.started;

        expect(store.tasks()).toEqual([witness]);
        expect(update).not.toHaveBeenCalled();

        const rootId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
        const root = {
            ...completionBasedTask(rootId, 'pending', 0, '2026-12-10', 1),
            recurrence_rule_id: revisedRuleId,
            recurrence_calendar_anchor_date: completionConversionRule.anchorDate,
            original_available_at: '2026-12-10T05:00:00Z',
        } as Task;
        const afterSeries = {
            ...before.series[0],
            state: 'active',
            current_rule_id: revisedRuleId,
            generation_revision: 5,
            advancing_task_id: rootId,
            last_generated_rule_id: revisedRuleId,
            last_generated_index: 0,
        };
        const resumedRule = {
            ...before.rules[0],
            id: revisedRuleId,
            version_no: 2,
            generation_from: '2026-12-08T12:00:00.123456+00:00',
            generation_until: null,
        };
        const rootSlot = {
            ...before.slots[0],
            task_id: rootId,
            rule_id: revisedRuleId,
            recurrence_index: 0,
            outcome: 'pending',
            recurrence_advanced_at: null,
            original_scheduled_date: '2026-12-10',
        };
        const staleRead = pendingRpc();
        const staleRefresh = store.refreshTasks();
        await staleRead.started;

        mockCoherentReadOnce([witness, root], 'user-1', {
            series: [afterSeries],
            rules: [before.rules[0], resumedRule],
            slots: [before.slots[0], rootSlot],
        });
        resumeRpc.request.resolve({
            data: {
                operation: 'resume',
                mode: 'after_completion',
                series_id: recurringSeriesId,
                rule_id: revisedRuleId,
                rule_version_no: 2,
                activation_at: '2026-12-08T12:00:00.123456+00:00',
                applied_revision: 5,
                applied_head_id: rootId,
                retained_head: false,
                created_task_id: rootId,
                affected_task_ids: [rootId],
                current_rule_id: revisedRuleId,
                current_advancing_task_id: rootId,
                current_series_revision: 5,
                current_state: 'active',
                refresh_required: true,
            },
            error: null,
        });

        await resume;
        expect(store.tasks().map(({ id }) => id)).toEqual(expect.arrayContaining([witness.id, root.id]));
        expect(store.tasks()).toHaveLength(2);
        expect(store.recurrenceServerSnapshot()?.tasks.map(({ id }) => id)).toEqual([
            witness.id,
            root.id,
        ]);
        expect(store.recurrenceServerSnapshot()?.materializedSlots.map(({ taskId }) => taskId)).toEqual([
            witness.id,
            root.id,
        ]);

        staleRead.request.resolve({
            data: coherentResponse([witness], 'user-1', before),
            error: null,
        });
        await expect(staleRefresh).resolves.toBe(false);
        expect(store.tasks().map(({ id }) => id)).toContain(root.id);
        expect(store.recurrenceServerSnapshot()?.tasks.map(({ id }) => id)).toContain(root.id);
        expect(store.recurrenceServerSnapshot()?.materializedSlots.map(({ taskId }) => taskId)).toContain(
            root.id,
        );
        expect(store.mutating()).toBe(false);
        expect(update).not.toHaveBeenCalled();
    });

    it('keeps retained-head and headless-restart intentions explicit at preflight', async () => {
        await authenticateApiOnly();
        const currentHead = completionBasedTask(
            recurringTaskId,
            'pending',
            0,
            '2026-12-09',
            5,
        );
        const base = completionBasedMetadata([currentHead], 4, currentHead.id);
        const metadata = {
            ...base,
            series: [{ ...base.series[0], state: 'paused' }],
            rules: [
                { ...base.rules[0], generation_until: '2026-12-08T12:00:00.123456+00:00' },
            ],
        };
        mockCoherentReadOnce([currentHead], 'user-1', metadata);
        await expect(
            store.resumeCompletionRecurringSeries(recurringSeriesId, {
                kind: 'retain_head',
                expectedHeadId: '88888888-8888-4888-8888-888888888888',
                rule: completionConversionRule,
            }),
        ).rejects.toThrow('The retained completion head changed; refresh before resuming.');

        mockCoherentReadOnce([currentHead], 'user-1', metadata);
        await expect(
            store.resumeCompletionRecurringSeries(recurringSeriesId, {
                kind: 'restart_headless',
                restartDate: '2026-12-10',
                rule: completionConversionRule,
            }),
        ).rejects.toThrow('A completion head now exists; the explicit headless restart is stale.');
        expect(
            rpc.mock.calls.some(([name]) => name === 'resume_completion_recurring_series'),
        ).toBe(false);
    });

    it.each(['active', 'ended'] as const)(
        'rejects a fresh fixed Resume while the series is %s',
        async (state) => {
            await authenticateApiOnly();
            const series = { ...recurringSeries, state };
            mockCoherentReadOnce([], 'user-1', seriesStateMetadata(series));

            await expect(
                store.resumeFixedRecurringSeries(
                    recurringSeriesId,
                    '2026-12-10',
                    fixedConversionRule,
                ),
            ).rejects.toThrow('Only Paused recurring series can Resume.');
            expect(rpc.mock.calls.some(([name]) => name === 'resume_recurring_series')).toBe(false);
        },
    );

    it.each(['active', 'ended'] as const)(
        'rejects a fresh completion Resume while the series is %s',
        async (state) => {
            await authenticateApiOnly();
            const series = {
                ...recurringSeries,
                state,
                mode: 'after_completion',
                advancing_task_id: null,
            };
            const rule = {
                ...recurringRule,
                mode: 'after_completion',
                unfinished_policy: null,
            };
            mockCoherentReadOnce([], 'user-1', seriesStateMetadata(series, false, rule));

            await expect(
                store.resumeCompletionRecurringSeries(recurringSeriesId, {
                    kind: 'restart_headless',
                    restartDate: '2026-12-10',
                    rule: completionConversionRule,
                }),
            ).rejects.toThrow('Only Paused recurring series can Resume.');
            expect(
                rpc.mock.calls.some(([name]) => name === 'resume_completion_recurring_series'),
            ).toBe(false);
        },
    );

    it('coalesces a duplicate fixed Resume and blocks concurrent Pause on the same series', async () => {
        await authenticateApiOnly();
        const existing = recurringTask('pending');
        const pausedSeries = { ...recurringSeries, state: 'paused' };
        const closedRule = {
            ...recurringRule,
            generation_until: '2026-12-08T12:00:00.123456+00:00',
        };
        const before = {
            ...recurringMetadata(existing),
            series: [pausedSeries],
            rules: [closedRule],
        };
        const afterSeries = {
            ...pausedSeries,
            state: 'active',
            current_rule_id: revisedRuleId,
            generation_revision: 5,
        };
        const resumedRule = {
            ...closedRule,
            id: revisedRuleId,
            version_no: 2,
            generation_until: null,
            generation_from: '2026-12-08T12:00:00.123456+00:00',
        };
        mockCoherentReadOnce([existing], 'user-1', before);
        const pending = pendingRpc();
        const resumeA = store.resumeFixedRecurringSeries(
            recurringSeriesId,
            '2026-12-10',
            fixedConversionRule,
        );
        await pending.started;
        const resumeB = store.resumeFixedRecurringSeries(
            recurringSeriesId,
            '2026-12-10',
            fixedConversionRule,
        );
        await expect(store.pauseRecurringSeries(recurringSeriesId)).rejects.toThrow(
            'A different recurring operation is already in progress.',
        );
        mockCoherentReadOnce([existing], 'user-1', {
            series: [afterSeries],
            rules: [closedRule, resumedRule],
            slots: before.slots,
        });
        pending.request.resolve({
            data: {
                operation: 'resume',
                series_id: recurringSeriesId,
                rule_id: revisedRuleId,
                rule_version_no: 2,
                cutover_at: '2026-12-08T12:00:00.123456+00:00',
                first_occurrence_date: '2026-12-10',
                applied_revision: 5,
                current_rule_id: revisedRuleId,
                current_series_revision: 5,
                current_state: 'active',
                refresh_required: true,
            },
            error: null,
        });

        await Promise.all([resumeA, resumeB]);
        expect(rpc.mock.calls.filter(([name]) => name === 'resume_recurring_series')).toHaveLength(1);
        expect(rpc.mock.calls.some(([name]) => name === 'pause_recurring_series')).toBe(false);
        expect(store.mutating()).toBe(false);
    });

    it('retries an uncertain headless restart unchanged after a head appears', async () => {
        await authenticateApiOnly();
        const witness = completionBasedTask(
            recurringTaskId,
            'completed',
            0,
            '2026-12-08',
            6,
            '2026-12-08T12:00:00Z',
        );
        const beforeBase = completionBasedMetadata([witness], 4, null);
        const before = {
            ...beforeBase,
            series: [{ ...beforeBase.series[0], state: 'paused' }],
            rules: [
                { ...beforeBase.rules[0], generation_until: '2026-12-08T12:00:00.123456+00:00' },
            ],
        };
        mockCoherentReadOnce([witness], 'user-1', before);
        const uncertainRpc = pendingRpc();
        const intention = {
            kind: 'restart_headless' as const,
            restartDate: '2026-12-10',
            rule: completionConversionRule,
        };
        const initial = store.resumeCompletionRecurringSeries(recurringSeriesId, intention);
        await uncertainRpc.started;
        const originalParameters = rpc.mock.calls.find(
            ([name]) => name === 'resume_completion_recurring_series',
        )?.[1];
        mockCoherentReadOnce([witness], 'user-1', before);
        uncertainRpc.request.reject(new Error('Connection closed after dispatch'));
        await expect(initial).rejects.toThrow('Connection closed after dispatch');

        const currentHeadId = '99999999-9999-4999-8999-999999999999';
        const laterRuleId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
        const currentHead = {
            ...completionBasedTask(
                currentHeadId,
                'pending',
                1,
                '2026-12-11',
                1,
                null,
                recurringTaskId,
            ),
            recurrence_rule_id: laterRuleId,
        } as Task;
        const currentBase = completionBasedMetadata([currentHead], 6, currentHeadId);
        const changedState = {
            ...currentBase,
            series: [
                {
                    ...currentBase.series[0],
                    state: 'active',
                    current_rule_id: laterRuleId,
                    generation_revision: 6,
                    last_generated_rule_id: laterRuleId,
                    last_generated_index: 1,
                },
            ],
            rules: [
                {
                    ...currentBase.rules[0],
                    id: laterRuleId,
                    version_no: 3,
                    generation_from: '2026-12-08T12:00:00.123456+00:00',
                },
            ],
            slots: [{ ...currentBase.slots[0], rule_id: laterRuleId, recurrence_index: 1 }],
        };
        mockCoherentReadOnce([currentHead], 'user-1', changedState);
        mockCompletionResumeReceipt(4, false, {
            current_rule_id: laterRuleId,
            current_advancing_task_id: currentHeadId,
            current_series_revision: 6,
            current_state: 'active',
        });
        mockCoherentReadOnce([currentHead], 'user-1', changedState);
        await store.retryRecurringSeriesResume(recurringSeriesId);

        const resumeCalls = rpc.mock.calls.filter(
            ([name]) => name === 'resume_completion_recurring_series',
        );
        expect(resumeCalls).toHaveLength(2);
        expect(resumeCalls[1][1]).toEqual(originalParameters);
        expect(resumeCalls[1][1]).toMatchObject({
            p_expected_series_revision: 4,
            p_expected_head_id: null,
            p_restart_date: '2026-12-10',
        });
        expect(store.tasks()).toEqual([currentHead]);
        expect(store.mutating()).toBe(false);
    });

    it('replays an acknowledged fixed Resume after refresh failure with its original identity', async () => {
        await authenticateApiOnly();
        const pausedSeries = { ...recurringSeries, state: 'paused' };
        const oldRule = {
            ...recurringRule,
            generation_until: '2026-12-08T12:00:00.123456+00:00',
        };
        mockCoherentReadOnce([], 'user-1', seriesStateMetadata(pausedSeries, false, oldRule));
        mockFixedResumeReceipt(4, '2026-12-10');
        mockCoherentReadErrorOnce(new Error('Resume refresh unavailable'));
        mockCoherentReadErrorOnce(new Error('Resume recovery unavailable'));

        await expect(
            store.resumeFixedRecurringSeries(recurringSeriesId, '2026-12-10', fixedConversionRule),
        ).rejects.toThrow('Resume refresh unavailable');

        const originalCall = rpc.mock.calls.find(([name]) => name === 'resume_recurring_series');
        const currentSeries = {
            ...pausedSeries,
            state: 'ended',
            current_rule_id: revisedRuleId,
            generation_revision: 7,
        };
        const currentRule = {
            ...oldRule,
            id: revisedRuleId,
            version_no: 2,
            generation_from: '2026-12-08T12:00:00.123456+00:00',
            generation_until: '2026-12-09T12:00:00.123456+00:00',
        };
        mockCoherentReadOnce([], 'user-1', seriesStateMetadata(currentSeries, false, currentRule));
        mockFixedResumeReceipt(4, '2026-12-10', {
            current_rule_id: revisedRuleId,
            current_series_revision: 7,
            current_state: 'ended',
        });
        mockCoherentReadOnce([], 'user-1', seriesStateMetadata(currentSeries, false, currentRule));
        await store.retryRecurringSeriesResume(recurringSeriesId);

        const resumeCalls = rpc.mock.calls.filter(([name]) => name === 'resume_recurring_series');
        expect(resumeCalls).toHaveLength(2);
        expect(resumeCalls[1][1]).toEqual(originalCall?.[1]);
        expect(resumeCalls[1][1]).toMatchObject({
            p_expected_series_revision: 4,
            p_first_occurrence_date: '2026-12-10',
        });
        expect(store.recurrenceServerSnapshot()?.series[0]).toMatchObject({
            state: 'ended',
            current_rule_id: revisedRuleId,
            generation_revision: 7,
        });
        expect(store.mutating()).toBe(false);
    });

    it.each([
        ['logout', null],
        ['account switch', 'user-2'],
        ['same-account reauthentication', 'user-1'],
    ] as const)(
        'does not publish a late Resume receipt after %s',
        async (sessionChange, nextUserId) => {
            await authenticateApiOnly();
            const pausedSeries = { ...recurringSeries, state: 'paused' };
            mockCoherentReadOnce([], 'user-1', seriesStateMetadata(pausedSeries));
            const resumeRpc = pendingRpc();
            const resume = store.resumeFixedRecurringSeries(
                recurringSeriesId,
                '2026-12-10',
                fixedConversionRule,
            );
            await resumeRpc.started;

            if (sessionChange === 'same-account reauthentication') {
                mockCoherentReadOnce([], 'user-1');
                userId.set(null);
                TestBed.tick();
                userId.set(nextUserId);
            } else {
                if (nextUserId) mockCoherentReadOnce([], nextUserId);
                userId.set(nextUserId);
            }
            TestBed.tick();
            if (nextUserId) {
                await vi.waitFor(() =>
                    expect(store.recurrenceServerSnapshot()?.ownerId).toBe(nextUserId),
                );
            }
            resumeRpc.request.resolve({
                data: {
                    operation: 'resume',
                    series_id: recurringSeriesId,
                    rule_id: revisedRuleId,
                    rule_version_no: 2,
                    cutover_at: '2026-12-08T12:00:00.123456+00:00',
                    first_occurrence_date: '2026-12-10',
                    applied_revision: 5,
                    current_rule_id: revisedRuleId,
                    current_series_revision: 5,
                    current_state: 'active',
                    refresh_required: true,
                },
                error: null,
            });

            await expect(resume).rejects.toThrow('Mutation cancelled: session changed');
            expect(store.recurrenceServerSnapshot()?.ownerId ?? null).toBe(nextUserId);
            expect(store.mutating()).toBe(false);
        },
    );

    it('keeps Resume disabled by default and outside API-only synchronization', async () => {
        await authenticateForCreation();

        await expect(
            store.resumeFixedRecurringSeries(
                recurringSeriesId,
                '2026-12-10',
                fixedConversionRule,
            ),
        ).rejects.toThrow('Recurring series actions are disabled.');
        TestBed.inject(TASK_SYNC_CONFIG).recurrenceReadEnabled = true;
        await expect(
            store.resumeCompletionRecurringSeries(recurringSeriesId, {
                kind: 'restart_headless',
                restartDate: '2026-12-10',
                rule: completionConversionRule,
            }),
        ).rejects.toThrow('Recurring series actions require API-only synchronization.');
        expect(
            rpc.mock.calls.some(
                ([name]) =>
                    name === 'resume_recurring_series' ||
                    name === 'resume_completion_recurring_series',
            ),
        ).toBe(false);
    });

    it('coalesces identical revisions and blocks conflicting series and occurrence actions', async () => {
        await authenticateApiOnly();
        const task = recurringTask('pending');
        const afterSeries = {
            ...recurringSeries,
            current_rule_id: revisedRuleId,
            generation_revision: 5,
        };
        const afterMetadata = {
            series: [afterSeries],
            rules: [recurringRule, { ...recurringRule, id: revisedRuleId, version_no: 2 }],
            slots: recurringMetadata(task).slots,
        };
        mockCoherentReadOnce([task], 'user-1', recurringMetadata(task));
        const revisionRpc = pendingRpc();
        const first = store.reviseFixedRecurringRule(
            recurringSeriesId,
            '2026-12-21',
            fixedConversionRule,
        );
        const duplicate = store.reviseFixedRecurringRule(
            recurringSeriesId,
            '2026-12-21',
            fixedConversionRule,
        );
        await revisionRpc.started;

        await expect(store.endRecurringSeries(recurringSeriesId)).rejects.toThrow(
            'A different recurring operation is already in progress.',
        );
        mockCoherentReadOnce([task], 'user-1', recurringMetadata(task));
        await expect(store.toggleDone(task)).rejects.toThrow(
            'Another outcome for this series is already in progress.',
        );
        expect(store.mutating()).toBe(true);

        mockCoherentReadOnce([task], 'user-1', afterMetadata);
        revisionRpc.request.resolve({
            data: {
                operation: 'revise',
                series_id: recurringSeriesId,
                rule_id: revisedRuleId,
                rule_version_no: 2,
                cutover_at: '2026-12-08T12:00:00.123456+00:00',
                first_occurrence_date: '2026-12-21',
                applied_revision: 5,
                current_rule_id: revisedRuleId,
                current_series_revision: 5,
                current_state: 'active',
                refresh_required: true,
            },
            error: null,
        });
        await Promise.all([first, duplicate]);

        expect(store.mutating()).toBe(false);
        expect(rpc.mock.calls.filter(([name]) => name === 'revise_recurring_rule')).toHaveLength(1);
        expect(rpc.mock.calls.some(([name]) => name === 'end_recurring_series')).toBe(false);
    });

    it('replays uncertain fixed revisions with frozen rule parameters despite later End and rule changes', async () => {
        await authenticateApiOnly();
        const mutableWeekdays: (1 | 5)[] = [1, 5];
        const suppliedRule = { ...fixedConversionRule, weekdays: mutableWeekdays };
        const earlierMetadata = seriesStateMetadata();
        const laterRuleId = '66666666-6666-4666-8666-666666666666';
        const laterRule = { ...recurringRule, id: laterRuleId, version_no: 3 };
        const laterSeries = {
            ...recurringSeries,
            state: 'ended',
            current_rule_id: laterRuleId,
            generation_revision: 6,
        };
        const laterMetadata = { series: [laterSeries], rules: [laterRule] };
        mockCoherentReadOnce([], 'user-1', earlierMetadata);
        rpc.mockRejectedValueOnce(new Error('rule revision response lost'));
        mockCoherentReadOnce([], 'user-1', laterMetadata);

        await expect(
            store.reviseFixedRecurringRule(recurringSeriesId, '2026-12-21', suppliedRule),
        ).rejects.toThrow('rule revision response lost');
        expect(store.mutating()).toBe(false);
        const originalCall = rpc.mock.calls.find(([name]) => name === 'revise_recurring_rule');
        expect(originalCall?.[1]).toMatchObject({
            p_expected_series_revision: 4,
            p_first_occurrence_date: '2026-12-21',
            p_rule: { weekdays: [1, 5], anchor_date: '2026-12-07' },
        });

        mutableWeekdays.splice(1, 1);
        mockCoherentReadOnce([], 'user-1', laterMetadata);
        mockRuleRevisionReceipt(
            {
                operation: 'revise_fixed',
                expectedSeriesRevision: 4,
                firstOccurrenceDate: '2026-12-21',
            },
            {
                current_rule_id: laterRuleId,
                current_series_revision: 6,
                current_state: 'ended',
            },
        );
        mockCoherentReadOnce([], 'user-1', laterMetadata);
        await store.retryRecurringSeriesRuleRevision(recurringSeriesId);

        const revisionCalls = rpc.mock.calls.filter(([name]) => name === 'revise_recurring_rule');
        expect(revisionCalls).toHaveLength(2);
        expect(revisionCalls[1][1]).toEqual(originalCall?.[1]);
        expect(store.recurrenceServerSnapshot()?.rules.map((rule) => rule.id)).toEqual([
            laterRuleId,
        ]);
        expect(store.mutating()).toBe(false);
    });

    it('replays the same rule receipt after a superseded refresh and failed recovery read', async () => {
        await authenticateApiOnly();
        const request = {
            operation: 'revise_fixed' as const,
            expectedSeriesRevision: 4,
            firstOccurrenceDate: '2026-12-21',
        };
        mockCoherentReadOnce([], 'user-1', seriesStateMetadata());
        mockRuleRevisionReceipt(request);
        const postReceiptRead = pendingRpc();
        const revision = store.reviseFixedRecurringRule(
            recurringSeriesId,
            request.firstOccurrenceDate,
            fixedConversionRule,
        );
        await postReceiptRead.started;

        mockCoherentReadOnce([]);
        await store.refreshTasks();
        rpc.mockRejectedValueOnce(new Error('recovery read failed'));
        postReceiptRead.request.resolve({ data: coherentResponse([]), error: null });
        await expect(revision).rejects.toThrow('coherent refresh');
        expect(store.mutating()).toBe(false);
        const originalCall = rpc.mock.calls.find(([name]) => name === 'revise_recurring_rule');

        mockCoherentReadOnce([], 'user-1', seriesStateMetadata());
        mockRuleRevisionReceipt(request);
        mockCoherentReadOnce([]);
        await store.retryRecurringSeriesRuleRevision(recurringSeriesId);

        const revisionCalls = rpc.mock.calls.filter(([name]) => name === 'revise_recurring_rule');
        expect(revisionCalls).toHaveLength(2);
        expect(revisionCalls[1][1]).toEqual(originalCall?.[1]);
        expect(store.mutating()).toBe(false);
    });

    it('keeps a rule receipt acknowledged when its first coherent read fails and recovery publishes a later state', async () => {
        await authenticateApiOnly();
        const laterRuleId = '66666666-6666-4666-8666-666666666666';
        const laterSeries = {
            ...recurringSeries,
            state: 'paused',
            current_rule_id: laterRuleId,
            generation_revision: 6,
        };
        const laterMetadata = {
            series: [laterSeries],
            rules: [{ ...recurringRule, id: laterRuleId, version_no: 3 }],
        };
        mockCoherentReadOnce([], 'user-1', seriesStateMetadata());
        mockRuleRevisionReceipt({
            operation: 'revise_fixed',
            expectedSeriesRevision: 4,
            firstOccurrenceDate: '2026-12-21',
        });
        mockCoherentReadErrorOnce(new Error('temporary coherent-read failure'));
        mockCoherentReadOnce([], 'user-1', laterMetadata);

        await store.reviseFixedRecurringRule(
            recurringSeriesId,
            '2026-12-21',
            fixedConversionRule,
        );

        expect(store.recurrenceServerSnapshot()?.series[0]).toMatchObject({
            current_rule_id: laterRuleId,
            state: 'paused',
        });
        expect(store.mutating()).toBe(false);
    });

    it('retains the acknowledged rule-revision identity when the post-receipt read is superseded', async () => {
        await authenticateApiOnly();
        const request = {
            operation: 'revise_fixed' as const,
            expectedSeriesRevision: 4,
            firstOccurrenceDate: '2026-12-21',
        };
        mockCoherentReadOnce([], 'user-1', seriesStateMetadata());
        mockRuleRevisionReceipt(request);
        const postReceiptRead = pendingRpc();
        const revision = store.reviseFixedRecurringRule(
            recurringSeriesId,
            request.firstOccurrenceDate,
            fixedConversionRule,
        );
        await postReceiptRead.started;

        mockCoherentReadOnce([]);
        await store.refreshTasks();
        rpc.mockRejectedValueOnce(new Error('recovery read failed'));
        postReceiptRead.request.resolve({ data: coherentResponse([]), error: null });
        await expect(revision).rejects.toThrow('coherent refresh');
        expect(store.mutating()).toBe(false);
        const originalCall = rpc.mock.calls.find(([name]) => name === 'revise_recurring_rule');

        mockCoherentReadOnce([], 'user-1', seriesStateMetadata());
        mockRuleRevisionReceipt(request);
        mockCoherentReadOnce([]);
        await store.retryRecurringSeriesRuleRevision(recurringSeriesId);

        const revisionCalls = rpc.mock.calls.filter(([name]) => name === 'revise_recurring_rule');
        expect(revisionCalls).toHaveLength(2);
        expect(revisionCalls[1][1]).toEqual(originalCall?.[1]);
        expect(store.mutating()).toBe(false);
    });

    it.each([
        ['logout', null],
        ['account switch', 'user-2'],
        ['same-account reauthentication', 'user-1'],
    ] as const)(
        'does not publish a late rule-revision receipt after %s',
        async (sessionChange, nextUserId) => {
            await authenticateApiOnly();
            mockCoherentReadOnce([], 'user-1', seriesStateMetadata());
            const revisionRpc = pendingRpc();
            const revision = store.reviseFixedRecurringRule(
                recurringSeriesId,
                '2026-12-21',
                fixedConversionRule,
            );
            await revisionRpc.started;

            if (sessionChange === 'same-account reauthentication') {
                userId.set(null);
                TestBed.tick();
                mockCoherentReadOnce([], 'user-1');
                userId.set(nextUserId);
            } else {
                if (nextUserId) mockCoherentReadOnce([], nextUserId);
                userId.set(nextUserId);
            }
            TestBed.tick();
            if (nextUserId) {
                await vi.waitFor(() =>
                    expect(store.recurrenceServerSnapshot()?.ownerId).toBe(nextUserId),
                );
            }

            revisionRpc.request.resolve({
                data: {
                    operation: 'revise',
                    series_id: recurringSeriesId,
                    rule_id: revisedRuleId,
                    rule_version_no: 2,
                    cutover_at: '2026-12-08T12:00:00.123456+00:00',
                    first_occurrence_date: '2026-12-21',
                    applied_revision: 5,
                    current_rule_id: revisedRuleId,
                    current_series_revision: 5,
                    current_state: 'active',
                    refresh_required: true,
                },
                error: null,
            });
            await expect(revision).rejects.toThrow('Mutation cancelled: session changed');

            expect(store.recurrenceServerSnapshot()?.ownerId ?? null).toBe(nextUserId);
            expect(store.mutating()).toBe(false);
        },
    );

    it('keeps rule revisions disabled by default and outside API-only mode', async () => {
        await authenticateForCreation();
        await expect(
            store.reviseFixedRecurringRule(
                recurringSeriesId,
                '2026-12-21',
                fixedConversionRule,
            ),
        ).rejects.toThrow('Recurring series actions are disabled.');

        TestBed.inject(TASK_SYNC_CONFIG).recurrenceReadEnabled = true;
        await expect(
            store.reviseCompletionRecurringRule(recurringSeriesId, completionConversionRule),
        ).rejects.toThrow('Recurring series actions require API-only synchronization.');
        expect(rpc.mock.calls.some(([name]) => String(name).startsWith('revise_'))).toBe(false);
    });

    it('rejects a stale management draft when the current rule changed while it was open', async () => {
        await authenticateApiOnly();
        const changedRuleId = '77777777-7777-4777-8777-777777777777';
        mockCoherentReadOnce([], 'user-1', {
            series: [{ ...recurringSeries, current_rule_id: changedRuleId, generation_revision: 5 }],
            rules: [{ ...recurringRule, id: changedRuleId, version_no: 2 }],
        });

        await expect(
            store.reviseFixedRecurringRule(
                recurringSeriesId,
                '2026-12-21',
                fixedConversionRule,
                {
                    ownerId: 'user-1',
                    seriesId: recurringSeriesId,
                    currentRuleId: recurringRuleId,
                    state: 'active',
                    mode: 'fixed',
                    advancingTaskId: null,
                    requireSameHead: false,
                },
            ),
        ).rejects.toThrow('changed while the editor was open');

        expect(rpc.mock.calls.some(([name]) => name === 'revise_recurring_rule')).toBe(false);
    });

    it('rejects a completion-rule draft when its designated head changed while it was open', async () => {
        await authenticateApiOnly();
        const replacementHead = completionBasedTask(
            'replacement-head',
            'pending',
            1,
            '2026-12-15',
            1,
            null,
            recurringTaskId,
        );
        mockCoherentReadOnce(
            [replacementHead],
            'user-1',
            completionBasedMetadata([replacementHead], 5, replacementHead.id),
        );

        await expect(
            store.reviseCompletionRecurringRule(recurringSeriesId, completionConversionRule, {
                ownerId: 'user-1',
                seriesId: recurringSeriesId,
                currentRuleId: recurringRuleId,
                state: 'active',
                mode: 'after_completion',
                advancingTaskId: recurringTaskId,
                requireSameHead: true,
            }),
        ).rejects.toThrow('changed while the editor was open');

        expect(rpc.mock.calls.some(([name]) => name === 'revise_completion_recurring_rule')).toBe(
            false,
        );
    });

    it('accepts a management draft after only a background generation revision and uses the current revision', async () => {
        await authenticateApiOnly();
        const baseline = {
            ownerId: 'user-1',
            seriesId: recurringSeriesId,
            currentRuleId: recurringRuleId,
            state: 'active' as const,
            mode: 'fixed' as const,
            advancingTaskId: null,
            requireSameHead: false,
        };
        const currentSeries = { ...recurringSeries, generation_revision: 7 };
        mockCoherentReadOnce([], 'user-1', seriesStateMetadata(currentSeries));
        mockRuleRevisionReceipt({
            operation: 'revise_fixed',
            expectedSeriesRevision: 7,
            firstOccurrenceDate: '2026-12-21',
        });
        mockCoherentReadOnce([], 'user-1', {
            series: [{ ...currentSeries, current_rule_id: revisedRuleId, generation_revision: 8 }],
            rules: [{ ...recurringRule, id: revisedRuleId, version_no: 2 }],
        });

        await store.reviseFixedRecurringRule(
            recurringSeriesId,
            '2026-12-21',
            fixedConversionRule,
            baseline,
        );

        expect(rpc.mock.calls.find(([name]) => name === 'revise_recurring_rule')?.[1]).toMatchObject({
            p_expected_series_revision: 7,
        });
    });

    it('keeps mutation state active until overlapping task and series operations both settle', async () => {
        await authenticateApiOnly();
        const ordinaryTask = createTask({ id: 'ordinary-task' });
        store.tasks.set([ordinaryTask]);
        let resolveTaskSave!: (value: { data: unknown; error: null }) => void;
        single.mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    resolveTaskSave = resolve;
                }),
        );
        const taskMutation = store.updateContent(ordinaryTask, {
            title: 'Updated title',
            description: null,
        });
        await vi.waitFor(() => expect(update).toHaveBeenCalledTimes(1));
        expect(store.mutating()).toBe(true);

        const metadata = seriesStateMetadata();
        mockCoherentReadOnce([], 'user-1', metadata);
        mockSeriesStateReceipt('pause');
        mockCoherentReadOnce([], 'user-1', metadata);
        await store.pauseRecurringSeries(recurringSeriesId);

        expect(store.mutating()).toBe(true);
        resolveTaskSave({ data: { title: 'Updated title', description: null }, error: null });
        await taskMutation;
        expect(store.mutating()).toBe(false);
    });

    it('supports a headless series from management metadata and accepts bounded metadata absence after its receipt', async () => {
        await authenticateApiOnly();
        const activeHeadlessSeries = { ...recurringSeries };
        mockCoherentReadOnce(
            [],
            'user-1',
            seriesStateMetadata(activeHeadlessSeries, true),
        );
        mockSeriesStateReceipt('pause');
        mockCoherentReadOnce([]);

        await store.pauseRecurringSeries(recurringSeriesId);

        expect(rpc.mock.calls[1][0]).toBe('pause_recurring_series');
        expect(store.tasks()).toEqual([]);
        expect(store.recurrenceServerSnapshot()).toMatchObject({
            series: [],
            rules: [],
            managementPage: { series: [], currentRuleVersions: [] },
        });
    });

    it('does not interpret a series omitted from the bounded read as proof that it does not exist', async () => {
        await authenticateApiOnly();
        const managementSeries = Array.from({ length: 50 }, (_, index) => {
            const suffix = String(index + 1).padStart(12, '0');
            return {
                ...recurringSeries,
                id: `00000000-0000-4000-8000-${suffix}`,
                current_rule_id: `10000000-0000-4000-8000-${suffix}`,
            };
        });
        const managementRules = managementSeries.map((series) => ({
            ...recurringRule,
            id: series.current_rule_id,
            series_id: series.id,
        }));
        mockCoherentReadOnce([], 'user-1', {
            managementSeries,
            managementRules,
            managementHasMore: true,
            managementNextCursor: managementSeries.at(-1)?.id,
        });

        await expect(store.pauseRecurringSeries(recurringSeriesId)).rejects.toThrow(
            'outside the current working set and management page',
        );

        expect(rpc.mock.calls.some(([name]) => name === 'pause_recurring_series')).toBe(false);
        expect(store.error()).toContain('outside the current working set');
    });

    it('replays an uncertain Pause after later End/rule change using its original identity', async () => {
        await authenticateApiOnly();
        const changedRuleId = '44444444-4444-4444-8444-444444444444';
        const initialSeries = { ...recurringSeries };
        const laterRule = { ...recurringRule, id: changedRuleId, generation_until: '2026-12-08T13:00:00Z' };
        const laterSeries = {
            ...initialSeries,
            state: 'ended',
            current_rule_id: changedRuleId,
            generation_revision: 6,
        };
        mockCoherentReadOnce([], 'user-1', seriesStateMetadata(initialSeries, true));
        rpc.mockRejectedValueOnce(new Error('pause response lost'));
        mockCoherentReadOnce([], 'user-1', seriesStateMetadata(laterSeries, true, laterRule));

        await expect(store.pauseRecurringSeries(recurringSeriesId)).rejects.toThrow(
            'pause response lost',
        );
        expect(store.mutating()).toBe(false);
        expect(store.pendingRecurringSeriesOperation(recurringSeriesId)).toBe('state');
        const originalRequest = rpc.mock.calls[1];
        await expect(store.endRecurringSeries(recurringSeriesId)).rejects.toThrow(
            'An unresolved recurring operation exists; retry it explicitly first.',
        );

        mockCoherentReadOnce([]);
        mockSeriesStateReceipt('pause', {
            current_rule_id: changedRuleId,
            applied_revision: 5,
            current_series_revision: 6,
            current_state: 'ended',
        });
        mockCoherentReadOnce([]);
        await store.retryRecurringSeriesState(recurringSeriesId);

        expect(rpc.mock.calls[4]).toEqual(originalRequest);
        expect(rpc.mock.calls.some(([name]) => name === 'end_recurring_series')).toBe(false);
        expect(store.pendingRecurringSeriesOperation(recurringSeriesId)).toBeNull();
    });

    it('rejects Pause for Ended but permits a later explicit End no-op', async () => {
        await authenticateApiOnly();
        const endedSeries = {
            ...recurringSeries,
            state: 'ended',
            generation_revision: 6,
        };
        const closedRule = { ...recurringRule, generation_until: '2026-12-08T12:00:00Z' };
        const endedMetadata = seriesStateMetadata(endedSeries, false, closedRule);
        mockCoherentReadOnce([], 'user-1', endedMetadata);
        rpc.mockResolvedValueOnce({
            data: null,
            error: { code: '23514', message: 'Ended recurring series cannot be paused' },
        });
        mockCoherentReadOnce([], 'user-1', endedMetadata);

        await expect(store.pauseRecurringSeries(recurringSeriesId)).rejects.toThrow(
            'Ended recurring series cannot be paused',
        );

        mockCoherentReadOnce([], 'user-1', endedMetadata);
        mockSeriesStateReceipt('end', {
            applied_revision: 6,
            current_series_revision: 6,
            current_state: 'ended',
        });
        mockCoherentReadOnce([], 'user-1', endedMetadata);
        await store.endRecurringSeries(recurringSeriesId);

        expect(store.mutating()).toBe(false);
        expect(rpc.mock.calls.filter(([name]) => name === 'end_recurring_series')).toHaveLength(1);
    });

    it('shares one series guard between Pause, occurrence outcomes, rescheduling, and End', async () => {
        await authenticateApiOnly();
        const pendingTask = recurringTask('pending');
        const pausedSeries = { ...recurringSeries, state: 'paused', generation_revision: 5 };
        const pausedMetadata = {
            ...recurringMetadata(pendingTask),
            series: [pausedSeries],
            rules: [{ ...recurringRule, generation_until: '2026-12-08T12:00:00Z' }],
        };
        mockCoherentReadOnce([pendingTask], 'user-1', recurringMetadata(pendingTask));
        const pauseRpc = pendingRpc();
        const pausing = store.pauseRecurringSeries(recurringSeriesId);
        const duplicatePause = store.pauseRecurringSeries(recurringSeriesId);
        await pauseRpc.started;

        mockCoherentReadOnce([pendingTask], 'user-1', recurringMetadata(pendingTask));
        await expect(store.toggleDone(pendingTask)).rejects.toThrow(
            'Another outcome for this series is already in progress.',
        );
        mockCoherentReadOnce([pendingTask], 'user-1', recurringMetadata(pendingTask));
        await expect(store.updatePlannedDate(pendingTask, '2026-12-12')).rejects.toThrow(
            'Another recurring operation for this series is in progress.',
        );
        await expect(store.endRecurringSeries(recurringSeriesId)).rejects.toThrow(
            'A different recurring operation is already in progress.',
        );
        expect(store.mutating()).toBe(true);

        mockCoherentReadOnce([pendingTask], 'user-1', pausedMetadata);
        pauseRpc.request.resolve({
            data: {
                operation: 'pause',
                series_id: recurringSeriesId,
                current_rule_id: recurringRuleId,
                applied_revision: 5,
                current_series_revision: 5,
                current_state: 'paused',
                refresh_required: true,
            },
            error: null,
        });
        await Promise.all([pausing, duplicatePause]);
        expect(store.mutating()).toBe(false);

        const completedTask = recurringTask('completed', 6);
        const nextSeries = { ...pausedSeries, generation_revision: 6 };
        mockCoherentReadOnce([pendingTask], 'user-1', pausedMetadata);
        rpc.mockResolvedValueOnce({
            data: {
                operation: 'complete',
                task_id: recurringTaskId,
                series_id: recurringSeriesId,
                affected_task_ids: [recurringTaskId],
                applied_revision: 6,
                current_task_revision: 6,
                current_series_revision: 6,
                refresh_required: true,
            },
            error: null,
        });
        mockCoherentReadOnce([completedTask], 'user-1', {
            ...recurringMetadata(completedTask, 'completed'),
            series: [nextSeries],
            rules: pausedMetadata.rules,
        });
        await store.toggleDone(pendingTask);

        const completionRequest = rpc.mock.calls.find(
            ([name]) => name === 'complete_recurring_occurrence',
        )?.[1];
        expect(completionRequest).toMatchObject({ p_expected_series_revision: 5 });
        expect(store.tasks()[0]).toMatchObject({ recurrence_outcome: 'completed', is_done: true });
    });

    it('retains an acknowledged Pause request when its coherent read is superseded and recovery fails', async () => {
        await authenticateApiOnly();
        mockCoherentReadOnce([], 'user-1', seriesStateMetadata());
        mockSeriesStateReceipt('pause');
        const postReceiptRead = pendingRpc();
        const pausing = store.pauseRecurringSeries(recurringSeriesId);
        await postReceiptRead.started;

        mockCoherentReadOnce([]);
        await store.refreshTasks();
        rpc.mockRejectedValueOnce(new Error('recovery read failed'));
        postReceiptRead.request.resolve({
            data: coherentResponse([]),
            error: null,
        });
        await expect(pausing).rejects.toThrow('coherent refresh');

        mockCoherentReadOnce([]);
        mockSeriesStateReceipt('pause');
        mockCoherentReadOnce([]);
        await store.retryRecurringSeriesState(recurringSeriesId);

        expect(rpc.mock.calls[6]).toEqual(rpc.mock.calls[1]);
    });

    it.each([
        ['logout', null],
        ['account switch', 'user-2'],
        ['same-account reauthentication', 'user-1'],
    ] as const)(
        'does not publish a late series RPC receipt after %s',
        async (sessionChange, nextUserId) => {
            await authenticateApiOnly();
            mockCoherentReadOnce([], 'user-1', seriesStateMetadata());
            const pauseRpc = pendingRpc();
            const pausing = store.pauseRecurringSeries(recurringSeriesId);
            await pauseRpc.started;

            if (sessionChange === 'same-account reauthentication') {
                mockCoherentReadOnce([], 'user-1');
                userId.set(null);
                TestBed.tick();
                userId.set(nextUserId);
            } else {
                if (nextUserId) mockCoherentReadOnce([], nextUserId);
                userId.set(nextUserId);
            }
            TestBed.tick();
            if (nextUserId) {
                await vi.waitFor(() =>
                    expect(store.recurrenceServerSnapshot()?.ownerId).toBe(nextUserId),
                );
            }

            pauseRpc.request.resolve({
                data: {
                    operation: 'pause',
                    series_id: recurringSeriesId,
                    current_rule_id: recurringRuleId,
                    applied_revision: 5,
                    current_series_revision: 5,
                    current_state: 'paused',
                    refresh_required: true,
                },
                error: null,
            });
            await expect(pausing).rejects.toThrow('Mutation cancelled: session changed');
            expect(store.recurrenceServerSnapshot()?.ownerId ?? null).toBe(nextUserId);
        },
    );

    it('does not reconcile an acknowledged series receipt into a same-account reauthentication session', async () => {
        await authenticateApiOnly();
        mockCoherentReadOnce([], 'user-1', seriesStateMetadata());
        mockSeriesStateReceipt('pause');
        const reconciliationRead = pendingRpc();
        const pausing = store.pauseRecurringSeries(recurringSeriesId);
        await reconciliationRead.started;

        mockCoherentReadOnce([], 'user-1');
        userId.set(null);
        TestBed.tick();
        userId.set('user-1');
        TestBed.tick();
        await vi.waitFor(() => expect(store.recurrenceServerSnapshot()?.ownerId).toBe('user-1'));

        reconciliationRead.request.resolve({
            data: coherentResponse([]),
            error: null,
        });
        await expect(pausing).rejects.toThrow('coherent refresh was superseded');
        expect(store.recurrenceServerSnapshot()?.managementPage.series).toEqual([]);
    });

    it('keeps a new session mutation indicator intact when an old series operation settles late', async () => {
        await authenticateApiOnly();
        mockCoherentReadOnce([], 'user-1', seriesStateMetadata());
        const oldPauseRpc = pendingRpc();
        const oldPause = store.pauseRecurringSeries(recurringSeriesId);
        await oldPauseRpc.started;

        mockCoherentReadOnce([], 'user-1');
        userId.set(null);
        TestBed.tick();
        mockCoherentReadOnce([], 'user-1', seriesStateMetadata());
        userId.set('user-1');
        TestBed.tick();
        await vi.waitFor(() => expect(store.recurrenceServerSnapshot()?.ownerId).toBe('user-1'));

        mockSeriesStateReceipt('pause');
        mockCoherentReadOnce([], 'user-1', seriesStateMetadata());
        const currentPause = store.pauseRecurringSeries(recurringSeriesId);
        await vi.waitFor(() => expect(store.mutating()).toBe(true));

        oldPauseRpc.request.resolve({
            data: {
                operation: 'pause',
                series_id: recurringSeriesId,
                current_rule_id: recurringRuleId,
                applied_revision: 5,
                current_series_revision: 5,
                current_state: 'paused',
                refresh_required: true,
            },
            error: null,
        });
        await expect(oldPause).rejects.toThrow('Mutation cancelled: session changed');
        expect(store.mutating()).toBe(true);

        await currentPause;
        expect(store.mutating()).toBe(false);
    });

    it('keeps series actions disabled by default and outside API-only mode', async () => {
        await authenticateForCreation();

        await expect(store.pauseRecurringSeries(recurringSeriesId)).rejects.toThrow(
            'Recurring series actions are disabled.',
        );
        TestBed.inject(TASK_SYNC_CONFIG).recurrenceReadEnabled = true;
        await expect(store.endRecurringSeries(recurringSeriesId)).rejects.toThrow(
            'Recurring series actions require API-only synchronization.',
        );
        expect(rpc).not.toHaveBeenCalled();
    });

    it.each([
        ['planned_date', '2026-12-12'],
        ['planned_date', null],
        ['due_date', '2026-12-12'],
        ['due_date', null],
    ] as const)('routes recurring %s scheduling through its operation-specific receipt', async (
        field,
        date,
    ) => {
        await authenticateApiOnly();
        const original = {
            ...recurringTask('pending'),
            planned_date: '2026-12-08',
            due_date: '2026-12-10',
            original_expires_on: '2026-12-09',
            original_expires_at: '2026-12-10T00:00:00Z',
            recurrence_calendar_anchor_date: '2026-12-08',
        } as Task;
        const changed = { ...original, [field]: date, recurrence_revision: 6 } as Task;
        const staleInput = { ...original, recurrence_revision: 2 } as Task;
        mockCoherentReadOnce([original], 'user-1', recurringMetadata(original));
        mockRescheduleReceipt();
        mockCoherentReadOnce([changed], 'user-1', recurringMetadata(changed));

        if (field === 'planned_date') {
            await store.updatePlannedDate(staleInput, date);
        } else {
            await store.updateDueDate(staleInput, date);
        }

        const call = rpc.mock.calls.find(([name]) => name === 'reschedule_recurring_occurrence');
        expect(call?.[1]).toMatchObject({
            p_task_id: recurringTaskId,
            p_expected_task_revision: 5,
            p_expected_series_revision: 4,
            p_field: field,
            p_date: date,
            p_keep_outstanding: false,
            p_request_id: expect.stringMatching(/^[\da-f-]{36}$/i),
        });
        expect(update).not.toHaveBeenCalled();
        expect(store.tasks()[0]).toMatchObject({
            [field]: date,
            planned_date: field === 'planned_date' ? date : '2026-12-08',
            due_date: field === 'due_date' ? date : '2026-12-10',
            original_scheduled_date: '2026-12-08',
            original_expires_on: '2026-12-09',
            original_expires_at: '2026-12-10T00:00:00Z',
            recurrence_calendar_anchor_date: '2026-12-08',
            recurrence_rule_id: recurringRuleId,
            recurrence_revision: 6,
            planned_position: original.planned_position,
        });
        expect(store.recurrenceServerSnapshot()?.series[0].generation_revision).toBe(4);
    });

    it.each([
        ['planned_date', '2026-12-12'],
        ['due_date', null],
    ] as const)('keeps ordinary %s scheduling on the existing task update path when recurrence reads are enabled', async (
        field,
        date,
    ) => {
        await authenticateApiOnly();
        const ordinary = createTask({
            id: 'ordinary-scheduled',
            planned_date: '2026-12-08',
            due_date: '2026-12-10',
        });
        const saved = { ...ordinary, [field]: date };
        store.tasks.set([ordinary]);
        mockCoherentReadOnce([ordinary]);
        single.mockResolvedValueOnce({ data: saved, error: null });

        if (field === 'planned_date') {
            await store.updatePlannedDate(ordinary, date);
        } else {
            await store.updateDueDate(ordinary, date);
        }

        expect(update).toHaveBeenCalledWith(
            expect.objectContaining({ [field]: date, planned_position: expect.any(Number) }),
        );
        expect(rpc.mock.calls.some(([name]) => name === 'reschedule_recurring_occurrence')).toBe(
            false,
        );
        expect(store.tasks()[0][field]).toBe(date);
    });

    it('keeps ordinary cross-column scheduling placement atomic when recurrence reads are enabled', async () => {
        await authenticateApiOnly();
        const ordinary = createTask({ id: 'ordinary-drag' });
        const neighbor = createTask({
            id: 'ordinary-drag-neighbor',
            planned_date: '2026-12-12',
            planned_position: 3000,
        });
        const saved = { ...ordinary, planned_date: '2026-12-12', planned_position: 2000 };
        store.tasks.set([ordinary, neighbor]);
        mockCoherentReadOnce([ordinary, neighbor]);
        single.mockResolvedValueOnce({ data: saved, error: null });

        await store.updatePlannedDate(ordinary, '2026-12-12', {
            previousTaskId: null,
            nextTaskId: neighbor.id,
        });

        expect(update).toHaveBeenCalledWith({
            planned_date: '2026-12-12',
            planned_position: 2000,
        });
        expect(rpc.mock.calls.some(([name]) => name === 'reschedule_recurring_occurrence')).toBe(
            false,
        );
    });

    it('reconciles a recurring no-op from the coherent snapshot without changing another visible task', async () => {
        await authenticateApiOnly();
        const stale = recurringTask('pending');
        const authoritative = {
            ...stale,
            title: 'Server title',
            planned_date: '2026-12-12',
            recurrence_revision: 6,
        } as Task;
        const other = createTask({ id: 'unrelated-task', title: 'Server title' });
        store.tasks.set([stale, other]);
        const save = deferred<{ data: { title: string; description: null }; error: null }>();
        single.mockReturnValueOnce(save.promise);
        const editing = store.updateContent(other, { title: 'Unrelated local edit', description: null });
        await vi.waitFor(() => expect(store.tasks()[1].title).toBe('Unrelated local edit'));
        mockCoherentReadOnce([authoritative, other], 'user-1', recurringMetadata(authoritative));

        await store.updatePlannedDate(stale, '2026-12-12');

        expect(store.tasks()[0]).toMatchObject({ title: 'Server title', planned_date: '2026-12-12' });
        expect(store.tasks()[1].title).toBe('Unrelated local edit');
        expect(rpc.mock.calls.some(([name]) => name === 'reschedule_recurring_occurrence')).toBe(
            false,
        );
        expect(update).toHaveBeenCalledExactlyOnceWith({
            title: 'Unrelated local edit',
            description: null,
        });
        save.resolve({ data: { title: 'Unrelated local edit', description: null }, error: null });
        await editing;
    });

    it('reconciles an ordinary scheduling no-op from the coherent snapshot', async () => {
        await authenticateApiOnly();
        const stale = createTask({ id: 'ordinary-stale', title: 'Old title' });
        const authoritative = {
            ...stale,
            title: 'Server title',
            planned_date: '2026-12-12',
            planned_position: 2000,
        };
        store.tasks.set([stale]);
        mockCoherentReadOnce([authoritative]);

        await store.updatePlannedDate(stale, '2026-12-12');

        expect(store.tasks()[0]).toMatchObject(authoritative);
        expect(update).not.toHaveBeenCalled();
    });

    it('converts a fixed rule without replacing task identity or optimistically changing task state', async () => {
        await authenticateApiOnly();
        const original = createTask({
            id: conversionTaskId,
            title: 'Keep this title',
            description: '**Keep this description**',
            project_id: 'project-1',
            planned_date: '2026-12-06',
            due_date: '2026-12-20',
            due_at: '2026-12-20T17:00:00Z',
            planned_position: 3500,
            updated_at: '2026-12-08T12:00:00.123456+00:00',
        });
        const converted = {
            ...recurringTask('pending', 1),
            id: original.id,
            title: original.title,
            description: original.description,
            project_id: original.project_id,
            planned_date: fixedConversionRule.anchorDate,
            due_date: original.due_date,
            due_at: original.due_at,
            planned_position: original.planned_position,
            created_at: original.created_at,
            updated_at: '2026-12-08T12:00:01.123456+00:00',
            original_scheduled_date: fixedConversionRule.anchorDate,
            original_available_at: '2026-12-07T05:00:00Z',
            original_expires_on: '2026-12-11',
            original_expires_at: '2026-12-12T05:00:00Z',
            recurrence_policy: 'replace',
            recurrence_calendar_anchor_date: fixedConversionRule.anchorDate,
        } as Task;
        store.tasks.set([original]);
        mockCoherentReadOnce([original]);
        const conversionRpc = pendingRpc();
        const converting = store.convertTaskToRecurring(original.id, fixedConversionRule);
        await conversionRpc.started;

        expect(store.tasks()[0]).toEqual(original);
        mockCoherentReadOnce([converted], 'user-1', {
            ...recurringMetadata(converted),
            rules: [{ ...recurringRule, anchor_date: fixedConversionRule.anchorDate }],
        });
        conversionRpc.request.resolve({ data: {
            task_id: original.id,
            series_id: recurringSeriesId,
            rule_id: recurringRuleId,
            applied_revision: 1,
            current_series_revision: 1,
            current_task_revision: 1,
            current_task_updated_at: '2026-12-08T12:00:01.123456+00:00',
            refresh_required: true,
        }, error: null });
        await converting;

        expect(rpc.mock.calls[1]).toEqual([
            'convert_task_to_recurring',
            expect.objectContaining({
                p_task_id: original.id,
                p_expected_updated_at: '2026-12-08T12:00:00.123456+00:00',
                p_rule: expect.objectContaining({
                    mode: 'fixed',
                    date_field: 'planned_date',
                    anchor_date: '2026-12-07',
                }),
            }),
        ]);
        expect(store.tasks()[0]).toMatchObject({
            id: original.id,
            title: original.title,
            description: original.description,
            project_id: original.project_id,
            planned_date: fixedConversionRule.anchorDate,
            due_date: original.due_date,
            due_at: original.due_at,
            planned_position: original.planned_position,
            recurring_series_id: recurringSeriesId,
            recurrence_rule_id: recurringRuleId,
        });
        expect(update).not.toHaveBeenCalled();
    });

    it('converts a completion-based task through the same task-level operation contract', async () => {
        await authenticateApiOnly();
        const original = createTask({
            id: conversionTaskId,
            due_date: '2026-12-08',
            planned_date: '2026-12-10',
        });
        const converted = {
            ...completionBasedTask(
                original.id,
                'pending',
                0,
                completionConversionRule.anchorDate,
                1,
                null,
                null,
            ),
            due_date: completionConversionRule.anchorDate,
            planned_date: original.planned_date,
            created_at: original.created_at,
            updated_at: '2026-12-08T12:00:01.123456+00:00',
        } as Task;
        mockCoherentReadOnce([original]);
        mockConversionReceipt();
        mockCoherentReadOnce(
            [converted],
            'user-1',
            completionBasedMetadata([converted], 1, original.id),
        );

        await store.convertTaskToRecurring(original.id, completionConversionRule);

        expect(rpc.mock.calls.find(([name]) => name === 'convert_task_to_recurring')?.[1]).toMatchObject({
            p_rule: {
                mode: 'after_completion',
                date_field: 'due_date',
                unfinished_policy: null,
                weekdays: null,
            },
        });
        expect(store.tasks()[0]).toMatchObject({
            id: original.id,
            due_date: '2026-12-08',
            planned_date: '2026-12-10',
            recurring_series_id: recurringSeriesId,
        });
    });

    it('coalesces duplicate conversions and blocks a concurrent lifecycle action on the same task', async () => {
        await authenticateApiOnly();
        const original = createTask({ id: conversionTaskId });
        const converted = {
            ...recurringTask('pending', 1),
            id: original.id,
            original_scheduled_date: fixedConversionRule.anchorDate,
            original_available_at: '2026-12-07T05:00:00Z',
            recurrence_calendar_anchor_date: fixedConversionRule.anchorDate,
        } as Task;
        mockCoherentReadOnce([original]);
        const conversionRpc = pendingRpc();
        const first = store.convertTaskToRecurring(original.id, fixedConversionRule);
        const duplicate = store.convertTaskToRecurring(original.id, fixedConversionRule);
        const conflicting = store.toggleDone(original);
        await conversionRpc.started;

        await expect(conflicting).rejects.toThrow(
            'A different recurring operation is already in progress.',
        );
        await expect(store.updatePlannedDate(original, '2026-12-12')).rejects.toThrow(
            'A different recurring operation is already in progress.',
        );
        expect(rpc.mock.calls.filter(([name]) => name === 'convert_task_to_recurring')).toHaveLength(1);

        mockCoherentReadOnce([converted], 'user-1', {
            ...recurringMetadata(converted),
            rules: [{ ...recurringRule, anchor_date: fixedConversionRule.anchorDate }],
        });
        conversionRpc.request.resolve({ data: {
            task_id: original.id,
            series_id: recurringSeriesId,
            rule_id: recurringRuleId,
            applied_revision: 1,
            current_series_revision: 1,
            current_task_revision: 1,
            current_task_updated_at: '2026-12-08T12:00:01.123456+00:00',
            refresh_required: true,
        }, error: null });
        await Promise.all([first, duplicate]);
        expect(store.tasks()[0].id).toBe(original.id);
    });

    it('replays an uncertain conversion with its original timestamp and immutable rule after another device converts', async () => {
        await authenticateApiOnly();
        const original = createTask({
            id: conversionTaskId,
            updated_at: '2026-12-08T12:00:00.123456+00:00',
        });
        const converted = {
            ...recurringTask('pending', 2),
            id: original.id,
            recurrence_revision: 2,
            original_scheduled_date: fixedConversionRule.anchorDate,
            original_available_at: '2026-12-07T05:00:00Z',
            recurrence_calendar_anchor_date: fixedConversionRule.anchorDate,
        } as Task;
        const suppliedWeekdays = [1, 5] as (1 | 5)[];
        const suppliedRule = { ...fixedConversionRule, weekdays: suppliedWeekdays };
        mockCoherentReadOnce([original]);
        rpc.mockRejectedValueOnce(new Error('conversion response lost'));
        mockCoherentReadOnce([converted], 'user-1', {
            ...recurringMetadata(converted),
            rules: [{ ...recurringRule, anchor_date: fixedConversionRule.anchorDate }],
        });

        await expect(store.convertTaskToRecurring(original.id, suppliedRule)).rejects.toThrow(
            'conversion response lost',
        );
        const originalRequest = rpc.mock.calls.find(([name]) => name === 'convert_task_to_recurring')?.[1];
        expect(originalRequest).toMatchObject({
            p_task_id: original.id,
            p_expected_updated_at: original.updated_at,
            p_rule: { weekdays: [1, 5] },
        });
        await expect(
            store.convertTaskToRecurring(original.id, {
                ...fixedConversionRule,
                dateField: 'due_date',
            }),
        ).rejects.toThrow('An unresolved recurring operation exists; retry it explicitly first.');
        suppliedWeekdays.reverse();

        mockCoherentReadOnce([converted], 'user-1', {
            ...recurringMetadata(converted),
            rules: [{ ...recurringRule, anchor_date: fixedConversionRule.anchorDate }],
        });
        mockConversionReceipt({ current_series_revision: 2, current_task_revision: 2 });
        mockCoherentReadOnce([converted], 'user-1', {
            ...recurringMetadata(converted),
            rules: [{ ...recurringRule, anchor_date: fixedConversionRule.anchorDate }],
        });
        await store.retryRecurringTaskConversion(original.id);

        const retriedRequest = rpc.mock.calls.filter(([name]) => name === 'convert_task_to_recurring')[1]?.[1];
        expect(retriedRequest).toEqual(originalRequest);
        expect(store.tasks()[0].id).toBe(original.id);
    });

    it('accepts bounded metadata absence but retains a receipt across contradictory identities and independent refreshes', async () => {
        await authenticateApiOnly();
        const original = createTask({ id: conversionTaskId });
        const converted = {
            ...recurringTask('pending', 1),
            id: original.id,
            original_scheduled_date: fixedConversionRule.anchorDate,
            original_available_at: '2026-12-07T05:00:00Z',
            recurrence_calendar_anchor_date: fixedConversionRule.anchorDate,
        } as Task;
        const metadata = {
            ...recurringMetadata(converted),
            rules: [{ ...recurringRule, anchor_date: fixedConversionRule.anchorDate }],
        };
        mockCoherentReadOnce([original]);
        mockConversionReceipt({
            series_id: '77777777-7777-4777-8777-777777777777',
            rule_id: '88888888-8888-4888-8888-888888888888',
        });
        mockCoherentReadOnce([converted], 'user-1', metadata);
        mockCoherentReadOnce([converted], 'user-1', metadata);

        await expect(
            store.convertTaskToRecurring(original.id, fixedConversionRule),
        ).rejects.toThrow('The conversion receipt did not match the coherent recurrence snapshot.');
        const originalRequest = rpc.mock.calls.find(([name]) => name === 'convert_task_to_recurring')?.[1];

        // A later unrelated working-set refresh must not retire a request whose receipt still
        // conflicts with the relevant identities returned alongside the task.
        mockCoherentReadOnce([converted], 'user-1', metadata);
        await store.refreshTasks();

        mockCoherentReadOnce([converted], 'user-1', metadata);
        mockConversionReceipt();
        mockCoherentReadOnce([converted], 'user-1', metadata);
        await store.retryRecurringTaskConversion(original.id);

        const replay = rpc.mock.calls.filter(([name]) => name === 'convert_task_to_recurring')[1]?.[1];
        expect(replay).toEqual(originalRequest);
        expect(store.tasks()[0].id).toBe(original.id);
    });

    it('accepts a conversion receipt when archived task and bounded recurrence metadata are absent', async () => {
        await authenticateApiOnly();
        const original = createTask({ id: conversionTaskId });
        mockCoherentReadOnce([original]);
        mockConversionReceipt();
        mockCoherentReadOnce([]);

        await expect(
            store.convertTaskToRecurring(original.id, fixedConversionRule),
        ).resolves.toBeUndefined();

        expect(store.tasks()).toEqual([]);
        expect(store.recurrenceServerSnapshot()).toMatchObject({
            tasks: [],
            series: [],
            rules: [],
            materializedSlots: [],
        });
    });

    it('rejects an explicit conversion retry when another device changed the still-ordinary task token', async () => {
        await authenticateApiOnly();
        const original = createTask({
            id: conversionTaskId,
            updated_at: '2026-12-08T12:00:00.123456+00:00',
        });
        const changed = { ...original, title: 'Edited elsewhere', updated_at: '2026-12-08T12:01:00.654321+00:00' };
        mockCoherentReadOnce([original]);
        rpc.mockRejectedValueOnce(new Error('conversion response lost'));
        mockCoherentReadOnce([changed]);

        await expect(store.convertTaskToRecurring(original.id, fixedConversionRule)).rejects.toThrow(
            'conversion response lost',
        );
        const originalRequest = rpc.mock.calls.find(([name]) => name === 'convert_task_to_recurring')?.[1];

        mockCoherentReadOnce([changed]);
        rpc.mockResolvedValueOnce({
            data: null,
            error: { code: '40001', message: 'Task changed; refresh before converting' },
        });
        mockCoherentReadOnce([changed]);
        await expect(store.retryRecurringTaskConversion(original.id)).rejects.toThrow(
            'Task changed; refresh before converting',
        );

        const replay = rpc.mock.calls.filter(([name]) => name === 'convert_task_to_recurring')[1]?.[1];
        expect(replay).toEqual(originalRequest);
        expect(replay).toMatchObject({ p_expected_updated_at: original.updated_at });
    });

    it('preserves an unrelated pending content edit through conversion snapshot reconciliation', async () => {
        await authenticateApiOnly();
        const original = createTask({ id: conversionTaskId });
        const unrelated = createTask({ id: 'unrelated-conversion-task', title: 'Server title' });
        const converted = {
            ...recurringTask('pending', 1),
            id: original.id,
            original_scheduled_date: fixedConversionRule.anchorDate,
            original_available_at: '2026-12-07T05:00:00Z',
            recurrence_calendar_anchor_date: fixedConversionRule.anchorDate,
        } as Task;
        store.tasks.set([original, unrelated]);
        const save = deferred<{ data: { title: string; description: null }; error: null }>();
        single.mockReturnValueOnce(save.promise);
        const editing = store.updateContent(unrelated, { title: 'Local edit', description: null });
        await vi.waitFor(() => expect(store.tasks()[1].title).toBe('Local edit'));
        mockCoherentReadOnce([original, unrelated]);
        mockConversionReceipt();
        mockCoherentReadOnce([converted, unrelated], 'user-1', {
            ...recurringMetadata(converted),
            rules: [{ ...recurringRule, anchor_date: fixedConversionRule.anchorDate }],
        });

        await store.convertTaskToRecurring(original.id, fixedConversionRule);

        expect(store.tasks()[0].id).toBe(original.id);
        expect(store.tasks()[1].title).toBe('Local edit');
        save.resolve({ data: { title: 'Local edit', description: null }, error: null });
        await editing;
        expect(store.mutating()).toBe(false);
    });

    it('recovers a conversion acknowledgement after its post-mutation snapshot is superseded', async () => {
        await authenticateApiOnly();
        const original = createTask({ id: conversionTaskId });
        const converted = {
            ...recurringTask('pending', 1),
            id: original.id,
            original_scheduled_date: fixedConversionRule.anchorDate,
            original_available_at: '2026-12-07T05:00:00Z',
            recurrence_calendar_anchor_date: fixedConversionRule.anchorDate,
        } as Task;
        mockCoherentReadOnce([original]);
        mockConversionReceipt();
        const postMutationRead = pendingRpc();
        const conversion = store.convertTaskToRecurring(original.id, fixedConversionRule);
        await postMutationRead.started;

        const newerRead = pendingRpc();
        const refresh = store.refreshTasks();
        await newerRead.started;
        const recoveryRead = pendingRpc();
        newerRead.request.resolve({ data: null, error: new Error('newer read failed') });
        await expect(refresh).rejects.toThrow('newer read failed');
        postMutationRead.request.resolve({
            data: coherentResponse([converted], 'user-1', {
                ...recurringMetadata(converted),
                rules: [{ ...recurringRule, anchor_date: fixedConversionRule.anchorDate }],
            }),
            error: null,
        });
        await recoveryRead.started;
        recoveryRead.request.resolve({
            data: coherentResponse([converted], 'user-1', {
                ...recurringMetadata(converted),
                rules: [{ ...recurringRule, anchor_date: fixedConversionRule.anchorDate }],
            }),
            error: null,
        });
        await conversion;

        expect(store.tasks()[0].id).toBe(original.id);
        expect(rpc.mock.calls.filter(([name]) => name === 'convert_task_to_recurring')).toHaveLength(1);
    });

    it('does not publish a late conversion receipt after logout and account switch', async () => {
        await authenticateApiOnly();
        const original = createTask({ id: conversionTaskId });
        mockCoherentReadOnce([original]);
        const conversionRpc = pendingRpc();
        const conversion = store.convertTaskToRecurring(original.id, fixedConversionRule);
        await conversionRpc.started;

        mockCoherentReadOnce([], 'user-2');
        userId.set('user-2');
        TestBed.tick();
        await vi.waitFor(() => expect(store.recurrenceServerSnapshot()?.ownerId).toBe('user-2'));
        conversionRpc.request.resolve({
            data: {
                task_id: original.id,
                series_id: recurringSeriesId,
                rule_id: recurringRuleId,
                applied_revision: 1,
                current_series_revision: 1,
                current_task_revision: 1,
                current_task_updated_at: '2026-12-08T12:00:01.123456+00:00',
                refresh_required: true,
            },
            error: null,
        });
        await expect(conversion).rejects.toThrow('Mutation cancelled: session changed');

        expect(store.tasks()).toEqual([]);
        expect(store.recurrenceServerSnapshot()?.ownerId).toBe('user-2');
    });

    it('does not publish an old conversion reconciliation after same-account reauthentication', async () => {
        await authenticateApiOnly();
        const original = createTask({ id: conversionTaskId });
        mockCoherentReadOnce([original]);
        mockConversionReceipt();
        const reconciliationRead = pendingRpc();
        const conversion = store.convertTaskToRecurring(original.id, fixedConversionRule);
        await reconciliationRead.started;

        mockCoherentReadOnce([], 'user-1');
        userId.set(null);
        TestBed.tick();
        userId.set('user-1');
        TestBed.tick();
        await vi.waitFor(() => expect(store.recurrenceServerSnapshot()?.ownerId).toBe('user-1'));

        reconciliationRead.request.resolve({
            data: coherentResponse([], 'user-1'),
            error: null,
        });
        await expect(conversion).rejects.toThrow('coherent refresh was superseded');
        expect(store.tasks()).toEqual([]);
    });

    it('keeps conversion disabled unless the recurrence reader is enabled in API-only mode', async () => {
        await authenticateForCreation();
        const ordinary = createTask({ id: conversionTaskId });

        await expect(
            store.convertTaskToRecurring(ordinary.id, fixedConversionRule),
        ).rejects.toThrow('Recurring task conversion is disabled.');
        TestBed.inject(TASK_SYNC_CONFIG).recurrenceReadEnabled = true;
        await expect(
            store.convertTaskToRecurring(ordinary.id, fixedConversionRule),
        ).rejects.toThrow('Recurring task conversion requires API-only synchronization.');

        expect(rpc).not.toHaveBeenCalled();
        expect(update).not.toHaveBeenCalled();
    });

    it.each([
        ['completed', { is_done: true, status: 'done' as const, completed_at: '2026-12-08T12:00:00Z' }],
        ['cancelled', { is_done: false, status: 'cancelled' as const }],
    ])('preserves database conversion eligibility for %s tasks', async (_label, overrides) => {
        await authenticateApiOnly();
        const ineligible = createTask({ id: conversionTaskId, ...overrides });
        mockCoherentReadOnce([ineligible]);

        await expect(
            store.convertTaskToRecurring(ineligible.id, fixedConversionRule),
        ).rejects.toThrow('Only active incomplete tasks can be converted.');

        expect(rpc.mock.calls.some(([name]) => name === 'convert_task_to_recurring')).toBe(false);
        expect(update).not.toHaveBeenCalled();
    });

    it('recovers an acknowledged conversion when the first post-mutation read fails', async () => {
        await authenticateApiOnly();
        const original = createTask({ id: conversionTaskId });
        const converted = {
            ...recurringTask('pending', 1),
            id: original.id,
            original_scheduled_date: fixedConversionRule.anchorDate,
            original_available_at: '2026-12-07T05:00:00Z',
            recurrence_calendar_anchor_date: fixedConversionRule.anchorDate,
        } as Task;
        mockCoherentReadOnce([original]);
        mockConversionReceipt();
        rpc.mockResolvedValueOnce({ data: null, error: new Error('first read failed') });
        mockCoherentReadOnce([converted], 'user-1', {
            ...recurringMetadata(converted),
            rules: [{ ...recurringRule, anchor_date: fixedConversionRule.anchorDate }],
        });

        await store.convertTaskToRecurring(original.id, fixedConversionRule);

        expect(store.mutating()).toBe(false);
        expect(store.tasks()[0].id).toBe(original.id);
        expect(store.recurrenceServerSnapshot()?.tasks[0]).toMatchObject({
            recurring_series_id: recurringSeriesId,
        });
    });

    it('requires explicit Keep confirmation and sends the confirmed date with a new request identity', async () => {
        await authenticateApiOnly();
        const original = {
            ...recurringTask('pending'),
            planned_date: '2026-12-08',
            recurrence_policy: 'replace',
            original_expires_on: '2026-12-09',
            original_expires_at: '2026-12-10T00:00:00Z',
        } as Task;
        const kept = { ...original, planned_date: '2026-12-10', keep_outstanding_override: true } as Task;
        mockCoherentReadOnce([original], 'user-1', recurringMetadata(original));
        rpc.mockResolvedValueOnce({
            data: null,
            error: {
                code: '22023',
                message: 'RECURRENCE_KEEP_CONFIRMATION_REQUIRED: confirm keeping this occurrence outstanding',
            },
        });
        mockCoherentReadOnce([original], 'user-1', recurringMetadata(original));

        await expect(store.updatePlannedDate(original, '2026-12-10')).rejects.toMatchObject({
            name: 'RecurringRescheduleKeepConfirmationRequiredError',
            field: 'planned_date',
            date: '2026-12-10',
            outcomeUncertain: false,
        });
        const firstRequestId = rpc.mock.calls[1][1].p_request_id;

        mockCoherentReadOnce([original], 'user-1', recurringMetadata(original));
        mockRescheduleReceipt();
        mockCoherentReadOnce([kept], 'user-1', recurringMetadata(kept));
        await store.confirmRecurringOccurrenceKeep(recurringTaskId, 'planned_date', '2026-12-10');

        const confirmed = rpc.mock.calls
            .filter(([name]) => name === 'reschedule_recurring_occurrence')
            .at(-1);
        expect(confirmed?.[1]).toMatchObject({
            p_field: 'planned_date',
            p_date: '2026-12-10',
            p_keep_outstanding: true,
        });
        expect(confirmed?.[1].p_request_id).not.toBe(firstRequestId);
    });

    it('sends explicit Keep confirmation when the date matches but the persisted override does not', async () => {
        await authenticateApiOnly();
        const original = {
            ...recurringTask('pending'),
            planned_date: '2026-12-10',
            recurrence_policy: 'replace',
            original_expires_on: '2026-12-09',
            original_expires_at: '2026-12-10T00:00:00Z',
            keep_outstanding_override: false,
        } as Task;
        const kept = { ...original, keep_outstanding_override: true, recurrence_revision: 6 } as Task;
        mockCoherentReadOnce([original], 'user-1', recurringMetadata(original));
        mockRescheduleReceipt();
        mockCoherentReadOnce([kept], 'user-1', recurringMetadata(kept));

        await store.confirmRecurringOccurrenceKeep(recurringTaskId, 'planned_date', '2026-12-10');

        expect(rpc.mock.calls.find(([name]) => name === 'reschedule_recurring_occurrence')?.[1]).toMatchObject({
            p_date: '2026-12-10',
            p_keep_outstanding: true,
        });
    });

    it('does not route Keep confirmation for an ordinary task to a task-table update', async () => {
        await authenticateApiOnly();
        const ordinary = createTask({ id: 'ordinary-keep' });
        store.tasks.set([ordinary]);
        mockCoherentReadOnce([ordinary]);

        await expect(
            store.confirmRecurringOccurrenceKeep(ordinary.id, 'planned_date', '2026-12-12'),
        ).rejects.toThrow('Keep confirmation requires a persisted recurring occurrence.');

        expect(update).not.toHaveBeenCalled();
        expect(rpc.mock.calls.some(([name]) => name === 'reschedule_recurring_occurrence')).toBe(
            false,
        );
    });

    it('coalesces identical date-only reschedules but rejects a concurrent placement intention', async () => {
        await authenticateApiOnly();
        const original = recurringTask('pending');
        store.tasks.set([original]);
        mockCoherentReadOnce([original], 'user-1', recurringMetadata(original));
        const rescheduleRpc = pendingRpc();
        const first = store.updatePlannedDate(original, '2026-12-12');
        const duplicate = store.updatePlannedDate(original, '2026-12-12');
        const placement = store.updatePlannedDate(original, '2026-12-12', {
            previousTaskId: null,
            nextTaskId: null,
        });
        await rescheduleRpc.started;

        await expect(placement).rejects.toThrow(
            'A different recurring operation is already in progress.',
        );
        expect(rpc.mock.calls.filter(([name]) => name === 'reschedule_recurring_occurrence')).toHaveLength(1);

        const moved = { ...original, planned_date: '2026-12-12', recurrence_revision: 6 } as Task;
        mockCoherentReadOnce([moved], 'user-1', recurringMetadata(moved));
        rescheduleRpc.request.resolve({
            data: {
                operation: 'reschedule',
                task_id: recurringTaskId,
                series_id: recurringSeriesId,
                rule_id: recurringRuleId,
                affected_task_ids: [recurringTaskId],
                applied_revision: 4,
                current_task_revision: 6,
                current_series_revision: 4,
                refresh_required: true,
            },
            error: null,
        });
        await Promise.all([first, duplicate]);

        expect(store.tasks()[0].planned_date).toBe('2026-12-12');
    });

    it('retries an uncertain reschedule only through the explicit boundary with its original parameters', async () => {
        await authenticateApiOnly();
        const original = recurringTask('pending');
        const moved = { ...original, due_date: '2026-12-13', recurrence_revision: 6 } as Task;
        mockCoherentReadOnce([original], 'user-1', recurringMetadata(original));
        rpc.mockRejectedValueOnce(new Error('reschedule response lost'));
        mockCoherentReadOnce([original], 'user-1', recurringMetadata(original));

        await expect(store.updateDueDate(original, '2026-12-13')).rejects.toThrow(
            'reschedule response lost',
        );
        expect(store.mutating()).toBe(false);
        const originalRequest = rpc.mock.calls[1][1];
        await expect(store.updateDueDate(original, '2026-12-14')).rejects.toThrow(
            'An unresolved recurring operation exists; retry it explicitly first.',
        );
        await expect(store.toggleDone(original)).rejects.toThrow(
            'An unresolved recurring operation exists; retry it explicitly first.',
        );

        mockCoherentReadOnce([original], 'user-1', recurringMetadata(original));
        mockRescheduleReceipt();
        mockCoherentReadOnce([moved], 'user-1', recurringMetadata(moved));
        await store.retryRecurringOccurrenceReschedule(recurringTaskId);

        expect(store.mutating()).toBe(false);
        expect(rpc.mock.calls[4]).toEqual(['reschedule_recurring_occurrence', originalRequest]);
        expect(store.tasks()[0].due_date).toBe('2026-12-13');
    });

    it('coordinates outcome and reschedule operations on the same occurrence', async () => {
        await authenticateApiOnly();
        const original = recurringTask('pending');
        const moved = { ...original, planned_date: '2026-12-12', recurrence_revision: 6 } as Task;
        store.tasks.set([original]);
        mockCoherentReadOnce([original], 'user-1', recurringMetadata(original));
        const rescheduleRpc = pendingRpc();
        const rescheduling = store.updatePlannedDate(original, '2026-12-12');
        await rescheduleRpc.started;

        await expect(store.toggleDone(original)).rejects.toThrow(
            'A different recurring operation is already in progress.',
        );
        mockCoherentReadOnce([moved], 'user-1', recurringMetadata(moved));
        rescheduleRpc.request.resolve({
            data: {
                operation: 'reschedule',
                task_id: recurringTaskId,
                series_id: recurringSeriesId,
                rule_id: recurringRuleId,
                affected_task_ids: [recurringTaskId],
                applied_revision: 4,
                current_task_revision: 6,
                current_series_revision: 4,
                refresh_required: true,
            },
            error: null,
        });
        await rescheduling;

        expect(store.mutating()).toBe(false);
        expect(rpc.mock.calls.some(([name]) => name === 'complete_recurring_occurrence')).toBe(
            false,
        );
        expect(rpc.mock.calls.filter(([name]) => name === 'reschedule_recurring_occurrence')).toHaveLength(1);
    });

    it('shares the per-series guard between an outcome and another occurrence reschedule', async () => {
        await authenticateApiOnly();
        const firstTask = recurringTask('pending');
        const secondTask = {
            ...recurringTask('pending'),
            id: '55555555-5555-4555-8555-555555555555',
            recurrence_index: 1,
            original_scheduled_date: '2026-12-09',
            planned_date: '2026-12-09',
        } as Task;
        const metadata = {
            ...recurringMetadata(firstTask),
            slots: [
                ...recurringMetadata(firstTask).slots,
                {
                    task_id: secondTask.id,
                    series_id: recurringSeriesId,
                    rule_id: recurringRuleId,
                    recurrence_index: 1,
                    outcome: 'pending',
                    recurrence_advanced_at: null,
                    original_scheduled_date: '2026-12-09',
                },
            ],
        };
        store.tasks.set([firstTask, secondTask]);
        mockCoherentReadOnce([firstTask, secondTask], 'user-1', metadata);
        const outcomeRpc = pendingRpc();
        const completing = store.toggleDone(firstTask);
        await outcomeRpc.started;

        mockCoherentReadOnce([firstTask, secondTask], 'user-1', metadata);
        await expect(store.updatePlannedDate(secondTask, '2026-12-15')).rejects.toThrow(
            'Another recurring operation for this series is in progress.',
        );
        expect(rpc.mock.calls.some(([name]) => name === 'reschedule_recurring_occurrence')).toBe(
            false,
        );

        const completed = recurringTask('completed', 6);
        mockCoherentReadOnce([completed, secondTask], 'user-1', {
            ...metadata,
            series: [{ ...recurringSeries, generation_revision: 5 }],
            slots: [
                { ...metadata.slots[0], outcome: 'completed' },
                metadata.slots[1],
            ],
        });
        outcomeRpc.request.resolve({
            data: {
                operation: 'complete',
                task_id: recurringTaskId,
                series_id: recurringSeriesId,
                affected_task_ids: [recurringTaskId],
                applied_revision: 5,
                current_task_revision: 6,
                current_series_revision: 5,
                refresh_required: true,
            },
            error: null,
        });
        await completing;
    });

    it('waits for a delayed coherent reschedule snapshot before publishing the new date', async () => {
        await authenticateApiOnly();
        const original = recurringTask('pending');
        const moved = { ...original, planned_date: '2026-12-12', recurrence_revision: 6 } as Task;
        store.tasks.set([original]);
        mockCoherentReadOnce([original], 'user-1', recurringMetadata(original));
        mockRescheduleReceipt();
        const finalRead = pendingRpc();
        const operation = store.updatePlannedDate(original, '2026-12-12');
        await finalRead.started;

        expect(store.tasks()[0].planned_date).toBe(original.planned_date);
        finalRead.request.resolve({
            data: coherentResponse([moved], 'user-1', recurringMetadata(moved)),
            error: null,
        });
        await operation;

        expect(store.tasks()[0].planned_date).toBe('2026-12-12');
    });

    it('does not accept a superseded reschedule read and recovers through a later coherent publication', async () => {
        await authenticateApiOnly();
        const original = recurringTask('pending');
        const moved = { ...original, planned_date: '2026-12-12', recurrence_revision: 6 } as Task;
        mockCoherentReadOnce([original], 'user-1', recurringMetadata(original));
        mockRescheduleReceipt();
        const postMutationRead = pendingRpc();
        const operation = store.updatePlannedDate(original, '2026-12-12');
        await postMutationRead.started;

        const newerRead = pendingRpc();
        const newerRefresh = store.refreshTasks();
        await newerRead.started;
        const recoveryRead = pendingRpc();
        newerRead.request.resolve({ data: null, error: new Error('newer read failed') });
        await expect(newerRefresh).rejects.toThrow('newer read failed');
        postMutationRead.request.resolve({
            data: coherentResponse([moved], 'user-1', recurringMetadata(moved)),
            error: null,
        });

        await recoveryRead.started;
        recoveryRead.request.resolve({
            data: coherentResponse([moved], 'user-1', recurringMetadata(moved)),
            error: null,
        });
        await operation;

        expect(store.tasks()[0].planned_date).toBe('2026-12-12');
        expect(rpc.mock.calls.filter(([name]) => name === 'reschedule_recurring_occurrence')).toHaveLength(1);
    });

    it('does not publish a late reschedule receipt after logout and account switch', async () => {
        await authenticateApiOnly();
        const original = recurringTask('pending');
        mockCoherentReadOnce([original], 'user-1', recurringMetadata(original));
        const rescheduleRpc = pendingRpc();
        const operation = store.updatePlannedDate(original, '2026-12-12');
        await rescheduleRpc.started;

        mockCoherentReadOnce([], 'user-2');
        userId.set('user-2');
        TestBed.tick();
        await vi.waitFor(() => expect(store.recurrenceServerSnapshot()?.ownerId).toBe('user-2'));
        rescheduleRpc.request.resolve({
            data: {
                operation: 'reschedule',
                task_id: recurringTaskId,
                series_id: recurringSeriesId,
                rule_id: recurringRuleId,
                affected_task_ids: [recurringTaskId],
                applied_revision: 4,
                current_task_revision: 6,
                current_series_revision: 4,
                refresh_required: true,
            },
            error: null,
        });
        await expect(operation).rejects.toThrow('Mutation cancelled: session changed');

        expect(store.tasks()).toEqual([]);
        expect(store.recurrenceServerSnapshot()?.ownerId).toBe('user-2');
    });

    it('rejects recurring cross-column placement rather than losing its ordering request', async () => {
        await authenticateApiOnly();
        const original = recurringTask('pending');
        const placement = { previousTaskId: null, nextTaskId: null };
        mockCoherentReadOnce([original], 'user-1', recurringMetadata(original));

        await expect(
            store.updatePlannedDate(original, '2026-12-12', placement),
        ).rejects.toThrow('Recurring drag-to-reschedule with ordering placement is unsupported.');

        expect(rpc.mock.calls.some(([name]) => name === 'reschedule_recurring_occurrence')).toBe(
            false,
        );
        expect(update).not.toHaveBeenCalled();
    });

    it('keeps same-date recurring ordering separate from occurrence rescheduling', async () => {
        await authenticateApiOnly();
        const original = {
            ...recurringTask('pending'),
            planned_date: '2026-12-08',
            planned_position: 3000,
        } as Task;
        const neighbor = createTask({
            id: 'ordered-neighbor',
            planned_date: '2026-12-08',
            planned_position: 5000,
        });
        store.tasks.set([original, neighbor]);
        mockCoherentReadOnce([original, neighbor], 'user-1', recurringMetadata(original));
        single.mockResolvedValueOnce({
            data: { ...original, planned_position: 4000 },
            error: null,
        });

        await store.updatePlannedDate(original, '2026-12-08', {
            previousTaskId: null,
            nextTaskId: neighbor.id,
        });

        expect(update).toHaveBeenCalledWith({ planned_position: 4000 });
        expect(rpc.mock.calls.some(([name]) => name === 'reschedule_recurring_occurrence')).toBe(
            false,
        );
    });

    it('keeps recurring rescheduling default-off and requires API-only synchronization', async () => {
        await authenticateForCreation();
        const linkedTask = recurringTask('pending');
        store.tasks.set([linkedTask]);

        await expect(store.updatePlannedDate(linkedTask, '2026-12-12')).rejects.toThrow(
            'Recurring occurrence reschedule requires a supported recurrence operation.',
        );
        TestBed.inject(TASK_SYNC_CONFIG).recurrenceReadEnabled = true;
        await expect(store.updatePlannedDate(linkedTask, '2026-12-12')).rejects.toThrow(
            'Recurring occurrence actions require API-only synchronization.',
        );

        expect(update).not.toHaveBeenCalled();
        expect(rpc).not.toHaveBeenCalled();
    });

    it.each([
        ['complete', 'pending', 'completed'],
        ['skip', 'pending', 'skipped'],
        ['restore', 'completed', 'pending'],
    ] as const)(
        'routes recurring %s through its RPC and publishes only its coherent result',
        async (operation, startingOutcome, finalOutcome) => {
            vi.useFakeTimers();
            vi.setSystemTime(new Date('2026-12-09T12:00:00.000Z'));
            await authenticateApiOnly();
            const fixtureDate = getLocalDateString(new Date());
            const startingTask = withOccurrenceDate(recurringTask(startingOutcome), fixtureDate);
            const snapshotTask =
                finalOutcome === 'skipped'
                    ? []
                    : [withOccurrenceDate(recurringTask(finalOutcome), fixtureDate)];
            mockCoherentReadOnce([startingTask], 'user-1', recurringMetadata(startingTask));
            mockOutcomeReceipt(operation);
            mockCoherentReadOnce(
                snapshotTask,
                'user-1',
                recurringMetadata(startingTask, finalOutcome),
            );

            const action =
                operation === 'skip'
                    ? store.skipRecurringOccurrence(recurringTaskId)
                    : store.toggleDone(
                          createTask({
                              id: recurringTaskId,
                              is_done: startingOutcome === 'completed',
                          }),
                      );
            await action;
            expect(store.mutating()).toBe(false);

            const outcomeCall = rpc.mock.calls.find(
                ([name]) => name === `${operation}_recurring_occurrence`,
            );
            expect(outcomeCall).toBeDefined();
            expect(outcomeCall?.[1]).toMatchObject({
                p_task_id: recurringTaskId,
                p_expected_task_revision: 5,
                p_expected_series_revision: 4,
                p_request_id: expect.stringMatching(/^[\da-f-]{36}$/i),
            });
            expect(rpc).toHaveBeenCalledTimes(3);
            if (finalOutcome === 'skipped') expect(store.tasks()).toEqual([]);
            else expect(store.tasks()[0]).toMatchObject({ recurrence_outcome: finalOutcome });
        },
    );

    it('keeps ordinary completion on the task table when recurrence reads are opted in', async () => {
        await authenticateApiOnly();
        const ordinary = createTask({ id: 'ordinary-task' });
        store.tasks.set([ordinary]);
        mockCoherentReadOnce([ordinary]);
        single.mockResolvedValueOnce({
            data: {
                ...ordinary,
                is_done: true,
                status: 'done',
                completed_at: '2026-12-08T12:00:00Z',
            },
            error: null,
        });

        await store.toggleDone(ordinary);

        expect(update).toHaveBeenCalledWith({ is_done: true, status: 'done' });
        expect(rpc.mock.calls.some(([name]) => String(name).endsWith('_recurring_occurrence'))).toBe(
            false,
        );
        expect(store.tasks()[0]).toMatchObject({ is_done: true, status: 'done' });
    });

    it('does not restore an ordinary task when a stale completion intention meets a remote completion', async () => {
        await authenticateApiOnly();
        const stalePending = createTask({ id: 'ordinary-task', is_done: false });
        const remoteCompleted = {
            ...stalePending,
            is_done: true,
            status: 'done',
            completed_at: '2026-12-08T12:00:00Z',
        } as Task;
        store.tasks.set([stalePending]);
        mockCoherentReadOnce([remoteCompleted]);

        await store.toggleDone(stalePending);

        expect(update).not.toHaveBeenCalled();
        expect(store.tasks()[0]).toMatchObject({ is_done: true, status: 'done' });
    });

    it('does not turn a stale requested Complete into Restore after a remote completion', async () => {
        await authenticateApiOnly();
        const stalePendingTask = recurringTask('pending');
        const remoteCompleted = recurringTask('completed', 6);
        store.tasks.set([stalePendingTask]);
        mockCoherentReadOnce([remoteCompleted], 'user-1', recurringMetadata(remoteCompleted));

        await store.toggleDone(createTask({ id: recurringTaskId, is_done: false }));

        expect(rpc).toHaveBeenCalledTimes(1);
        expect(store.tasks()[0]).toMatchObject({
            is_done: true,
            recurrence_outcome: 'completed',
        });
    });

    it('keeps an uncertain request ID for an explicit retry and does not complete from a timeout alone', async () => {
        await authenticateApiOnly();
        const startingTask = recurringTask('pending');
        mockCoherentReadOnce([startingTask], 'user-1', recurringMetadata(startingTask));
        rpc.mockRejectedValueOnce(new Error('request timed out'));
        mockCoherentReadOnce([startingTask], 'user-1', recurringMetadata(startingTask));

        await expect(store.toggleDone(createTask({ id: recurringTaskId }))).rejects.toThrow(
            'request timed out',
        );
        expect(store.mutating()).toBe(false);
        const firstRequest = rpc.mock.calls[1][1].p_request_id;
        expect(store.tasks()[0]).toMatchObject({ recurrence_outcome: 'pending', is_done: false });

        await expect(store.skipRecurringOccurrence(recurringTaskId)).rejects.toThrow(
            'An unresolved recurring operation exists; retry it explicitly first.',
        );
        mockCoherentReadOnce([startingTask], 'user-1', recurringMetadata(startingTask));
        mockOutcomeReceipt('complete');
        const completedTask = recurringTask('completed', 6);
        mockCoherentReadOnce([completedTask], 'user-1', recurringMetadata(completedTask));
        await store.retryRecurringOccurrenceOutcome(recurringTaskId);

        expect(store.mutating()).toBe(false);
        expect(rpc.mock.calls[4][1].p_request_id).toBe(firstRequest);
        expect(store.tasks()[0]).toMatchObject({ recurrence_outcome: 'completed', is_done: true });
    });

    it('replays an uncertain Skip receipt when both archived body and slot key are outside the horizon', async () => {
        await authenticateApiOnly();
        const pendingTask = recurringTask('pending');
        mockCoherentReadOnce([pendingTask], 'user-1', recurringMetadata(pendingTask));
        rpc.mockRejectedValueOnce(new Error('response timed out'));
        mockCoherentReadOnce([]);

        await expect(store.skipRecurringOccurrence(recurringTaskId)).rejects.toThrow(
            'response timed out',
        );
        const originalRequest = rpc.mock.calls[1][1];
        expect(store.tasks()).toEqual([]);

        mockCoherentReadOnce([]);
        mockOutcomeReceipt('skip');
        mockCoherentReadOnce([]);
        await store.retryRecurringOccurrenceOutcome(recurringTaskId);

        expect(rpc.mock.calls[4]).toEqual(['skip_recurring_occurrence', originalRequest]);
    });

    it('replays an uncertain Complete as Complete after another device changes the visible outcome', async () => {
        await authenticateApiOnly();
        const pendingTask = recurringTask('pending');
        const remoteCompleted = recurringTask('completed', 6);
        const remoteMetadata = {
            ...recurringMetadata(remoteCompleted),
            series: [{ ...recurringSeries, generation_revision: 5 }],
        };
        mockCoherentReadOnce([pendingTask], 'user-1', recurringMetadata(pendingTask));
        rpc.mockRejectedValueOnce(new Error('response lost'));
        mockCoherentReadOnce([remoteCompleted], 'user-1', remoteMetadata);
        await expect(store.toggleDone(createTask({ id: recurringTaskId }))).rejects.toThrow(
            'response lost',
        );
        const originalRequest = rpc.mock.calls[1][1];

        await expect(
            store.toggleDone({ ...remoteCompleted, is_done: true }),
        ).rejects.toThrow('An unresolved recurring operation exists; retry it explicitly first.');
        mockCoherentReadOnce([remoteCompleted], 'user-1', remoteMetadata);
        rpc.mockResolvedValueOnce({
            data: null,
            error: { code: '40001', message: 'Occurrence changed on another device' },
        });
        mockCoherentReadOnce([remoteCompleted], 'user-1', remoteMetadata);
        await expect(store.retryRecurringOccurrenceOutcome(recurringTaskId)).rejects.toThrow(
            'Occurrence changed on another device',
        );

        expect(rpc.mock.calls[4]).toEqual(['complete_recurring_occurrence', originalRequest]);
        expect(rpc.mock.calls.some(([name]) => name === 'restore_recurring_occurrence')).toBe(false);
    });

    it('replays an uncertain Restore as Restore after another device reopens the occurrence', async () => {
        await authenticateApiOnly();
        const completedTask = recurringTask('completed', 5);
        const remotePending = recurringTask('pending', 6);
        const remoteMetadata = {
            ...recurringMetadata(remotePending),
            series: [{ ...recurringSeries, generation_revision: 5 }],
        };
        mockCoherentReadOnce([completedTask], 'user-1', recurringMetadata(completedTask));
        rpc.mockRejectedValueOnce(new Error('response lost'));
        mockCoherentReadOnce([remotePending], 'user-1', remoteMetadata);
        await expect(
            store.toggleDone(createTask({ id: recurringTaskId, is_done: true })),
        ).rejects.toThrow('response lost');
        const originalRequest = rpc.mock.calls[1][1];

        await expect(
            store.toggleDone({ ...remotePending, is_done: false }),
        ).rejects.toThrow('An unresolved recurring operation exists; retry it explicitly first.');
        mockCoherentReadOnce([remotePending], 'user-1', remoteMetadata);
        rpc.mockResolvedValueOnce({
            data: null,
            error: { code: '40001', message: 'Occurrence changed on another device' },
        });
        mockCoherentReadOnce([remotePending], 'user-1', remoteMetadata);
        await expect(store.retryRecurringOccurrenceOutcome(recurringTaskId)).rejects.toThrow(
            'Occurrence changed on another device',
        );

        expect(rpc.mock.calls[4]).toEqual(['restore_recurring_occurrence', originalRequest]);
        expect(rpc.mock.calls.some(([name]) => name === 'complete_recurring_occurrence')).toBe(
            false,
        );
    });

    it('deduplicates repeated submissions for the same occurrence while its request is active', async () => {
        await authenticateApiOnly();
        const startingTask = recurringTask('pending');
        const read = pendingRpc();
        const first = store.toggleDone(createTask({ id: recurringTaskId }));
        const duplicate = store.toggleDone(createTask({ id: recurringTaskId }));
        await read.started;
        expect(rpc).toHaveBeenCalledTimes(1);

        mockOutcomeReceipt('complete');
        const completedTask = recurringTask('completed', 6);
        mockCoherentReadOnce([completedTask], 'user-1', recurringMetadata(completedTask));
        read.request.resolve({
            data: coherentResponse([startingTask], 'user-1', recurringMetadata(startingTask)),
            error: null,
        });
        await Promise.all([first, duplicate]);

        expect(rpc.mock.calls.filter(([name]) => name === 'complete_recurring_occurrence')).toHaveLength(1);
    });

    it('keeps the series guard when another occurrence in the series is submitted concurrently', async () => {
        const firstOccurrenceDate = getLocalDateString();
        const secondOccurrenceDate = addLocalDays(firstOccurrenceDate, 1);
        await authenticateApiOnly();
        const firstTask = {
            ...recurringTask('pending'),
            planned_date: firstOccurrenceDate,
            original_scheduled_date: firstOccurrenceDate,
            original_available_at: `${firstOccurrenceDate}T00:00:00Z`,
            recurrence_calendar_anchor_date: firstOccurrenceDate,
        } as Task;
        const secondTask = {
            ...recurringTask('pending'),
            id: '44444444-4444-4444-8444-444444444444',
            recurrence_index: 1,
            planned_date: secondOccurrenceDate,
            original_scheduled_date: secondOccurrenceDate,
            original_available_at: `${secondOccurrenceDate}T00:00:00Z`,
            recurrence_calendar_anchor_date: firstOccurrenceDate,
        } as Task;
        const bothPending = {
            ...recurringMetadata(firstTask),
            slots: [
                {
                    task_id: recurringTaskId,
                    series_id: recurringSeriesId,
                    rule_id: recurringRuleId,
                    recurrence_index: 0,
                    outcome: 'pending',
                    recurrence_advanced_at: null,
                    original_scheduled_date: firstOccurrenceDate,
                },
                {
                    task_id: secondTask.id,
                    series_id: recurringSeriesId,
                    rule_id: recurringRuleId,
                    recurrence_index: 1,
                    outcome: 'pending',
                    recurrence_advanced_at: null,
                    original_scheduled_date: secondOccurrenceDate,
                },
            ],
        };
        store.tasks.set([firstTask, secondTask]);
        mockCoherentReadOnce([firstTask, secondTask], 'user-1', bothPending);
        const firstOutcome = pendingRpc();
        const first = store.toggleDone(createTask({ id: recurringTaskId }));
        await firstOutcome.started;

        mockCoherentReadOnce([firstTask, secondTask], 'user-1', bothPending);
        await expect(store.skipRecurringOccurrence(secondTask.id)).rejects.toThrow(
            'Another outcome for this series is already in progress.',
        );
        mockOutcomeReceipt('complete');
        const completedFirst = {
            ...withOccurrenceDate(recurringTask('completed', 6), firstOccurrenceDate),
            recurrence_calendar_anchor_date: firstOccurrenceDate,
        } as Task;
        const finalMetadata = {
            ...bothPending,
            series: [{ ...recurringSeries, generation_revision: 5 }],
            slots: [
                {
                    task_id: recurringTaskId,
                    series_id: recurringSeriesId,
                    rule_id: recurringRuleId,
                    recurrence_index: 0,
                    outcome: 'completed',
                    recurrence_advanced_at: null,
                    original_scheduled_date: firstOccurrenceDate,
                },
                bothPending.slots[1],
            ],
        };
        const finalRead = pendingRpc();
        firstOutcome.request.resolve({
            data: {
                operation: 'complete',
                task_id: recurringTaskId,
                series_id: recurringSeriesId,
                affected_task_ids: [recurringTaskId],
                applied_revision: 5,
                current_task_revision: 6,
                current_series_revision: 5,
                refresh_required: true,
            },
            error: null,
        });
        await finalRead.started;
        finalRead.request.resolve({
            data: coherentResponse([completedFirst, secondTask], 'user-1', finalMetadata),
            error: null,
        });
        await first;
        expect(rpc.mock.calls.filter(([name]) => name === 'complete_recurring_occurrence')).toHaveLength(1);
        expect(rpc.mock.calls.filter(([name]) => name === 'skip_recurring_occurrence')).toHaveLength(0);

        const afterSecondSkip = {
            ...finalMetadata,
            series: [{ ...recurringSeries, generation_revision: 6 }],
            slots: [
                finalMetadata.slots[0],
                {
                    task_id: secondTask.id,
                    series_id: recurringSeriesId,
                    rule_id: recurringRuleId,
                    recurrence_index: 1,
                    outcome: 'skipped',
                    recurrence_advanced_at: null,
                    original_scheduled_date: secondOccurrenceDate,
                },
            ],
        };
        mockCoherentReadOnce([completedFirst, secondTask], 'user-1', finalMetadata);
        rpc.mockResolvedValueOnce({
            data: {
                operation: 'skip',
                task_id: secondTask.id,
                series_id: recurringSeriesId,
                affected_task_ids: [secondTask.id],
                applied_revision: 6,
                current_task_revision: 6,
                current_series_revision: 6,
                refresh_required: true,
            },
            error: null,
        });
        mockCoherentReadOnce([completedFirst], 'user-1', afterSecondSkip);
        await store.skipRecurringOccurrence(secondTask.id);

        const subsequentSkip = rpc.mock.calls.find(
            ([name]) => name === 'skip_recurring_occurrence',
        );
        expect(subsequentSkip?.[1]).toMatchObject({
            p_task_id: secondTask.id,
            p_expected_task_revision: 5,
            p_expected_series_revision: 5,
            p_request_id: expect.stringMatching(/^[\da-f-]{36}$/i),
        });
        expect(subsequentSkip?.[1].p_request_id).not.toBe(
            rpc.mock.calls.find(([name]) => name === 'complete_recurring_occurrence')?.[1]
                .p_request_id,
        );
    });

    it('waits for the coherent read to publish a returned completion-based successor', async () => {
        await authenticateApiOnly();
        const startingTask = completionBasedTask(
            recurringTaskId,
            'pending',
            0,
            '2026-12-08',
            5,
        );
        store.tasks.set([startingTask]);
        const successorId = '44444444-4444-4444-8444-444444444444';
        const completedTask = completionBasedTask(
            recurringTaskId,
            'completed',
            0,
            '2026-12-08',
            6,
            '2026-12-08T12:00:01Z',
        );
        const successor = completionBasedTask(
            successorId,
            'pending',
            1,
            '2026-12-09',
            1,
            null,
            recurringTaskId,
        );
        mockCoherentReadOnce(
            [startingTask],
            'user-1',
            completionBasedMetadata([startingTask], 4, recurringTaskId),
        );
        const outcome = pendingRpc();
        const operation = store.toggleDone(createTask({ id: recurringTaskId }));
        await outcome.started;
        const refresh = pendingRpc();
        outcome.request.resolve({
            data: {
                operation: 'complete',
                task_id: recurringTaskId,
                series_id: recurringSeriesId,
                affected_task_ids: [recurringTaskId, successorId],
                applied_revision: 5,
                current_task_revision: 6,
                current_series_revision: 5,
                refresh_required: true,
            },
            error: null,
        });
        await refresh.started;
        expect(store.tasks().map((task) => task.id)).toEqual([recurringTaskId]);

        refresh.request.resolve({
            data: coherentResponse(
                [completedTask, successor],
                'user-1',
                completionBasedMetadata([completedTask, successor], 5, successorId),
            ),
            error: null,
        });
        await operation;
        expect(store.tasks().map((task) => task.id).sort()).toEqual(
            [recurringTaskId, successorId].sort(),
        );
        expect(store.tasks().find((task) => task.id === successorId)).toMatchObject({
            generated_from_task_id: recurringTaskId,
            recurrence_outcome: 'pending',
        });
    });

    it('archives a completion-based Skip and publishes its successor only from the coherent snapshot', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-12-09T12:00:00.000Z'));
        await authenticateApiOnly();
        const fixtureDate = getLocalDateString(new Date());
        const successorDate = addLocalDays(fixtureDate, 1);
        const startingTask = completionBasedTask(recurringTaskId, 'pending', 0, fixtureDate, 5);
        const successorId = '44444444-4444-4444-8444-444444444444';
        const successor = completionBasedTask(
            successorId,
            'pending',
            1,
            successorDate,
            1,
            null,
            recurringTaskId,
        );
        store.tasks.set([startingTask]);
        mockCoherentReadOnce(
            [startingTask],
            'user-1',
            completionBasedMetadata([startingTask], 4, recurringTaskId),
        );
        const outcome = pendingRpc();
        const operation = store.skipRecurringOccurrence(recurringTaskId);
        await outcome.started;

        const afterSkipMetadata = {
            series: [
                {
                    ...recurringSeries,
                    mode: 'after_completion',
                    generation_revision: 5,
                    last_generated_index: 1,
                    advancing_task_id: successorId,
                },
            ],
            rules: [{ ...recurringRule, mode: 'after_completion', unfinished_policy: null }],
            slots: [
                {
                    task_id: recurringTaskId,
                    series_id: recurringSeriesId,
                    rule_id: recurringRuleId,
                    recurrence_index: 0,
                    outcome: 'skipped',
                    recurrence_advanced_at: `${fixtureDate}T12:00:01Z`,
                    original_scheduled_date: fixtureDate,
                },
                {
                    task_id: successorId,
                    series_id: recurringSeriesId,
                    rule_id: recurringRuleId,
                    recurrence_index: 1,
                    outcome: 'pending',
                    recurrence_advanced_at: null,
                    original_scheduled_date: successorDate,
                },
            ],
        };
        const finalRead = pendingRpc();
        outcome.request.resolve({
            data: {
                operation: 'skip',
                task_id: recurringTaskId,
                series_id: recurringSeriesId,
                affected_task_ids: [recurringTaskId, successorId],
                applied_revision: 5,
                current_task_revision: 6,
                current_series_revision: 5,
                refresh_required: true,
            },
            error: null,
        });
        await finalRead.started;
        expect(store.tasks().map((task) => task.id)).toEqual([recurringTaskId]);

        finalRead.request.resolve({
            data: coherentResponse([successor], 'user-1', afterSkipMetadata),
            error: null,
        });
        await operation;
        expect(store.tasks().map((task) => task.id)).toEqual([successorId]);
        expect(store.recurrenceServerSnapshot()?.materializedSlots).toMatchObject([
            { taskId: recurringTaskId, outcome: 'skipped' },
            { taskId: successorId, outcome: 'pending' },
        ]);
    });

    it('does not resurrect a skipped occurrence when an older coherent read finishes last', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-12-09T12:00:00.000Z'));
        await authenticateApiOnly();
        const fixtureDate = getLocalDateString(new Date());
        const pendingTask = withOccurrenceDate(recurringTask('pending'), fixtureDate);
        mockCoherentReadOnce([pendingTask], 'user-1', recurringMetadata(pendingTask));
        const outcome = pendingRpc();
        const operation = store.skipRecurringOccurrence(recurringTaskId);
        await outcome.started;

        const staleRead = pendingRpc();
        const staleRefresh = store.refreshTasks();
        await staleRead.started;
        const skippedMetadata = recurringMetadata(pendingTask, 'skipped');
        const finalRead = pendingRpc();
        outcome.request.resolve({
            data: {
                operation: 'skip',
                task_id: recurringTaskId,
                series_id: recurringSeriesId,
                affected_task_ids: [recurringTaskId],
                applied_revision: 5,
                current_task_revision: 6,
                current_series_revision: 5,
                refresh_required: true,
            },
            error: null,
        });
        await finalRead.started;
        finalRead.request.resolve({
            data: coherentResponse([], 'user-1', skippedMetadata),
            error: null,
        });
        await operation;

        staleRead.request.resolve({
            data: coherentResponse([pendingTask], 'user-1', recurringMetadata(pendingTask)),
            error: null,
        });
        await staleRefresh;
        expect(store.tasks()).toEqual([]);
        expect(store.recurrenceServerSnapshot()?.materializedSlots[0].outcome).toBe('skipped');
    });

    it('does not reconcile an outcome response into a different account session', async () => {
        TestBed.inject(TASK_SYNC_CONFIG).mode = 'api-only';
        await authenticateForCreation('owner-a');
        TestBed.inject(TASK_SYNC_CONFIG).recurrenceReadEnabled = true;
        const taskA = { ...recurringTask('pending'), user_id: 'owner-a' } as Task;
        const metadataA = {
            ...recurringMetadata(taskA),
            series: [{ ...recurringSeries, user_id: 'owner-a' }],
            rules: [{ ...recurringRule, user_id: 'owner-a' }],
        };
        mockCoherentReadOnce([taskA], 'owner-a', metadataA);
        const outcome = pendingRpc();
        const operation = store.toggleDone(createTask({ id: recurringTaskId, user_id: 'owner-a' }));
        await outcome.started;

        const accountBRead = pendingRpc();
        userId.set('owner-b');
        TestBed.tick();
        await accountBRead.started;
        outcome.request.resolve({
            data: {
                operation: 'complete',
                task_id: recurringTaskId,
                series_id: recurringSeriesId,
                affected_task_ids: [recurringTaskId],
                applied_revision: 5,
                current_task_revision: 6,
                current_series_revision: 5,
                refresh_required: true,
            },
            error: null,
        });
        await expect(operation).rejects.toThrow('Mutation cancelled: session changed');

        accountBRead.request.resolve({ data: coherentResponse([], 'owner-b'), error: null });
        await vi.waitFor(() => expect(store.recurrenceServerSnapshot()?.ownerId).toBe('owner-b'));
        expect(store.tasks()).toEqual([]);
    });

    it('does not let a late outcome failure overwrite a same-account reauthentication session', async () => {
        await authenticateApiOnly();
        const pendingTask = recurringTask('pending');
        mockCoherentReadOnce([pendingTask], 'user-1', recurringMetadata(pendingTask));
        const outcome = pendingRpc();
        const operation = store.toggleDone(createTask({ id: recurringTaskId }));
        await outcome.started;

        userId.set(null);
        TestBed.tick();
        const reauthenticatedRead = pendingRpc();
        userId.set('user-1');
        TestBed.tick();
        await reauthenticatedRead.started;
        outcome.request.reject(new Error('late outcome transport failure'));
        await expect(operation).rejects.toThrow('late outcome transport failure');

        reauthenticatedRead.request.resolve({ data: coherentResponse([]), error: null });
        await vi.waitFor(() => expect(store.recurrenceServerSnapshot()?.ownerId).toBe('user-1'));
        expect(store.error()).toBeNull();
        expect(store.tasks()).toEqual([]);
    });

    it('retains an acknowledged receipt identity when post-mutation refresh is superseded', async () => {
        await authenticateApiOnly();
        const pendingTask = recurringTask('pending');
        const completedTask = recurringTask('completed', 6);
        mockCoherentReadOnce([pendingTask], 'user-1', recurringMetadata(pendingTask));
        mockOutcomeReceipt('complete');
        const postMutationRead = pendingRpc();
        const operation = store.toggleDone(createTask({ id: recurringTaskId }));
        await postMutationRead.started;

        const newerRead = pendingRpc();
        const newerRefresh = store.refreshTasks();
        await newerRead.started;
        const recoveryRead = pendingRpc();
        newerRead.request.resolve({ data: null, error: new Error('newer read failed') });
        await expect(newerRefresh).rejects.toThrow('newer read failed');
        postMutationRead.request.resolve({
            data: coherentResponse([completedTask], 'user-1', recurringMetadata(completedTask)),
            error: null,
        });

        await recoveryRead.started;
        recoveryRead.request.resolve({ data: null, error: new Error('recovery read failed') });
        await expect(operation).rejects.toThrow('coherent refresh was superseded');
        const originalRequest = rpc.mock.calls[1][1];

        mockCoherentReadOnce([completedTask], 'user-1', recurringMetadata(completedTask));
        mockOutcomeReceipt('complete');
        mockCoherentReadOnce([completedTask], 'user-1', recurringMetadata(completedTask));
        await store.retryRecurringOccurrenceOutcome(recurringTaskId);

        expect(rpc.mock.calls[6]).toEqual(['complete_recurring_occurrence', originalRequest]);
    });

    it('preserves an unrelated pending content edit during outcome refresh reconciliation', async () => {
        await authenticateApiOnly();
        const recurring = recurringTask('pending');
        const unrelated = createTask({ id: 'unrelated-task', title: 'Server title' });
        store.tasks.set([recurring, unrelated]);
        mockCoherentReadOnce(
            [recurring, unrelated],
            'user-1',
            recurringMetadata(recurring),
        );
        const outcome = pendingRpc();
        const operation = store.toggleDone(createTask({ id: recurringTaskId }));
        await outcome.started;

        const finalRead = pendingRpc();
        outcome.request.resolve({
            data: {
                operation: 'complete',
                task_id: recurringTaskId,
                series_id: recurringSeriesId,
                affected_task_ids: [recurringTaskId],
                applied_revision: 5,
                current_task_revision: 6,
                current_series_revision: 5,
                refresh_required: true,
            },
            error: null,
        });
        await finalRead.started;

        const save = deferred<{ data: { title: string; description: null }; error: null }>();
        single.mockReturnValueOnce(save.promise);
        const editing = store.updateContent(unrelated, {
            title: 'Local title',
            description: null,
        });
        const completed = recurringTask('completed', 6);
        finalRead.request.resolve({
            data: coherentResponse(
                [completed, unrelated],
                'user-1',
                recurringMetadata(completed),
            ),
            error: null,
        });
        await operation;
        expect(store.tasks().find((task) => task.id === unrelated.id)?.title).toBe('Local title');

        save.resolve({ data: { title: 'Local title', description: null }, error: null });
        await editing;
        expect(store.tasks().find((task) => task.id === unrelated.id)?.title).toBe('Local title');
    });

    it('blocks unsupported linked-task lifecycle writes while keeping content edits available', async () => {
        const linkedTask = {
            ...recurringTask('pending'),
            id: recurringTaskId,
        } as Task;
        store.tasks.set([linkedTask]);

        await expect(store.toggleDone(linkedTask)).rejects.toThrow(
            'Recurring completion requires the recurrence-aware API-only read path.',
        );
        await expect(store.updatePlannedDate(linkedTask, '2026-12-09')).rejects.toThrow(
            'Recurring occurrence reschedule requires a supported recurrence operation.',
        );
        await expect(store.remove(recurringTaskId)).rejects.toThrow(
            'Recurring occurrence delete requires a supported recurrence operation.',
        );
        single.mockResolvedValueOnce({
            data: { title: 'Edited title', description: null },
            error: null,
        });
        await store.updateContent(linkedTask, { title: 'Edited title', description: null });
        expect(store.tasks()[0].title).toBe('Edited title');
        expect(update).toHaveBeenCalledWith({ title: 'Edited title', description: null });
        expect(rpc).not.toHaveBeenCalled();
    });

    it('publishes a validated coherent server snapshot while keeping production task-only reads disabled by default', async () => {
        TestBed.inject(TASK_SYNC_CONFIG).mode = 'api-only';
        await authenticateForCreation();
        expect(TestBed.inject(TASK_SYNC_CONFIG).recurrenceReadEnabled).toBe(false);
        expect(store.fixedOccurrenceProjections()).toBeNull();
        expect(rpc).not.toHaveBeenCalled();
        const fromCallsBeforeRpc = from.mock.calls.length;

        const syncConfig = TestBed.inject(TASK_SYNC_CONFIG);
        syncConfig.recurrenceReadEnabled = true;
        const row = createTask({ id: 'server-task' });
        rpc.mockReturnValueOnce({
            abortSignal: vi.fn().mockReturnThis(),
            then: (resolve: (result: unknown) => void) => Promise.resolve({ data: coherentResponse([row]), error: null }).then(resolve),
        });
        await store.refreshTasks();

        expect(rpc).toHaveBeenCalledExactlyOnceWith('read_recurring_task_working_set', expect.objectContaining({
            p_management_after: null,
            p_management_limit: 50,
            p_projection_through: expect.any(String),
            p_projection_from: expect.any(String),
        }));
        expect(from).toHaveBeenCalledTimes(fromCallsBeforeRpc);
        expect(store.tasks().map(({ id }) => id)).toEqual([row.id]);
        expect(store.recurrenceServerSnapshot()?.tasks).toHaveLength(1);
        expect(store.recurrenceServerSnapshot()?.contractVersion).toBe(1);
        expect(store.fixedOccurrenceProjections()).toMatchObject({ status: 'complete', projections: [] });
    });

    it('derives only visible fixed projections from each accepted rule snapshot without adding them to Tasks', async () => {
        await authenticateApiOnly();
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-12-08T09:00:00Z'));
        try {
            const config = TestBed.inject(TASK_SYNC_CONFIG);
            config.recurrenceReadEnabled = true;
            const firstFrom = getLocalDateString(new Date());
            const initialRule = {
                ...recurringRule,
                version_no: 2,
                anchor_date: firstFrom,
                generation_from: `${firstFrom}T00:00:00Z`,
            };
            const initialSeries = { ...recurringSeries };
            mockCoherentReadOnce([], 'user-1', {
                series: [initialSeries],
                rules: [initialRule],
            });
            await store.refreshTasks();

            const first = store.fixedOccurrenceProjections();
            expect(first?.status).toBe('complete');
            if (first?.status !== 'complete') return;
            expect(first.projections.slice(0, 3).map(({ originalScheduledDate }) => originalScheduledDate)).toEqual([
                firstFrom,
                addLocalDays(firstFrom, 1),
                addLocalDays(firstFrom, 2),
            ]);

            const failedRead = pendingRpc();
            const failedRefresh = store.refreshTasks();
            await failedRead.started;
            expect(store.fixedOccurrenceProjections()).toBeNull();
            failedRead.request.resolve({ data: null, error: new Error('Temporary read failure') });
            await expect(failedRefresh).rejects.toThrow('Temporary read failure');
            expect(store.fixedOccurrenceProjections()).toBeNull();
            expect(store.recurrenceServerSnapshot()?.rules).toEqual([initialRule]);

            vi.setSystemTime(new Date('2026-12-08T12:00:00Z'));
            const revisedRuleId = '44444444-4444-4444-8444-444444444444';
            const revisedSeries = { ...initialSeries, current_rule_id: revisedRuleId };
            const cutover = new Date().toISOString();
            const revisedRules = [
                { ...initialRule, generation_until: cutover },
                {
                    ...initialRule,
                    id: revisedRuleId,
                    version_no: 3,
                    frequency: 'week',
                    weekdays: [3],
                    generation_from: cutover,
                },
            ];
            mockCoherentReadOnce([], 'user-1', {
                series: [revisedSeries],
                rules: revisedRules,
            });
            await store.refreshTasks();

            const revised = store.fixedOccurrenceProjections();
            expect(revised?.status).toBe('complete');
            if (revised?.status !== 'complete') return;
            expect(revised.projections.map(({ originalScheduledDate }) => originalScheduledDate)).toEqual([
                '2026-12-09',
            ]);
            expect(store.tasks()).toEqual([]);
            expect(revised.projections.every((projection) => !('id' in projection))).toBe(true);
        } finally {
            vi.useRealTimers();
        }
    });

    it('suppresses a newly materialized slot only after its coherent snapshot is accepted', async () => {
        await authenticateApiOnly();
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-12-08T12:00:00Z'));
        try {
            const config = TestBed.inject(TASK_SYNC_CONFIG);
            config.recurrenceReadEnabled = true;
            const date = getLocalDateString(new Date());
            const rule = {
                ...recurringRule,
                version_no: 2,
                anchor_date: date,
                generation_from: `${date}T00:00:00Z`,
            };
            mockCoherentReadOnce([], 'user-1', { series: [recurringSeries], rules: [rule] });
            await store.refreshTasks();
            const before = store.fixedOccurrenceProjections();
            expect(before?.status).toBe('complete');
            if (before?.status !== 'complete') return;
            expect(before.projections[0]).toMatchObject({ slotIndex: 0, originalScheduledDate: date });

            const persisted = recurringTask('pending');
            const slot = {
                task_id: recurringTaskId,
                series_id: recurringSeriesId,
                rule_id: recurringRuleId,
                recurrence_index: 0,
                outcome: 'pending',
                recurrence_advanced_at: null,
                original_scheduled_date: date,
            };
            mockCoherentReadOnce([persisted], 'user-1', {
                series: [recurringSeries],
                rules: [rule],
                slots: [slot],
            });
            await store.refreshTasks();

            const after = store.fixedOccurrenceProjections();
            expect(after?.status).toBe('complete');
            if (after?.status !== 'complete') return;
            expect(after.projections.some(({ slotIndex }) => slotIndex === 0)).toBe(false);
            expect(store.tasks().map(({ id }) => id)).toEqual([recurringTaskId]);
            expect(after.projections.every((projection) => !('id' in projection))).toBe(true);
        } finally {
            vi.useRealTimers();
        }
    });

    it('keeps a genuinely over-budget visible recurrence evaluation unavailable instead of truncating it', async () => {
        await authenticateApiOnly();
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-12-08T12:00:00Z'));
        try {
            const config = TestBed.inject(TASK_SYNC_CONFIG);
            config.recurrenceReadEnabled = true;
            const date = getLocalDateString(new Date());
            const series = Array.from({ length: 167 }, (_, index) => {
                const suffix = String(index + 10).padStart(12, '0');
                const seriesId = `22222222-2222-4222-8222-${suffix}`;
                const ruleId = `33333333-3333-4333-8333-${suffix}`;
                return {
                    series: {
                        ...recurringSeries,
                        id: seriesId,
                        current_rule_id: ruleId,
                    },
                    rule: {
                        ...recurringRule,
                        id: ruleId,
                        series_id: seriesId,
                        version_no: 2,
                        anchor_date: date,
                        generation_from: `${date}T00:00:00Z`,
                    },
                };
            });
            mockCoherentReadOnce([], 'user-1', {
                series: series.map(({ series: row }) => row),
                rules: series.map(({ rule }) => rule),
            });
            await store.refreshTasks();

            expect(store.fixedOccurrenceProjections()).toMatchObject({
                status: 'unavailable',
                reason: 'projection-limit-exceeded',
                projections: [],
            });
        } finally {
            vi.useRealTimers();
        }
    });

    it('updates the projection horizon after an accepted read on the next local date', async () => {
        await authenticateApiOnly();
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-12-08T18:00:00Z'));
        try {
            const config = TestBed.inject(TASK_SYNC_CONFIG);
            config.recurrenceReadEnabled = true;
            const initialDate = getLocalDateString(new Date());
            const rule = {
                ...recurringRule,
                version_no: 2,
                anchor_date: initialDate,
                generation_from: `${initialDate}T00:00:00Z`,
            };
            mockCoherentReadOnce([], 'user-1', { series: [recurringSeries], rules: [rule] });
            await store.refreshTasks();
            const firstFrom = (rpc.mock.calls.at(-1)?.[1] as { p_projection_from: string })
                .p_projection_from;
            expect(store.fixedOccurrenceProjections()).toMatchObject({ status: 'complete' });

            vi.setSystemTime(new Date('2026-12-09T18:00:00Z'));
            mockCoherentReadOnce([], 'user-1', { series: [recurringSeries], rules: [rule] });
            await store.refreshTasks();
            const secondArguments = rpc.mock.calls.at(-1)?.[1] as {
                p_projection_from: string;
                p_projection_through: string;
            };

            expect(secondArguments.p_projection_from).toBe(addLocalDays(firstFrom, 1));
            expect(secondArguments.p_projection_through).toBe(addLocalDays(firstFrom, 90));
            const result = store.fixedOccurrenceProjections();
            expect(result?.status).toBe('complete');
            if (result?.status !== 'complete') return;
            expect(result.projections[0].originalScheduledDate).toBe(secondArguments.p_projection_from);
        } finally {
            vi.useRealTimers();
        }
    });

    it('does not fall back or replace the last valid snapshot after an RPC error', async () => {
        await authenticateApiOnly();
        const syncConfig = TestBed.inject(TASK_SYNC_CONFIG);
        const fromCallsBeforeRpc = from.mock.calls.length;
        const previous = createTask({ id: 'last-valid' });
        rpc.mockReturnValueOnce({
            abortSignal: vi.fn().mockReturnThis(),
            then: (resolve: (result: unknown) => void) => Promise.resolve({ data: coherentResponse([previous]), error: null }).then(resolve),
        });
        await store.refreshTasks();
        const accepted = store.recurrenceServerSnapshot();
        expect(store.fixedOccurrenceProjections()).toMatchObject({ status: 'complete' });

        const beforeFailure = pendingRpc();
        const failingRefresh = store.refreshTasks();
        await beforeFailure.started;
        expect(store.fixedOccurrenceProjections()).toBeNull();
        beforeFailure.request.resolve({ data: null, error: new Error('Response exceeds 32 MiB') });
        await expect(failingRefresh).rejects.toThrow('Response exceeds 32 MiB');
        expect(store.fixedOccurrenceProjections()).toBeNull();

        rpc.mockReturnValueOnce({
            abortSignal: vi.fn().mockReturnThis(),
            then: (resolve: (result: unknown) => void) => Promise.resolve({
                data: null,
                error: new Error('Response exceeds 32 MiB'),
            }).then(resolve),
        });
        await expect(store.refreshTasks()).rejects.toThrow('Response exceeds 32 MiB');
        expect(store.tasks().map(({ id }) => id)).toEqual([previous.id]);
        expect(store.recurrenceServerSnapshot()).toBe(accepted);
        expect(from).toHaveBeenCalledTimes(fromCallsBeforeRpc);
        expect(store.error()).toBe('Unable to read recurring working set: Response exceeds 32 MiB');
    });

    it('lets only the latest overlapping recurrence refresh publish its response', async () => {
        await authenticateApiOnly();
        const older = pendingRpc();
        const olderRefresh = store.refreshTasks();
        await older.started;
        expect(store.fixedOccurrenceProjections()).toBeNull();
        const newer = pendingRpc();
        const newerRefresh = store.refreshTasks();
        await newer.started;

        older.request.resolve({ data: coherentResponse([createTask({ id: 'older' })]), error: null });
        await olderRefresh;
        expect(store.recurrenceServerSnapshot()).toBeNull();
        expect(store.fixedOccurrenceProjections()).toBeNull();

        newer.request.resolve({ data: coherentResponse([createTask({ id: 'newer' })]), error: null });
        await newerRefresh;
        expect(store.recurrenceServerSnapshot()?.tasks.map(({ id }) => id)).toEqual(['newer']);
        expect(store.fixedOccurrenceProjections()).toMatchObject({ status: 'complete', projections: [] });
    });

    it('preserves a local edit overlay while retaining the unchanged coherent server response', async () => {
        await authenticateApiOnly();
        const original = createTask({ id: 'edited-during-read', title: 'Server title' });
        store.tasks.set([original]);
        const read = pendingRpc();
        const refreshing = store.refreshTasks();
        await read.started;

        single.mockResolvedValueOnce({ data: { title: 'Local title', description: null }, error: null });
        const saving = store.updateContent(original, { title: 'Local title', description: null });
        await saving;
        read.request.resolve({ data: coherentResponse([original]), error: null });
        await refreshing;

        expect(store.tasks()[0].title).toBe('Local title');
        expect(store.recurrenceServerSnapshot()?.tasks[0].title).toBe('Server title');
    });

    it('protects a pending local creation from a coherent refresh and keeps it out of the server snapshot', async () => {
        await authenticateApiOnly();
        const read = pendingRpc();
        const refreshing = store.refreshTasks();
        await read.started;
        const inserted = deferred<{ data: Task; error: null }>();
        const insert = vi.fn(() => ({ select: () => ({ single: () => inserted.promise }) }));
        from.mockReturnValueOnce({ insert });
        const creating = store.addTask({ title: 'Local creation', description: null, projectId: null });
        const optimistic = store.tasks()[0];

        read.request.resolve({ data: coherentResponse([]), error: null });
        await refreshing;
        expect(store.tasks()).toEqual([optimistic]);
        expect(store.recurrenceServerSnapshot()?.tasks).toEqual([]);

        inserted.resolve({ data: createTask({ ...optimistic }), error: null });
        await creating;
        expect(store.tasks()[0].id).toBe(optimistic.id);
    });

    it('preserves a local deletion tombstone when a coherent refresh returns the deleted task', async () => {
        await authenticateApiOnly();
        const deletedTask = createTask({ id: 'deleted-during-read' });
        store.tasks.set([deletedTask]);
        const read = pendingRpc();
        const refreshing = store.refreshTasks();
        await read.started;

        from.mockReturnValueOnce({
            delete: vi.fn().mockReturnValue({
                eq: vi.fn().mockReturnThis(),
                then: (resolve: (result: unknown) => void) => Promise.resolve({ error: null }).then(resolve),
            }),
        });
        const deleting = store.remove(deletedTask.id);
        await vi.waitFor(() => expect(store.tasks()).toEqual([]));

        read.request.resolve({ data: coherentResponse([deletedTask]), error: null });
        await refreshing;
        await deleting;
        expect(store.tasks()).toEqual([]);
        expect(store.recurrenceServerSnapshot()?.tasks.map(({ id }) => id)).toEqual([deletedTask.id]);
    });

    it('clears recurrence snapshot state on account switch and logout, ignoring an older account response', async () => {
        const syncConfig = TestBed.inject(TASK_SYNC_CONFIG);
        syncConfig.mode = 'api-only';
        syncConfig.recurrenceReadEnabled = true;
        const first = pendingRpc();
        userId.set('A');
        TestBed.tick();
        await first.started;
        first.request.resolve({ data: coherentResponse([createTask({ user_id: 'A' })], 'A'), error: null });
        await vi.waitFor(() => expect(store.recurrenceServerSnapshot()?.ownerId).toBe('A'));

        const oldAccount = pendingRpc();
        const oldRefresh = store.refreshTasks();
        await oldAccount.started;
        const current = pendingRpc();
        userId.set('B');
        TestBed.tick();
        expect(store.tasks()).toEqual([]);
        expect(store.recurrenceServerSnapshot()).toBeNull();
        expect(store.fixedOccurrenceProjections()).toBeNull();
        oldAccount.request.resolve({ data: coherentResponse([createTask({ user_id: 'A' })], 'A'), error: null });
        await oldRefresh;
        expect(store.recurrenceServerSnapshot()).toBeNull();

        await current.started;
        current.request.resolve({ data: coherentResponse([createTask({ user_id: 'B' })], 'B'), error: null });
        await vi.waitFor(() => expect(store.recurrenceServerSnapshot()?.ownerId).toBe('B'));
        userId.set(null);
        TestBed.tick();
        expect(store.tasks()).toEqual([]);
        expect(store.recurrenceServerSnapshot()).toBeNull();
        expect(store.fixedOccurrenceProjections()).toBeNull();

        const reauthenticated = pendingRpc();
        userId.set('B');
        TestBed.tick();
        expect(store.recurrenceServerSnapshot()).toBeNull();
        expect(store.fixedOccurrenceProjections()).toBeNull();
        await reauthenticated.started;
        reauthenticated.request.resolve({
            data: coherentResponse([], 'B'),
            error: null,
        });
        await vi.waitFor(() =>
            expect(store.recurrenceServerSnapshot()?.ownerId).toBe('B'),
        );
    });

    it('aborts the recurrence RPC at the existing 30-second whole-snapshot deadline', async () => {
        await authenticateApiOnly();
        const fromCallsBeforeRpc = from.mock.calls.length;
        vi.useFakeTimers();
        try {
            const read = pendingRpc();
            const refresh = store.refreshTasks();
            await read.started;
            const rejected = expect(refresh).rejects.toThrow('Task refresh timed out. Check your connection and try again.');
            await vi.advanceTimersByTimeAsync(30_000);
            await rejected;
            expect(read.signal()?.aborted).toBe(true);
            expect(store.tasks()).toEqual([]);
            expect(store.recurrenceServerSnapshot()).toBeNull();
            expect(from).toHaveBeenCalledTimes(fromCallsBeforeRpc);
        } finally {
            vi.useRealTimers();
        }
    });

    it('keeps one task identity when Realtime INSERT arrives before the HTTP creation response', async () => {
        await authenticateForCreation();
        const response = deferred<{ data: Task; error: null }>();
        let persisted!: Task;
        const insert = vi.fn().mockImplementation(payload => {
            // Model the database UUID default when the client omits an id.
            persisted = createTask({ ...payload, id: payload.id ?? 'server-generated-id', created_at: '2026-11-08T12:00:00Z' });
            return { select: vi.fn().mockReturnValue({ single: vi.fn().mockReturnValue(response.promise) }) };
        });
        from.mockReturnValueOnce({ insert });
        const creation = store.addTask({ title: 'Created', description: '**Markdown**', projectId: null });
        const optimistic = store.tasks()[0];
        realtimeEvent({ eventType: 'INSERT', new: persisted });
        const duringCreation = store.tasks();
        response.resolve({ data: persisted, error: null }); await creation;
        expect(new Set(store.tasks().map(task => task.id)).size).toBe(store.tasks().length);
        expect(duringCreation).toEqual([optimistic]);
        expect(store.tasks()).toEqual([persisted]);
        expect(single).not.toHaveBeenCalled();
    });

    function startCreation() {
        const response = deferred<{ data: Task | null; error: Error | null }>();
        let saved!: Task;
        const insert = vi.fn().mockImplementation(payload => {
            saved = createTask({ ...payload, created_at: '2026-11-08T14:00:00Z', updated_at: '2026-11-08T14:00:00Z' });
            return { select: vi.fn().mockReturnValue({ single: vi.fn().mockReturnValue(response.promise) }) };
        });
        from.mockReturnValueOnce({ insert });
        const creation = store.addTask({ title: 'Created', description: '**Markdown**', projectId: null });
        return { response, saved, insert, creation, optimistic: store.tasks()[0] };
    }

    it('keeps one identity with HTTP-first and repeated Realtime events, accepting server defaults and later updates', async () => {
        await authenticateForCreation();
        const { response, saved, creation, optimistic, insert } = startCreation();
        expect(insert).toHaveBeenCalledWith(expect.objectContaining({ id: optimistic.id }));
        expect(saved.id).toBe(optimistic.id);
        response.resolve({ data: saved, error: null }); await creation;
        expect(store.tasks()).toEqual([saved]);
        realtimeEvent({ eventType: 'INSERT', new: saved });
        realtimeEvent({ eventType: 'INSERT', new: saved });
        const updated = { ...saved, title: 'Remote update' };
        realtimeEvent({ eventType: 'UPDATE', new: updated });
        expect(store.tasks()).toEqual([updated]);
        expect(store.creating()).toBe(false); expect(single).not.toHaveBeenCalled();
    });

    it('reconciles deferred Realtime changes after creation without leaving pending or reconciliation state', async () => {
        await authenticateForCreation();
        const { response, saved, creation, optimistic } = startCreation();
        const latest = { ...saved, title: 'Changed remotely after INSERT' };
        realtimeEvent({ eventType: 'INSERT', new: saved });
        realtimeEvent({ eventType: 'UPDATE', new: latest });
        expect(store.tasks()).toEqual([optimistic]);
        single.mockResolvedValueOnce({ data: latest, error: null });
        response.resolve({ data: saved, error: null }); await creation;
        expect(store.tasks()).toEqual([latest]);
        expect(single).toHaveBeenCalledTimes(1);
        single.mockResolvedValueOnce({ data: { title: 'Edited', description: null }, error: null });
        await store.updateContent(latest, { title: 'Edited', description: null });
        // One reconciliation plus one UPDATE; no obsolete reconciliation after editing.
        expect(single).toHaveBeenCalledTimes(2);
        const event = { ...store.tasks()[0], description: 'Later event' };
        realtimeEvent({ eventType: 'UPDATE', new: event });
        expect(store.tasks()).toEqual([event]);
    });

    it('rolls back only failed creation and clears deferred Realtime bookkeeping', async () => {
        await authenticateForCreation();
        const unrelated = createTask({ id: 'unrelated' }); store.tasks.set([unrelated]);
        const { response, saved, creation } = startCreation();
        const rejected = expect(creation).rejects.toThrow('Insert denied');
        realtimeEvent({ eventType: 'INSERT', new: saved });
        realtimeEvent({ eventType: 'UPDATE', new: saved });
        response.resolve({ data: null, error: new Error('Insert denied') }); await rejected;
        expect(store.tasks()).toEqual([unrelated]); expect(store.error()).toBe('Insert denied');
        expect(store.creating()).toBe(false); expect(single).not.toHaveBeenCalled();
        const retry = startCreation();
        retry.response.resolve({ data: retry.saved, error: null }); await retry.creation;
        expect(store.tasks().map(task => task.id)).toEqual([retry.saved.id, unrelated.id]);
        expect(store.error()).toBeNull();
    });

    for (const fails of [false, true]) {
        it(`ignores old-account creation ${fails ? 'failure' : 'success'} and Realtime while a new account creates a task`, async () => {
            await authenticateForCreation('A');
            const oldEvent = realtimeEvent;
            const old = startCreation();
            const settled = fails ? expect(old.creation).rejects.toThrow('Old insert failure') : old.creation;
            await authenticateForCreation('B');
            const current = startCreation();
            oldEvent({ eventType: 'INSERT', new: old.saved });
            if (fails) old.response.reject(new Error('Old insert failure'));
            else old.response.resolve({ data: old.saved, error: null });
            await settled;
            expect(store.tasks()).toEqual([current.optimistic]);
            expect(store.creating()).toBe(true); expect(store.error()).toBeNull();
            current.response.resolve({ data: current.saved, error: null }); await current.creation;
            expect(store.tasks()).toEqual([current.saved]); expect(store.creating()).toBe(false);
        });
    }

    it('discards creation reconciliation completing after an account switch', async () => {
        await authenticateForCreation('A');
        const old = startCreation();
        realtimeEvent({ eventType: 'INSERT', new: old.saved });
        realtimeEvent({ eventType: 'UPDATE', new: old.saved });
        const reconciled = deferred<{ data: Task; error: null }>(); const started = deferred<void>();
        single.mockImplementationOnce(() => { started.resolve(); return reconciled.promise; });
        old.response.resolve({ data: old.saved, error: null }); await started.promise;
        await authenticateForCreation('B');
        const current = createTask({ id: old.saved.id, user_id: 'B', title: 'B task' });
        store.tasks.set([current]);
        reconciled.resolve({ data: old.saved, error: null }); await old.creation;
        expect(store.tasks()).toEqual([current]); expect(store.error()).toBeNull();
    });

    for (const fails of [false, true]) {
        it(`preserves creation ${fails ? 'rollback' : 'confirmation'} against a refresh started during INSERT`, async () => {
            await authenticateForCreation();
            const created = startCreation();
            const settled = fails ? expect(created.creation).rejects.toThrow('Insert failed') : created.creation;
            const snapshot = pendingRefresh(); const refreshing = store.refreshTasks();
            if (fails) created.response.resolve({ data: null, error: new Error('Insert failed') });
            else created.response.resolve({ data: created.saved, error: null });
            await settled;
            snapshot.resolve({ data: fails ? [created.optimistic] : [], error: null }); await refreshing;
            expect(store.tasks()).toEqual(fails ? [] : [created.saved]);
        });
    }

    it('queues edits behind creation and uses the stable identity for subsequent updates and deletion', async () => {
        await authenticateForCreation();
        const created = startCreation();
        realtimeEvent({ eventType: 'INSERT', new: created.saved });
        const response = deferred<{ data: { title: string; description: null }; error: null }>();
        const started = deferred<void>();
        single.mockImplementationOnce(() => { started.resolve(); return response.promise; });
        const editing = store.updateContent(created.optimistic, { title: 'Edited', description: null });
        const snapshot = pendingRefresh(); const refreshing = store.refreshTasks();
        snapshot.resolve({ data: [], error: null }); await refreshing;
        expect(update).not.toHaveBeenCalled();
        created.response.resolve({ data: created.saved, error: null }); await started.promise;
        expect(eq).toHaveBeenCalledWith('id', created.saved.id);
        // INSERT and a stale refresh arriving during the queued edit must stay protected.
        realtimeEvent({ eventType: 'INSERT', new: created.saved });
        const finalTask = { ...created.saved, title: 'Edited', description: null };
        single.mockResolvedValueOnce({ data: finalTask, error: null });
        response.resolve({ data: { title: 'Edited', description: null }, error: null });
        await editing; await created.creation;
        expect(store.tasks()).toEqual([finalTask]);
        expect(single).toHaveBeenCalledTimes(2);
        const deleted = deferred<{ error: null }>();
        const query = { eq: vi.fn(), then: deleted.promise.then.bind(deleted.promise) };
        query.eq.mockReturnValue(query);
        from.mockReturnValueOnce({ delete: vi.fn().mockReturnValue(query) });
        const deleting = store.remove(finalTask.id);
        deleted.resolve({ error: null }); await deleting;
        expect(query.eq).toHaveBeenCalledWith('id', created.saved.id);
        expect(store.tasks()).toEqual([]); expect(store.mutating()).toBe(false);
    });

    it('keeps creation loading true until all concurrent inserts settle and preserves the successful task', async () => {
        await authenticateForCreation();
        const first = startCreation(); const second = startCreation();
        const rejected = expect(first.creation).rejects.toThrow('First failed');
        first.response.reject(new Error('First failed')); await rejected;
        expect(store.creating()).toBe(true); expect(store.tasks()).toEqual([second.optimistic]);
        second.response.resolve({ data: second.saved, error: null }); await second.creation;
        expect(store.creating()).toBe(false); expect(store.tasks()).toEqual([second.saved]);
    });

    it('rejects an unexpected server identity without retaining or replacing unrelated tasks', async () => {
        await authenticateForCreation();
        const unrelated = createTask({ id: 'unrelated' }); store.tasks.set([unrelated]);
        const created = startCreation();
        const rejected = expect(created.creation).rejects.toThrow('identity does not match');
        created.response.resolve({ data: { ...created.saved, id: unrelated.id }, error: null }); await rejected;
        expect(store.tasks()).toEqual([unrelated]); expect(store.creating()).toBe(false);
    });

    function pendingRefresh() {
        const response = deferred<{ data: Task[] | null; error: Error | null }>();
        const started = deferred<void>();
        from.mockImplementationOnce(() => {
            started.resolve();
            return { select: vi.fn().mockReturnValue(snapshotQuery(response.promise, true)) };
        });
        return { ...response, started: started.promise };
    }

    it('retrieves a complete account snapshot beyond the API cap without dropping legitimate local tasks', async () => {
        const rows = Array.from({ length: 1005 }, (_, index) => createTask({
            id: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
        }));
        store.tasks.set(rows);
        // Model actual PostgREST behavior: the server caps every response, even
        // when the client does not ask for a range. Each query sees the full DB.
        const requested: string[][] = [];
        from.mockImplementation(() => {
            let cursor = ''; let limit = 1000;
            const query = {
                select: vi.fn().mockReturnThis(), order: vi.fn().mockReturnThis(),
                gt: vi.fn((_field, value) => { cursor = value; return query; }),
                abortSignal: vi.fn().mockReturnThis(),
                limit: vi.fn(value => { limit = value; return query; }),
                then: (resolve: (result: { data: Task[]; error: null }) => unknown) => {
                    const data = rows.filter(row => row.id > cursor).slice(0, Math.min(limit, 1000));
                    requested.push(data.map(row => row.id));
                    return Promise.resolve({ data, error: null }).then(resolve);
                },
            };
            return query;
        });
        await store.refreshTasks();
        expect(store.tasks()).toEqual(rows);
        expect(requested.flat()).toEqual(rows.map(row => row.id));
        expect(requested.length).toBeGreaterThan(1);
    });

    function snapshotRows(count: number) {
        return Array.from({ length: count }, (_, index) => createTask({
            id: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
        }));
    }

    function serveSnapshot(read: () => Task[], cap = 1000, afterPage?: (page: number) => void) {
        const requests: { cursor: string; limit: number }[] = [];
        from.mockImplementation(() => {
            let cursor = ''; let limit = 1000;
            const query = {
                select: vi.fn().mockReturnThis(),
                order: vi.fn((field, options) => {
                    expect(field).toBe('id'); expect(options).toEqual({ ascending: true }); return query;
                }),
                gt: vi.fn((field, value) => { expect(field).toBe('id'); cursor = value; return query; }),
                abortSignal: vi.fn().mockReturnThis(),
                limit: vi.fn(value => { limit = value; return query; }),
                then: (resolve: (result: { data: Task[]; error: null }) => unknown) => {
                    requests.push({ cursor, limit });
                    const data = read().filter(row => row.id > cursor).slice(0, Math.min(cap, limit));
                    afterPage?.(requests.length);
                    return Promise.resolve({ data, error: null }).then(resolve);
                },
            };
            return query;
        });
        return requests;
    }

    it.each([0, 1, 500, 501, 1000])('collects %i tasks, including exact pages, before replacing visible state', async count => {
        const rows = snapshotRows(count);
        const calls = serveSnapshot(() => rows);
        store.tasks.set([createTask({ id: 'old' })]);
        await store.refreshTasks();
        expect(store.tasks()).toEqual(rows);
        expect(calls).toHaveLength(Math.ceil(count / 500) + 1);
        expect(calls.every(call => call.limit === 500)).toBe(true);
        expect(store.loading()).toBe(false);
    });

    it('continues after server-capped short pages and retains presentation ordering independently of the cursor', async () => {
        const rows = snapshotRows(1201).map((row, index) => ({
            ...row, created_at: index % 2 ? '2026-11-01T00:00:00Z' : row.created_at,
            planned_position: 1201 - index,
        }));
        const calls = serveSnapshot(() => rows, 125);
        await store.refreshTasks();
        expect(store.tasks()).toEqual([...rows].sort((a, b) => b.created_at.localeCompare(a.created_at) || a.id.localeCompare(b.id)));
        expect(calls).toHaveLength(11);
    });

    it.each(['duplicate', 'changed duplicate', 'out of order', 'missing page'])('rejects %s page data without applying a partial snapshot', async kind => {
        const original = createTask(); store.tasks.set([original]);
        const rows = snapshotRows(3);
        const first = pendingRefresh(); const refresh = store.refreshTasks();
        const second = pendingRefresh();
        first.resolve({ data: [rows[1]], error: null }); await second.started;
        expect(store.tasks()).toEqual([original]);
        const rejected = expect(refresh).rejects.toThrow('Incomplete task snapshot');
        second.resolve({ data: kind === 'missing page' ? null : [kind === 'out of order' ? rows[0] : {
            ...rows[1], title: kind === 'changed duplicate' ? 'Changed across boundary' : rows[1].title,
        }], error: null });
        await rejected;
        expect(store.tasks()).toEqual([original]); expect(store.loading()).toBe(false);
        expect(store.error()).toContain('Incomplete task snapshot');
    });

    it('keeps the visible collection on a later-page network failure and permits a complete retry', async () => {
        const original = createTask(); store.tasks.set([original]);
        const first = pendingRefresh(); const refresh = store.refreshTasks();
        const second = pendingRefresh();
        first.resolve({ data: snapshotRows(500), error: null }); await second.started;
        expect(store.tasks()).toEqual([original]);
        const rejected = expect(refresh).rejects.toThrow('Page two unavailable');
        second.reject(new Error('Page two unavailable')); await rejected;
        expect(store.tasks()).toEqual([original]); expect(store.error()).toBe('Page two unavailable');
        const rows = snapshotRows(1001); serveSnapshot(() => rows);
        await store.refreshTasks();
        expect(store.tasks()).toEqual(rows); expect(store.error()).toBeNull();
    });

    it('does not reconcile either earlier page when page three returns an API error', async () => {
        const original = createTask(); store.tasks.set([original]);
        const rows = snapshotRows(1000);
        const first = pendingRefresh(); const refresh = store.refreshTasks();
        const second = pendingRefresh();
        first.resolve({ data: rows.slice(0, 500), error: null }); await second.started;
        const third = pendingRefresh();
        second.resolve({ data: rows.slice(500), error: null }); await third.started;
        expect(store.tasks()).toEqual([original]);
        const rejected = expect(refresh).rejects.toThrow('Page three rejected');
        third.resolve({ data: null, error: new Error('Page three rejected') }); await rejected;
        expect(store.tasks()).toEqual([original]); expect(store.error()).toBe('Page three rejected');
        expect(store.loading()).toBe(false);
    });

    it('rejects a foreign-owner page without displaying it or losing the current account collection', async () => {
        await authenticateForCreation('user-1');
        const original = createTask(); store.tasks.set([original]);
        const page = pendingRefresh(); const refresh = store.refreshTasks();
        const rejected = expect(refresh).rejects.toThrow('invalid ownership');
        page.resolve({ data: [createTask({ user_id: 'foreign' })], error: null }); await rejected;
        expect(store.tasks()).toEqual([original]); expect(store.loading()).toBe(false);
    });

    it.each([false, true])('abandons later-page work after an account switch (failure: %s) without changing current feedback', async fails => {
        await authenticateForCreation('user-1');
        const first = pendingRefresh(); const refresh = store.refreshTasks();
        const second = pendingRefresh();
        first.resolve({ data: snapshotRows(1), error: null }); await second.started;
        const b = pendingRefresh(); userId.set('B'); TestBed.tick();
        const obsolete = fails ? expect(refresh).rejects.toThrow('Old page failed') : refresh;
        if (fails) second.reject(new Error('Old page failed'));
        else second.resolve({ data: snapshotRows(2).slice(1), error: null });
        await obsolete;
        expect(store.tasks()).toEqual([]); expect(store.loading()).toBe(true); expect(store.error()).toBeNull();
        b.resolve({ data: [], error: null }); await b.promise;
        expect(store.loading()).toBe(false);
    });

    it('discards a superseded partial snapshot and stops requesting its remaining pages', async () => {
        const first = pendingRefresh(); const refresh = store.refreshTasks();
        const second = pendingRefresh();
        first.resolve({ data: snapshotRows(1), error: null }); await second.started;
        const newest = pendingRefresh(); const latest = store.refreshTasks();
        newest.resolve({ data: [], error: null }); await latest;
        const calls = from.mock.calls.length;
        second.resolve({ data: snapshotRows(2), error: null }); await refresh;
        expect(from.mock.calls).toHaveLength(calls);
        expect(store.tasks()).toEqual([]); expect(store.error()).toBeNull(); expect(store.loading()).toBe(false);
    });

    it('retains content saves and deletion tombstones made after an earlier page was collected', async () => {
        const rows = snapshotRows(2); store.tasks.set(rows);
        const first = pendingRefresh(); const refresh = store.refreshTasks();
        const second = pendingRefresh();
        first.resolve({ data: rows, error: null }); await second.started;
        single.mockResolvedValueOnce({ data: { title: 'Saved locally', description: '**Markdown**' }, error: null });
        await store.updateContent(rows[0], { title: 'Saved locally', description: '**Markdown**' });
        const deleted = deferred<{ error: null }>();
        const query = { eq: vi.fn(), then: deleted.promise.then.bind(deleted.promise) };
        query.eq.mockReturnValue(query); from.mockReturnValueOnce({ delete: vi.fn().mockReturnValue(query) });
        const deleting = store.remove(rows[1].id); deleted.resolve({ error: null }); await deleting;
        second.resolve({ data: [], error: null }); await refresh;
        expect(store.tasks()).toEqual([{ ...rows[0], title: 'Saved locally', description: '**Markdown**' }]);
    });

    it('avoids offset skips under remote deletion while documenting behind-cursor inserts and already-read deletions', async () => {
        const all = snapshotRows(10);
        let database = [all[0], all[2], all[4], all[6], all[8]];
        serveSnapshot(() => database, 2, page => {
            if (page === 1) database = [all[1], all[2], all[3], all[4], all[6], all[8]];
        });
        await store.refreshTasks();
        // Deleting row 0 does not shift offset and skip row 4. Insertion 3 is
        // ahead of cursor and included; insertion 1 and deletion 0 need catch-up.
        expect(store.tasks()).toEqual([all[0], all[2], all[3], all[4], all[6], all[8]]);
        serveSnapshot(() => database, 2); await store.refreshTasks();
        expect(store.tasks()).toEqual(database);
    });

    it('preserves a confirmed content save when a refresh started during the mutation returns stale data', async () => {
        const original = createTask({ description: 'Old description' });
        store.tasks.set([original]);
        const response = deferred<{ data: { title: string; description: string }; error: null }>();
        const started = deferred<void>();
        single.mockImplementationOnce(() => { started.resolve(); return response.promise; });
        const content = { title: 'Saved title', description: '**Saved Markdown**' };
        const saving = store.updateContent(original, content);
        await started.promise;
        const stale = pendingRefresh(); const refreshing = store.refreshTasks();
        response.resolve({ data: content, error: null }); await saving;
        expect(store.tasks()[0]).toEqual({ ...original, ...content });
        stale.resolve({ data: [original], error: null }); await refreshing;
        expect(store.tasks()[0]).toEqual({ ...original, ...content });
    });

    const mutationCases: { name: string; changes: Partial<Task>; mutate: (store: TasksStore, task: Task) => Promise<void> }[] = [
        { name: 'planned date', changes: { planned_date: '2026-11-09' }, mutate: (store, task) => store.updatePlannedDate(task, '2026-11-09') },
        { name: 'due date', changes: { due_date: '2026-11-10' }, mutate: (store, task) => store.updateDueDate(task, '2026-11-10') },
        { name: 'project assignment', changes: { project_id: 'new-project', project_position: 2000 }, mutate: (store, task) => store.updateProject(task, 'new-project') },
        { name: 'manual ordering', changes: { planned_position: 2500 }, mutate: (store, task) => store.updateTaskPosition(task, 'planned_position', 2500) },
        { name: 'completion', changes: { is_done: true, status: 'done', completed_at: '2026-11-05T12:00:00Z' }, mutate: (store, task) => store.toggleDone(task) },
    ];
    for (const { name, changes, mutate } of mutationCases) {
        it(`preserves confirmed ${name} against a refresh started during its save`, async () => {
            const original = createTask(); store.tasks.set([original]);
            const response = deferred<{ data: Task; error: null }>(); const started = deferred<void>();
            single.mockImplementationOnce(() => { started.resolve(); return response.promise; });
            const saving = mutate(store, original); await started.promise;
            const stale = pendingRefresh(); const refreshing = store.refreshTasks();
            const saved = { ...store.tasks()[0], ...changes };
            response.resolve({ data: saved, error: null }); await saving;
            stale.resolve({ data: [original], error: null }); await refreshing;
            expect(store.tasks()).toEqual([saved]);
        });
    }

    it('protects a mutation begun after refresh, but accepts server data from a refresh begun after settlement', async () => {
        const original = createTask(); store.tasks.set([original]);
        const stale = pendingRefresh(); const refreshing = store.refreshTasks();
        const saved = { ...original, title: 'Confirmed' };
        single.mockResolvedValueOnce({ data: saved, error: null });
        await store.updateTitle(original, saved.title);
        stale.resolve({ data: [original], error: null }); await refreshing;
        expect(store.tasks()).toEqual([saved]);
        const fresh = pendingRefresh(); const nextRefresh = store.refreshTasks();
        const remote = { ...saved, description: 'New remote description' };
        fresh.resolve({ data: [remote], error: null }); await nextRefresh;
        expect(store.tasks()).toEqual([remote]);
    });

    it('preserves content rollback when a refresh started during a failed mutation finishes afterward', async () => {
        const original = createTask({ description: 'Original' }); store.tasks.set([original]);
        const response = deferred<{ data: null; error: Error }>(); const started = deferred<void>();
        single.mockImplementationOnce(() => { started.resolve(); return response.promise; });
        const saving = store.updateContent(original, { title: 'Draft', description: 'Draft Markdown' });
        const rejected = expect(saving).rejects.toThrow('Save failed'); await started.promise;
        const stale = pendingRefresh(); const refreshing = store.refreshTasks();
        const optimistic = store.tasks()[0];
        response.resolve({ data: null, error: new Error('Save failed') }); await rejected;
        expect(store.tasks()).toEqual([original]);
        stale.resolve({ data: [optimistic], error: null }); await refreshing;
        expect(store.tasks()).toEqual([original]);
        expect(store.error()).toBe('Save failed');
    });

    for (const fails of [false, true]) {
        it(`preserves ${fails ? 'deletion rollback' : 'a completed deletion tombstone'} against an in-flight refresh`, async () => {
            const original = createTask(); store.tasks.set([original]);
            const response = deferred<{ error: Error | null }>(); const started = deferred<void>();
            const query = { eq: vi.fn(), then: response.promise.then.bind(response.promise) };
            query.eq.mockReturnValue(query);
            from.mockReturnValueOnce({ delete: vi.fn().mockImplementation(() => { started.resolve(); return query; }) });
            const deleting = store.remove(original.id);
            const settled = fails ? expect(deleting).rejects.toThrow('Delete failed') : deleting;
            await started.promise;
            const stale = pendingRefresh(); const refreshing = store.refreshTasks();
            response.resolve({ error: fails ? new Error('Delete failed') : null }); await settled;
            stale.resolve({ data: fails ? [] : [original], error: null }); await refreshing;
            expect(store.tasks()).toEqual(fails ? [original] : []);
        });
    }

    for (const fails of [false, true]) {
        it(`ignores an older refresh ${fails ? 'failure' : 'success'} after a newer refresh succeeds`, async () => {
            const older = pendingRefresh(); const first = store.refreshTasks();
            const firstSettled = fails ? expect(first).rejects.toThrow('Old failure') : first;
            const newer = pendingRefresh(); const second = store.refreshTasks();
            const latest = createTask({ title: 'Newest snapshot' });
            newer.resolve({ data: [latest], error: null }); await second;
            if (fails) older.reject(new Error('Old failure'));
            else older.resolve({ data: [createTask()], error: null });
            await firstSettled;
            expect(store.tasks()).toEqual([latest]); expect(store.error()).toBeNull(); expect(store.loading()).toBe(false);
        });

        it(`keeps newer refresh loading when the older refresh ${fails ? 'fails' : 'succeeds'} first`, async () => {
            const older = pendingRefresh(); const first = store.refreshTasks();
            const firstSettled = fails ? expect(first).rejects.toThrow('Old failure') : first;
            const newer = pendingRefresh(); const second = store.refreshTasks();
            const secondSettled = expect(second).rejects.toThrow('Current failure');
            if (fails) older.reject(new Error('Old failure'));
            else older.resolve({ data: [createTask()], error: null });
            await firstSettled;
            expect(store.loading()).toBe(true); expect(store.error()).toBeNull(); expect(store.tasks()).toEqual([]);
            newer.resolve({ data: null, error: new Error('Current failure') }); await secondSettled;
            expect(store.loading()).toBe(false); expect(store.error()).toBe('Current failure');
            const retry = pendingRefresh(); const retried = store.refreshTasks();
            expect(store.error()).toBeNull();
            retry.resolve({ data: [createTask()], error: null }); await retried;
            expect(store.tasks()).toEqual([createTask()]); expect(store.loading()).toBe(false);
        });
    }

    it('does not expose old-session refresh failures or clear new-session loading', async () => {
        const a = pendingRefresh(); userId.set('A'); TestBed.tick();
        const b = pendingRefresh(); userId.set('B'); TestBed.tick();
        a.reject(new Error('A failure')); await a.promise.catch(() => undefined);
        expect(store.error()).toBeNull(); expect(store.loading()).toBe(true);
        const taskB = createTask({ user_id: 'B' });
        b.resolve({ data: [taskB], error: null }); await b.promise;
        await vi.waitFor(() => expect(store.loading()).toBe(false));
        expect(store.tasks()).toEqual([taskB]); expect(store.loading()).toBe(false);
    });

    it('guards refresh errors immediately on an account change before the auth effect executes', async () => {
        const old = pendingRefresh(); const refreshing = store.refreshTasks();
        const rejected = expect(refreshing).rejects.toThrow('Old failure');
        userId.set('B');
        old.reject(new Error('Old failure')); await rejected;
        expect(store.error()).toBeNull();
        // Flush the new account effect and allow its refresh to finish normally.
        const current = pendingRefresh(); TestBed.tick();
        current.resolve({ data: [], error: null }); await current.promise;
        expect(store.loading()).toBe(false);
    });

    it('clears the previous account collection before the new account refresh completes', async () => {
        let resolve!: (value: { data: Task[]; error: null }) => void;
        const pending = new Promise<{ data: Task[]; error: null }>(done => { resolve = done; });
        const secondOrder = vi.fn().mockResolvedValue({ data: [createTask()], error: null });
        select.mockReturnValue({ order: vi.fn().mockImplementation(() => snapshotQuery(secondOrder())) });
        userId.set('user-1'); TestBed.tick();
        await vi.waitFor(() => expect(store.loading()).toBe(false));
        expect(store.tasks()).toEqual([createTask()]);
        secondOrder.mockReturnValueOnce(pending);
        userId.set('user-2'); TestBed.tick();
        expect(store.tasks()).toEqual([]);
        const next = createTask({ id: 'new', user_id: 'user-2' });
        resolve({ data: [next], error: null }); await pending;
        await vi.waitFor(() => expect(store.loading()).toBe(false));
        expect(store.tasks()).toEqual([next]);
    });

    it('atomically saves both content fields optimistically and rolls both back without losing unrelated changes', async () => {
        const original = createTask({ description: 'Original', due_date: '2026-11-06' });
        store.tasks.set([original]);
        let fail!: (error: Error) => void;
        single.mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }));
        const content = { title: 'New title', description: '    Markdown  \n' };
        const save = store.updateContent(original, content);
        const rejected = expect(save).rejects.toThrow('Offline');
        await vi.waitFor(() => expect(update).toHaveBeenCalledTimes(1));
        expect(update).toHaveBeenCalledExactlyOnceWith(content);
        expect(store.tasks()[0]).toMatchObject(content);
        store.tasks.update(items => items.map(task => ({ ...task, project_id: 'new-project', planned_position: 3000 })));
        fail(new Error('Offline'));
        await rejected;
        expect(store.tasks()[0]).toEqual({ ...original, project_id: 'new-project', planned_position: 3000 });
    });

    it('merges only returned content into latest state and preserves source and metadata from a stale snapshot', async () => {
        const stale = createTask();
        const latest = { ...stale, project_id: 'new-project', planned_date: '2026-11-06', due_date: '2026-11-07', is_done: true, planned_position: 5000 };
        store.tasks.set([latest]);
        const content = { title: 'New title', description: '    Markdown  \n' };
        single.mockResolvedValueOnce({ data: { ...stale, ...content }, error: null });
        await store.updateContent(stale, { ...content, title: ' New title ' });
        expect(update).toHaveBeenCalledExactlyOnceWith(content);
        expect(select).toHaveBeenCalledWith('title, description');
        expect(eq).toHaveBeenCalledWith('user_id', latest.user_id);
        expect(store.tasks()[0]).toEqual({ ...latest, ...content });
    });

    it('rejects invalid titles and stale ownership, skips unchanged content, and normalizes only empty descriptions', async () => {
        const task = createTask({ description: 'Old' });
        store.tasks.set([task]);
        await expect(store.updateContent(task, { title: '  ', description: 'Draft' })).rejects.toThrow('title is required');
        await expect(store.updateContent({ ...task, user_id: 'other-user' }, { title: 'Draft', description: null })).rejects.toThrow('ownership changed');
        await store.updateContent(task, { title: task.title, description: task.description });
        expect(update).not.toHaveBeenCalled();
        single.mockResolvedValueOnce({ data: { title: task.title, description: null }, error: null });
        await store.updateContent(task, { title: task.title, description: ' \n\t' });
        expect(update).toHaveBeenCalledExactlyOnceWith({ title: task.title, description: null });
        expect(store.tasks()[0]).toEqual({ ...task, description: null });
    });

    it('serializes duplicate content submissions and avoids a second database write', async () => {
        const task = createTask();
        store.tasks.set([task]);
        let resolve!: (value: unknown) => void;
        single.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
        const content = { title: 'New title', description: 'New description' };
        const first = store.updateContent(task, content);
        const duplicate = store.updateContent(task, content);
        await vi.waitFor(() => expect(update).toHaveBeenCalledTimes(1));
        expect(store.mutating()).toBe(true);
        resolve({ data: content, error: null });
        await Promise.all([first, duplicate]);
        expect(update).toHaveBeenCalledTimes(1);
        expect(store.mutating()).toBe(false);
    });

    it('rolls a failed queued content save back to the preceding successful content', async () => {
        const task = createTask();
        store.tasks.set([task]);
        const firstContent = { title: 'First', description: 'First description' };
        single.mockResolvedValueOnce({ data: firstContent, error: null });
        single.mockResolvedValueOnce({ data: null, error: new Error('Second failed') });
        const first = store.updateContent(task, firstContent);
        const second = store.updateContent(task, { title: 'Second', description: 'Second description' });
        const rejected = expect(second).rejects.toThrow('Second failed');
        await first;
        await rejected;
        expect(update).toHaveBeenCalledTimes(2);
        expect(store.tasks()[0]).toEqual({ ...task, ...firstContent });
    });

    it.each([false, true])('ignores old content responses after logout (failure: %s)', async failure => {
        const task = createTask();
        const order = vi.fn().mockReturnValue(snapshotQuery({ data: [task], error: null }));
        select.mockReturnValueOnce({ order });
        userId.set('user-1');
        TestBed.tick();
        await vi.waitFor(() => expect(store.loading()).toBe(false));
        let resolve!: (value: unknown) => void;
        single.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
        const content = { title: 'Old session draft', description: 'Old session description' };
        const save = store.updateContent(task, content);
        const settled = save.catch(error => error);
        await vi.waitFor(() => expect(update).toHaveBeenCalledTimes(1));
        userId.set(null);
        TestBed.tick();
        expect(store.tasks()).toEqual([]);
        resolve(failure ? { data: null, error: new Error('Old failure') } : { data: content, error: null });
        await settled;
        expect(store.tasks()).toEqual([]);
        expect(store.error()).toBeNull();
    });

    it('updates project_position without changing planned_position', async () => {
        const task = createTask({
            project_position: 1000,
            planned_position: 2500,
        });

        store.tasks.set([task]);

        single.mockResolvedValue({
            data: {
                ...task,
                project_position: 1500,
            },
            error: null,
        });

        await store.updateTaskPosition(task, 'project_position', 1500);

        expect(update).toHaveBeenCalledExactlyOnceWith({
            project_position: 1500,
        });

        expect(store.tasks()[0].project_position).toBe(1500);
        expect(store.tasks()[0].planned_position).toBe(2500);
    });

    it('persists a new planned position', async () => {
        const task = createTask();

        store.tasks.set([task]);

        const savedTask = {
            ...task,
            planned_position: 1500,
        };

        single.mockResolvedValue({
            data: savedTask,
            error: null,
        });

        await store.updateTaskPosition(task, 'planned_position', 1500);

        expect(update).toHaveBeenCalledExactlyOnceWith({
            planned_position: 1500,
        });

        expect(eq).toHaveBeenCalledWith('id', task.id);
        expect(eq).toHaveBeenCalledWith('user_id', task.user_id);
        expect(single).toHaveBeenCalledOnce();

        expect(store.tasks()[0].planned_position).toBe(1500);
        expect(from).toHaveBeenCalledWith('tasks');
    });

    it('does not persist when the position is unchanged', async () => {
        const task = createTask({
            planned_position: 1000,
        });

        store.tasks.set([task]);

        await store.updateTaskPosition(task, 'planned_position', 1000);

        expect(from).not.toHaveBeenCalled();
        expect(update).not.toHaveBeenCalled();
        expect(store.tasks()[0].planned_position).toBe(1000);
    });

    it('restores the previous position if Supabase fails', async () => {
        const task = createTask();

        store.tasks.set([task]);

        single.mockResolvedValue({
            data: null,
            error: new Error('Database update failed'),
        });

        await expect(store.updateTaskPosition(task, 'planned_position', 1500)).rejects.toThrow(
            'Database update failed',
        );

        expect(store.tasks()[0].planned_position).toBe(1000);
        expect(store.mutating()).toBe(false);
        expect(store.error()).toBe('Database update failed');
    });

    it('appends a transferred task to the destination project', async () => {
        const movingTask = createTask({
            id: 'moving-task',
            project_id: 'project-a',
            project_position: 1000,
            planned_position: 2500,
        });

        const destinationTask = createTask({
            id: 'destination-task',
            project_id: 'project-b',
            project_position: 3000,
        });

        store.tasks.set([movingTask, destinationTask]);

        const savedTask: Task = {
            ...movingTask,
            project_id: 'project-b',
            project_position: 4000,
        };

        single.mockResolvedValue({
            data: savedTask,
            error: null,
        });

        await store.updateProject(movingTask, 'project-b');

        expect(update).toHaveBeenCalledExactlyOnceWith({
            project_id: 'project-b',
            project_position: 4000,
        });

        const result = store.tasks().find((task) => task.id === movingTask.id);

        expect(result?.project_id).toBe('project-b');
        expect(result?.project_position).toBe(4000);

        // Moving between projects shouldn't change scheduling order.
        expect(result?.planned_position).toBe(2500);
    });

    it('appends a task to Inbox when its project is cleared', async () => {
        const movingTask = createTask({
            id: 'moving-task',
            project_id: 'project-a',
            project_position: 2000,
        });

        const inboxTask = createTask({
            id: 'inbox-task',
            project_id: null,
            project_position: 5000,
        });

        store.tasks.set([movingTask, inboxTask]);

        single.mockResolvedValue({
            data: {
                ...movingTask,
                project_id: null,
                project_position: 6000,
            },
            error: null,
        });

        await store.updateProject(movingTask, null);

        expect(update).toHaveBeenCalledExactlyOnceWith({
            project_id: null,
            project_position: 6000,
        });

        const result = store.tasks().find((task) => task.id === movingTask.id);

        expect(result?.project_id).toBeNull();
        expect(result?.project_position).toBe(6000);
    });

    it('restores project and position when a transfer fails', async () => {
        const movingTask = createTask({
            id: 'moving-task',
            project_id: 'project-a',
            project_position: 2000,
        });

        const destinationTask = createTask({
            id: 'destination-task',
            project_id: 'project-b',
            project_position: 3000,
        });

        store.tasks.set([movingTask, destinationTask]);

        single.mockResolvedValue({
            data: null,
            error: new Error('Project transfer failed'),
        });

        await expect(store.updateProject(movingTask, 'project-b')).rejects.toThrow(
            'Project transfer failed',
        );

        const result = store.tasks().find((task) => task.id === movingTask.id);

        expect(result?.project_id).toBe('project-a');
        expect(result?.project_position).toBe(2000);

        expect(store.mutating()).toBe(false);
        expect(store.error()).toBe('Project transfer failed');
    });

    it.each([
        [null, 'p1', 0],
        ['p1', 'p2', 1500],
        ['p2', null, 3000],
    ])(
        'atomically plans and inserts between %s and %s without modifying the deadline',
        async (previousTaskId, nextTaskId, position) => {
            const due = createTask({
                id: 'due',
                planned_date: null,
                due_date: '2026-11-05',
                planned_position: 9000,
            });
            store.tasks.set([
                createTask({ id: 'p1', planned_date: '2026-11-05', planned_position: 1000 }),
                createTask({ id: 'p2', planned_date: '2026-11-05', planned_position: 2000 }),
                due,
            ]);
            let finish!: (value: unknown) => void;
            single.mockImplementationOnce(
                () =>
                    new Promise((resolve) => {
                        finish = resolve;
                    }),
            );
            const save = store.updatePlannedDate(due, '2026-11-05', { previousTaskId, nextTaskId });
            await vi.waitFor(() => expect(update).toHaveBeenCalledTimes(1));
            expect(update).toHaveBeenCalledExactlyOnceWith({
                planned_date: '2026-11-05',
                planned_position: position,
            });
            expect(store.tasks().find((t) => t.id === 'due')).toMatchObject({
                planned_date: '2026-11-05',
                planned_position: position,
                due_date: '2026-11-05',
            });
            const duplicate = store.updatePlannedDate(due, '2026-11-05', {
                previousTaskId,
                nextTaskId,
            });
            finish({
                data: { ...due, planned_date: '2026-11-05', planned_position: position },
                error: null,
            });
            await Promise.all([save, duplicate]);
            expect(update).toHaveBeenCalledTimes(1);
        },
    );

    it('plans into an empty section and rolls back both date and position on failure', async () => {
        const due = createTask({
            planned_date: null,
            due_date: '2026-11-05',
            planned_position: 9000,
        });
        store.tasks.set([due]);
        single.mockResolvedValueOnce({ data: null, error: new Error('Offline') });
        await expect(
            store.updatePlannedDate(due, '2026-11-05', { previousTaskId: null, nextTaskId: null }),
        ).rejects.toThrow('Offline');
        expect(update).toHaveBeenCalledExactlyOnceWith({
            planned_date: '2026-11-05',
            planned_position: 1000,
        });
        expect(store.tasks()[0]).toMatchObject({
            planned_date: null,
            planned_position: 9000,
            due_date: '2026-11-05',
        });
        expect(store.error()).toBe('Offline');
    });

    it('rejects stale empty-section insertion boundaries without writing', async () => {
        const due = createTask({ planned_date: null, due_date: '2026-11-05' });
        store.tasks.set([due, createTask({ id: 'new-planned', planned_date: '2026-11-05' })]);
        await expect(
            store.updatePlannedDate(due, '2026-11-05', { previousTaskId: null, nextTaskId: null }),
        ).rejects.toThrow('no longer empty');
        expect(update).not.toHaveBeenCalled();
        expect(store.tasks()[0].planned_date).toBeNull();
    });

    it.each(['missing', 'other-user', 'unplanned', 'unpositioned'])(
        'rejects a %s insertion neighbor without writing',
        async (kind) => {
            const due = createTask({ planned_date: null, due_date: '2026-11-05' });
            const neighbor = createTask({
                id: 'neighbor',
                planned_date: '2026-11-05',
                ...(kind === 'other-user' ? { user_id: 'user-2' } : {}),
                ...(kind === 'unplanned' ? { planned_date: null, due_date: '2026-11-05' } : {}),
                ...(kind === 'unpositioned' ? { planned_position: null } : {}),
            });
            store.tasks.set([due, ...(kind === 'missing' ? [] : [neighbor])]);
            await expect(
                store.updatePlannedDate(due, '2026-11-05', {
                    previousTaskId: 'neighbor',
                    nextTaskId: null,
                }),
            ).rejects.toThrow('destination order');
            expect(update).not.toHaveBeenCalled();
            expect(store.tasks()[0].planned_date).toBeNull();
        },
    );

    it('appends a task when its planned date changes', async () => {
        const movingTask = createTask({
            id: 'moving',
            planned_date: '2026-10-29',
            planned_position: 1000,
        });

        const destinationTask = createTask({
            id: 'destination',
            planned_date: '2026-10-30',
            planned_position: 3000,
        });

        store.tasks.set([movingTask, destinationTask]);

        single.mockResolvedValue({
            data: {
                ...movingTask,
                planned_date: '2026-10-30',
                planned_position: 4000,
            },
            error: null,
        });

        await store.updatePlannedDate(movingTask, '2026-10-30');

        expect(update).toHaveBeenCalledExactlyOnceWith({
            planned_date: '2026-10-30',
            planned_position: 4000,
        });

        expect(store.tasks()[0].planned_position).toBe(4000);
    });

    it('falls back to the due-date context when planned date is cleared', async () => {
        const movingTask = createTask({
            id: 'moving',
            planned_date: '2026-10-29',
            due_date: '2026-10-31',
            planned_position: 1000,
        });

        const destinationTask = createTask({
            id: 'destination',
            due_date: '2026-10-31',
            planned_position: 2000,
        });

        store.tasks.set([movingTask, destinationTask]);

        single.mockResolvedValue({
            data: {
                ...movingTask,
                planned_date: null,
                planned_position: 3000,
            },
            error: null,
        });

        await store.updatePlannedDate(movingTask, null);

        expect(update).toHaveBeenCalledExactlyOnceWith({
            planned_date: null,
            planned_position: 3000,
        });
    });

    it('preserves planning order when changing a due date on a planned task', async () => {
        const task = createTask({
            planned_date: '2026-10-29',
            due_date: '2026-10-30',
            planned_position: 2500,
        });

        store.tasks.set([task]);

        single.mockResolvedValue({
            data: {
                ...task,
                due_date: '2026-11-05',
            },
            error: null,
        });

        await store.updateDueDate(task, '2026-11-05');

        expect(update).toHaveBeenCalledExactlyOnceWith({
            due_date: '2026-11-05',
            planned_position: 2500,
        });
    });

    it('appends a task when its due date changes its planning context', async () => {
        const movingTask = createTask({
            id: 'moving',
            planned_date: null,
            due_date: '2026-10-29',
            planned_position: 1000,
        });

        const destinationTask = createTask({
            id: 'destination',
            planned_date: null,
            due_date: '2026-10-30',
            planned_position: 3000,
        });

        store.tasks.set([movingTask, destinationTask]);

        single.mockResolvedValue({
            data: {
                ...movingTask,
                due_date: '2026-10-30',
                planned_position: 4000,
            },
            error: null,
        });

        await store.updateDueDate(movingTask, '2026-10-30');

        expect(update).toHaveBeenCalledExactlyOnceWith({
            due_date: '2026-10-30',
            planned_position: 4000,
        });
    });

    it('restores planned date and position after a failed scheduling update', async () => {
        const task = createTask({
            planned_date: '2026-10-29',
            planned_position: 1000,
        });

        store.tasks.set([task]);

        single.mockResolvedValue({
            data: null,
            error: new Error('Scheduling failed'),
        });

        await expect(store.updatePlannedDate(task, '2026-10-30')).rejects.toThrow(
            'Scheduling failed',
        );

        expect(store.tasks()[0].planned_date).toBe('2026-10-29');
        expect(store.tasks()[0].planned_position).toBe(1000);
        expect(store.mutating()).toBe(false);
    });

    it('preserves an optimistic position while its database update is pending', async () => {
        const task = createTask({
            planned_position: 1000,
        });

        store.tasks.set([task]);

        // Hold the Supabase request open so we control when it finishes.
        let resolveRequest!: (result: { data: Task; error: null }) => void;

        const pendingRequest = new Promise<{
            data: Task;
            error: null;
        }>((resolve) => {
            resolveRequest = resolve;
        });

        single.mockReturnValue(pendingRequest);

        // Begin saving the reordered task, but don't await it yet.
        const mutation = store.updateTaskPosition(task, 'planned_position', 2500);

        await vi.waitFor(() => {
            expect(store.tasks()[0].planned_position).toBe(2500);
            expect(single).toHaveBeenCalledOnce();
        });

        // Simulate a stale Realtime UPDATE arriving before Supabase
        // finishes the request.
        const staleTask = {
            ...task,
            planned_position: 1000,
        };

        store['upsertFromRealtime'](staleTask);

        // Capture the state before the request finishes.
        const positionAfterRealtime = store.tasks()[0].planned_position;

        // Finish the database request and cleanly settle the mutation.
        resolveRequest({
            data: {
                ...task,
                planned_position: 2500,
            },
            error: null,
        });

        await mutation;

        // The stale event should not have overwritten the optimistic value.
        expect(positionAfterRealtime).toBe(2500);

        // The final persisted value should also be correct.
        expect(store.tasks()[0].planned_position).toBe(2500);
    });

    it('rolls back a failed planned-date clear without changing the deadline', async () => {
        const task = createTask({
            planned_date: '2026-11-05',
            due_date: '2026-11-04',
            planned_position: 2500,
        });
        store.tasks.set([task]);
        single.mockResolvedValue({ data: null, error: new Error('Offline') });
        await expect(store.updatePlannedDate(task, null)).rejects.toThrow('Offline');
        expect(store.tasks()[0]).toMatchObject({
            planned_date: '2026-11-05',
            due_date: '2026-11-04',
            planned_position: 2500,
        });
        expect(store.error()).toBe('Offline');
    });

    it('keeps a task protected until all queued mutations finish', async () => {
        const task = createTask({
            planned_position: 1000,
            title: 'Original title',
        });

        store.tasks.set([task]);

        // Control when each Supabase request finishes.
        let resolvePosition!: (result: { data: Task; error: null }) => void;

        let resolveTitle!: (result: { data: Task; error: null }) => void;

        const positionRequest = new Promise<{
            data: Task;
            error: null;
        }>((resolve) => {
            resolvePosition = resolve;
        });

        const titleRequest = new Promise<{
            data: Task;
            error: null;
        }>((resolve) => {
            resolveTitle = resolve;
        });

        single
            .mockReturnValueOnce(positionRequest)
            .mockReturnValueOnce(titleRequest)
            .mockResolvedValueOnce({
                data: {
                    ...task,
                    title: 'Updated title',
                    planned_position: 2500,
                },
                error: null,
            });

        // Start two mutations affecting the same task.
        const positionMutation = store.updateTaskPosition(task, 'planned_position', 2500);

        const titleMutation = store.updateTitle(task, 'Updated title');

        expect(store.mutating()).toBe(true);

        // The queue starts its first operation in a microtask.
        await vi.waitFor(() => {
            // Only the first request should have started.
            expect(single).toHaveBeenCalledTimes(1);
        });

        // The title update must preserve the position saved
        // by the preceding mutation.
        expect(store.tasks()[0].planned_position).toBe(2500);

        // Finish the position update.
        resolvePosition({
            data: {
                ...task,
                planned_position: 2500,
            },
            error: null,
        });

        await positionMutation;

        // Allow the queued title mutation to begin.
        await vi.waitFor(() => {
            expect(single).toHaveBeenCalledTimes(2);
        });

        // The second operation is still pending.
        expect(store.mutating()).toBe(true);

        // Simulate a stale Realtime event.
        store['upsertFromRealtime']({
            ...task,
            title: 'Original title',
            planned_position: 1000,
        });

        // The pending mutation should protect the task.
        expect(store.tasks()[0].title).toBe('Updated title');

        // Finish the title update.
        resolveTitle({
            data: {
                ...task,
                title: 'Updated title',
                planned_position: 2500,
            },
            error: null,
        });

        await titleMutation;

        expect(single).toHaveBeenCalledTimes(3);

        // Everything has finished.
        expect(store.mutating()).toBe(false);
        expect(store.tasks()[0].title).toBe('Updated title');
        expect(store.tasks()[0].planned_position).toBe(2500);
    });

    it('preserves Markdown source exactly and restores it after a failed description save', async () => {
        const source = '    indented code\n\n- **Markdown**  \n';
        const task = createTask({ description: source, planned_position: 3000 });
        store.tasks.set([task]);
        let fail!: (error: Error) => void;
        single.mockImplementationOnce(
            () =>
                new Promise((_, reject) => {
                    fail = reject;
                }),
        );
        const draft = '    new code\n\n1. *Updated*  \n';
        const save = store.updateDescription(task, draft);
        const rejected = expect(save).rejects.toThrow('Offline');
        await vi.waitFor(() => expect(update).toHaveBeenCalledTimes(1));
        expect(update).toHaveBeenCalledExactlyOnceWith({ description: draft });
        expect(store.tasks()[0].description).toBe(draft);
        fail(new Error('Offline'));
        await rejected;
        expect(store.tasks()[0]).toMatchObject({ description: source, planned_position: 3000 });
    });

    it('clears whitespace-only descriptions without modifying other task fields', async () => {
        const task = createTask({ description: '**Old**', due_date: '2026-11-05' });
        store.tasks.set([task]);
        single.mockResolvedValueOnce({ data: { ...task, description: null }, error: null });
        await store.updateDescription(task, ' \n ');
        expect(update).toHaveBeenCalledExactlyOnceWith({ description: null });
        expect(store.tasks()[0].due_date).toBe('2026-11-05');
    });

    it('preserves task position when updating a stale description snapshot', async () => {
        const staleTask = createTask({
            description: 'Old description',
            planned_position: 1000,
        });

        store.tasks.set([
            {
                ...staleTask,
                planned_position: 2500,
            },
        ]);

        single.mockResolvedValue({
            data: {
                ...staleTask,
                description: 'New description',
                planned_position: 2500,
            },
            error: null,
        });

        await store.updateDescription(staleTask, 'New description');

        expect(store.tasks()[0].description).toBe('New description');
        expect(store.tasks()[0].planned_position).toBe(2500);
    });

    it('estimates completion time, accepts the database timestamp, and records a new time after restoration', async () => {
        const original = createTask();
        store.tasks.set([original]);
        const pending = deferred<{ data: Task; error: null }>();
        single.mockReturnValueOnce(pending.promise);
        const before = Date.now();
        const completing = store.toggleDone(original);
        await vi.waitFor(() => expect(store.tasks()[0].is_done).toBe(true));
        const estimated = Date.parse(store.tasks()[0].completed_at!);
        expect(estimated).toBeGreaterThanOrEqual(before);
        expect(estimated).toBeLessThanOrEqual(Date.now());
        expect(update).toHaveBeenLastCalledWith({ is_done: true, status: 'done' });
        const authoritative = '2026-11-05T12:00:00Z';
        pending.resolve({ data: { ...original, is_done: true, status: 'done', completed_at: authoritative }, error: null });
        await completing;
        expect(store.tasks()[0].completed_at).toBe(authoritative);
        single.mockResolvedValueOnce({ data: { ...original, completed_at: null }, error: null });
        await store.toggleDone(store.tasks()[0]);
        expect(store.tasks()[0].completed_at).toBeNull();
        const recompleted = '2026-11-06T12:00:00Z';
        single.mockResolvedValueOnce({ data: { ...original, is_done: true, status: 'done', completed_at: recompleted }, error: null });
        await store.toggleDone(store.tasks()[0]);
        expect(store.tasks()[0].completed_at).toBe(recompleted);
    });

    it.each([false, true])('rolls back failed completion changes while preserving unrelated fields (initially done: %s)', async (isDone) => {
        const original = createTask({ is_done: isDone, status: isDone ? 'done' : 'waiting', completed_at: isDone ? '2026-11-04T12:00:00Z' : null });
        store.tasks.set([original]);
        const pending = deferred<{ data: Task | null; error: Error | null }>();
        single.mockReturnValueOnce(pending.promise);
        const operation = store.toggleDone(original);
        const failed = expect(operation).rejects.toThrow('Offline');
        await vi.waitFor(() => expect(store.tasks()[0].is_done).toBe(!isDone));
        if (isDone) expect(store.tasks()[0].completed_at).toBeNull();
        store.tasks.update(tasks => tasks.map(task => ({ ...task, planned_position: 9000 })));
        pending.resolve({ data: null, error: new Error('Offline') });
        await failed;
        expect(store.tasks()[0]).toMatchObject({ is_done: isDone, status: original.status, completed_at: original.completed_at, planned_position: 9000 });
    });

    it.each([null, '2026-11-04T12:00:00Z'])('preserves the completion date when editing completed content (%s)', async (completedAt) => {
        const original = createTask({ is_done: true, status: 'done', completed_at: completedAt });
        store.tasks.set([original]);
        single.mockResolvedValueOnce({ data: { ...original, title: 'Edited', description: 'Updated **Markdown**' }, error: null });
        await store.updateContent(original, { title: 'Edited', description: 'Updated **Markdown**' });
        expect(store.tasks()[0]).toMatchObject({ title: 'Edited', is_done: true, completed_at: completedAt });
        expect(update).toHaveBeenCalledWith({ title: 'Edited', description: 'Updated **Markdown**' });
    });

    it('does not apply completion timestamps after an account switch', async () => {
        const original = createTask();
        store.tasks.set([original]);
        const pending = deferred<{ data: Task; error: null }>();
        single.mockReturnValueOnce(pending.promise);
        const operation = store.toggleDone(original);
        await vi.waitFor(() => expect(store.tasks()[0].is_done).toBe(true));
        userId.set('user-2'); TestBed.tick();
        await vi.waitFor(() => expect(store.loading()).toBe(false));
        const other = createTask({ id: 'other', user_id: 'user-2' });
        store.tasks.set([other]);
        pending.resolve({ data: { ...original, is_done: true, completed_at: '2026-11-05T12:00:00Z' }, error: null });
        await operation;
        expect(store.tasks()).toEqual([other]);
    });

    it('preserves task position when toggling a stale task snapshot', async () => {
        const staleTask = createTask({
            is_done: false,
            status: 'todo',
            planned_position: 1000,
        });

        store.tasks.set([
            {
                ...staleTask,
                planned_position: 2500,
            },
        ]);

        single.mockResolvedValue({
            data: {
                ...staleTask,
                is_done: true,
                status: 'done',
                planned_position: 2500,
            },
            error: null,
        });

        await store.toggleDone(staleTask);

        expect(update).toHaveBeenCalledWith({
            is_done: true,
            status: 'done',
        });

        expect(store.tasks()[0].is_done).toBe(true);
        expect(store.tasks()[0].status).toBe('done');
        expect(store.tasks()[0].planned_position).toBe(2500);
    });

    it('restores the latest saved position when a queued reorder fails', async () => {
        const task = createTask({
            planned_position: 1000,
        });

        store.tasks.set([task]);

        // First drag succeeds.
        single.mockResolvedValueOnce({
            data: {
                ...task,
                planned_position: 2500,
            },
            error: null,
        });

        // Second drag fails.
        single.mockResolvedValueOnce({
            data: null,
            error: new Error('Second reorder failed'),
        });

        const firstMutation = store.updateTaskPosition(task, 'planned_position', 2500);

        const secondMutation = store.updateTaskPosition(task, 'planned_position', 3500);

        await firstMutation;

        await expect(secondMutation).rejects.toThrow('Second reorder failed');

        // Restore the result of the first successful drag,
        // not the stale position from the original argument.
        expect(store.tasks()[0].planned_position).toBe(2500);

        expect(update).toHaveBeenCalledTimes(2);
        expect(store.mutating()).toBe(false);
    });

    it('restores the latest project when a queued transfer fails', async () => {
        const task = createTask({
            project_id: 'project-a',
            project_position: 1000,
        });

        const destinationTask = createTask({
            id: 'existing-task',
            project_id: 'project-b',
            project_position: 3000,
        });

        store.tasks.set([task, destinationTask]);

        single.mockResolvedValueOnce({
            data: {
                ...task,
                project_id: 'project-b',
                project_position: 4000,
            },
            error: null,
        });

        single.mockResolvedValueOnce({
            data: null,
            error: new Error('Second transfer failed'),
        });

        const firstMutation = store.updateProject(task, 'project-b');
        const secondMutation = store.updateProject(task, null);

        await firstMutation;

        await expect(secondMutation).rejects.toThrow('Second transfer failed');

        const result = store.tasks().find((current) => current.id === task.id);

        expect(result?.project_id).toBe('project-b');
        expect(result?.project_position).toBe(4000);

        expect(update).toHaveBeenCalledTimes(2);
        expect(store.mutating()).toBe(false);
    });

    it('restores the latest planned date when a queued scheduling update fails', async () => {
        const task = createTask({
            planned_date: '2026-10-29',
            planned_position: 1000,
        });

        store.tasks.set([task]);

        single
            .mockResolvedValueOnce({
                data: {
                    ...task,
                    planned_date: '2026-10-30',
                    planned_position: 1000,
                },
                error: null,
            })
            .mockResolvedValueOnce({
                data: null,
                error: new Error('Second scheduling update failed'),
            });

        const firstMutation = store.updatePlannedDate(task, '2026-10-30');
        const secondMutation = store.updatePlannedDate(task, '2026-10-31');

        await firstMutation;

        await expect(secondMutation).rejects.toThrow('Second scheduling update failed');

        const result = store.tasks()[0];

        expect(result.planned_date).toBe('2026-10-30');
        expect(result.planned_position).toBe(1000);
        expect(update).toHaveBeenCalledTimes(2);
    });

    it('restores the latest due date when a queued deadline update fails', async () => {
        const task = createTask({
            planned_date: null,
            due_date: '2026-10-29',
            planned_position: 1000,
        });

        store.tasks.set([task]);

        single
            .mockResolvedValueOnce({
                data: {
                    ...task,
                    due_date: '2026-10-30',
                    planned_position: 1000,
                },
                error: null,
            })
            .mockResolvedValueOnce({
                data: null,
                error: new Error('Second deadline update failed'),
            });

        const firstMutation = store.updateDueDate(task, '2026-10-30');
        const secondMutation = store.updateDueDate(task, '2026-10-31');

        await firstMutation;

        await expect(secondMutation).rejects.toThrow('Second deadline update failed');

        const result = store.tasks()[0];

        expect(result.due_date).toBe('2026-10-30');
        expect(result.planned_position).toBe(1000);
        expect(update).toHaveBeenCalledTimes(2);
    });

    it('does not apply a remote update while a local mutation is pending', async () => {
        const task = createTask({
            title: 'Original title',
            due_date: '2026-10-29',
        });

        store.tasks.set([task]);

        let resolveRequest!: (result: { data: Task; error: null }) => void;

        single
            .mockReturnValueOnce(
                new Promise((resolve) => {
                    resolveRequest = resolve;
                }),
            )
            .mockResolvedValueOnce({
                data: {
                    ...task,
                    title: 'Updated title',
                    due_date: '2026-10-30',
                },
                error: null,
            });

        const mutation = store.updateTitle(task, 'Updated title');

        await vi.waitFor(() => {
            expect(single).toHaveBeenCalledOnce();
        });

        // Simulate a remote change to a different field.
        store['upsertFromRealtime']({
            ...task,
            due_date: '2026-10-30',
        });

        // The local optimistic title remains protected.
        expect(store.tasks()[0].title).toBe('Updated title');

        resolveRequest({
            data: {
                ...task,
                title: 'Updated title',
            },
            error: null,
        });

        await mutation;

        // This currently fails: the remote due-date change was dropped.
        expect(single).toHaveBeenCalledTimes(2);
        expect(store.tasks()[0].title).toBe('Updated title');
        expect(store.tasks()[0].due_date).toBe('2026-10-30');
    });

    it('does not overwrite newer Realtime data with a stale reconciliation result', async () => {
        const task = createTask({
            title: 'Original title',
            due_date: '2026-10-29',
        });

        store.tasks.set([task]);

        let resolveMutation!: (result: { data: Task; error: null }) => void;

        let resolveReconciliation!: (result: { data: Task; error: null }) => void;

        const mutationRequest = new Promise<{
            data: Task;
            error: null;
        }>((resolve) => {
            resolveMutation = resolve;
        });

        const reconciliationRequest = new Promise<{
            data: Task;
            error: null;
        }>((resolve) => {
            resolveReconciliation = resolve;
        });

        single.mockReturnValueOnce(mutationRequest).mockReturnValueOnce(reconciliationRequest);

        const mutation = store.updateTitle(task, 'Updated title');

        await vi.waitFor(() => {
            expect(single).toHaveBeenCalledTimes(1);
        });

        // This event is skipped because the title mutation is pending.
        // It causes reconciliation to be scheduled.
        store['upsertFromRealtime']({
            ...task,
            due_date: '2026-10-30',
        });

        resolveMutation({
            data: {
                ...task,
                title: 'Updated title',
            },
            error: null,
        });

        // The title save finishes and reconciliation starts.
        await vi.waitFor(() => {
            expect(single).toHaveBeenCalledTimes(2);
        });

        // A newer Realtime event arrives while reconciliation is pending.
        store['upsertFromRealtime']({
            ...task,
            title: 'Updated title',
            due_date: '2026-10-31',
        });

        expect(store.tasks()[0].due_date).toBe('2026-10-31');

        // The reconciliation request finishes with an older snapshot.
        resolveReconciliation({
            data: {
                ...task,
                title: 'Updated title',
                due_date: '2026-10-30',
            },
            error: null,
        });

        await mutation;

        // The older query result must not overwrite newer Realtime state.
        expect(store.tasks()[0].due_date).toBe('2026-10-31');
    });

    it('does not overwrite a newer Realtime update with an older refresh result', async () => {
        const task = createTask({
            title: 'Original title',
        });

        store.tasks.set([task]);

        // Control when the refresh query finishes.
        let resolveRefresh!: (result: { data: Task[]; error: null }) => void;

        const refreshRequest = new Promise<{
            data: Task[];
            error: null;
        }>((resolve) => {
            resolveRefresh = resolve;
        });

        // refreshTasks() uses:
        // .select('*').order('id').limit(...)
        const order = vi.fn();

        order.mockReturnValueOnce({
            ...snapshotQuery(refreshRequest),
        });

        select.mockReturnValueOnce({ order });

        // Begin fetching, but leave the database response pending.
        const refresh = store.refreshTasks();

        expect(from).toHaveBeenCalledWith('tasks');

        // Realtime delivers a newer version of the task.
        store['upsertFromRealtime']({
            ...task,
            title: 'Updated from another browser',
        });

        expect(store.tasks()[0].title).toBe('Updated from another browser');

        // The earlier refresh finally returns its stale snapshot.
        resolveRefresh({
            data: [task],
            error: null,
        });

        await refresh;

        // The stale refresh must not undo the newer Realtime update.
        expect(store.tasks()[0].title).toBe('Updated from another browser');
    });

    it('does not resurrect a task deleted by Realtime during refresh', async () => {
        const task = createTask();

        store.tasks.set([task]);

        let resolveRefresh!: (result: { data: Task[]; error: null }) => void;

        const refreshRequest = new Promise<{
            data: Task[];
            error: null;
        }>((resolve) => {
            resolveRefresh = resolve;
        });

        const order = vi.fn();

        order.mockReturnValueOnce({
            ...snapshotQuery(refreshRequest),
        });

        select.mockReturnValueOnce({ order });

        // Start a refresh that will return stale data.
        const refresh = store.refreshTasks();

        // Another browser deletes the task.
        store['removeFromRealtime'](task.id);

        expect(store.tasks()).toHaveLength(0);

        // The older refresh response still contains that task.
        resolveRefresh({
            data: [task],
            error: null,
        });

        await refresh;

        // The deleted task must remain absent.
        expect(store.tasks()).toHaveLength(0);
    });

    it('preserves an optimistic task while an older refresh completes', async () => {
        // Authenticate after the initial unauthenticated effect
        // has already run in beforeEach().
        userId.set('user-1');

        const existingTask = createTask({
            id: 'existing-task',
        });

        store.tasks.set([existingTask]);

        let resolveRefresh!: (result: { data: Task[]; error: null }) => void;

        let resolveInsert!: (result: { data: Task; error: null }) => void;

        const refreshRequest = new Promise<{
            data: Task[];
            error: null;
        }>((resolve) => {
            resolveRefresh = resolve;
        });

        const insertRequest = new Promise<{
            data: Task;
            error: null;
        }>((resolve) => {
            resolveInsert = resolve;
        });

        const order = vi.fn().mockReturnValueOnce({
            ...snapshotQuery(refreshRequest),
        });

        const insert = vi.fn().mockReturnValue({
            select: vi.fn().mockReturnValue({
                single: vi.fn().mockReturnValue(insertRequest),
            }),
        });

        select.mockReturnValueOnce({ order });

        from.mockImplementation(() => ({
            select,
            insert,
        }));

        const refresh = store.refreshTasks();

        const creation = store.addTask({
            title: 'New task',
            description: null,
            projectId: null,
        });

        // The temporary task should be visible immediately.
        const optimisticTask = store.tasks().find((task) => task.title === 'New task');

        expect(optimisticTask).toBeDefined();

        // Finish the earlier refresh, which knows nothing
        // about the new task.
        resolveRefresh({
            data: [existingTask],
            error: null,
        });

        await refresh;

        // The optimistic task must still be visible.
        expect(store.tasks().some((task) => task.id === optimisticTask?.id)).toBe(true);

        // Now complete the insert.
        resolveInsert({
            data: {
                ...optimisticTask!,
                id: optimisticTask!.id,
            },
            error: null,
        });

        await creation;

        // Optimistic and persisted task keep the same identity.
        expect(store.tasks().filter(task => task.id === optimisticTask?.id)).toHaveLength(1);
        expect(insert).toHaveBeenCalledWith(expect.objectContaining({ id: optimisticTask!.id }));
    });

    it('does not restore tasks when an old refresh finishes after logout', async () => {
        const task = createTask({
            user_id: 'user-1',
        });

        let resolveRefresh!: (result: { data: Task[]; error: null }) => void;

        const refreshRequest = new Promise<{
            data: Task[];
            error: null;
        }>((resolve) => {
            resolveRefresh = resolve;
        });

        // Mock the query:
        // from('tasks').select('*').order('id').limit(...)
        const secondOrder = vi.fn().mockReturnValue(refreshRequest);

        const firstOrder = vi.fn().mockImplementation(() => snapshotQuery(secondOrder()));

        select.mockReturnValue({
            order: firstOrder,
        });

        // Sign in as User A.
        // The constructor effect starts an initial refresh.
        userId.set('user-1');
        TestBed.tick();

        expect(from).toHaveBeenCalledWith('tasks');

        // Sign out before the query completes.
        userId.set(null);
        TestBed.tick();

        expect(store.tasks()).toEqual([]);

        // Supabase returns the old user's tasks after logout.
        resolveRefresh({
            data: [task],
            error: null,
        });

        await vi.waitFor(() => {
            expect(store.loading()).toBe(false);
        });

        // The old user's tasks must not reappear.
        expect(store.tasks()).toEqual([]);
    });

    it('does not report an old mutation error after logout', async () => {
        const task = createTask({
            user_id: 'user-1',
            title: 'Original title',
        });

        // Allow the authenticated constructor effect to refresh.
        const order = vi.fn().mockReturnValue(snapshotQuery({ data: [task], error: null }));

        select.mockReturnValueOnce({ order });

        userId.set('user-1');
        TestBed.tick();

        await vi.waitFor(() => {
            expect(store.loading()).toBe(false);
        });

        store.tasks.set([task]);

        let resolveMutation!: (result: { data: null; error: Error }) => void;

        single.mockReturnValue(
            new Promise((resolve) => {
                resolveMutation = resolve;
            }),
        );

        // Start editing the title.
        const mutation = store.updateTitle(task, 'Updated title');

        await vi.waitFor(() => {
            expect(single).toHaveBeenCalledOnce();
        });

        // Log out before the database responds.
        userId.set(null);
        TestBed.tick();

        expect(store.tasks()).toEqual([]);
        expect(store.error()).toBeNull();

        // The old request now fails.
        resolveMutation({
            data: null,
            error: new Error('Old session request failed'),
        });

        await expect(mutation).rejects.toThrow('Old session request failed');

        // The previous session must not contaminate current state.
        expect(store.tasks()).toEqual([]);
        expect(store.error()).toBeNull();
    });

    it('does not apply an old mutation response after switching users', async () => {
        const userATask = createTask({
            id: 'shared-task-id',
            user_id: 'user-a',
            title: 'User A task',
        });

        const userBTask = createTask({
            id: 'shared-task-id',
            user_id: 'user-b',
            title: 'User B task',
        });

        // The constructor effect starts a refresh when the user changes.
        // Return an empty result so the test controls the task state.
        const secondOrder = vi.fn().mockResolvedValue({
            data: [],
            error: null,
        });

        const firstOrder = vi.fn().mockImplementation(() => snapshotQuery(secondOrder()));

        // The refresh query needs order().
        // The mutation query needs single().
        select.mockReturnValue({
            order: firstOrder,
            single,
        });

        // Sign in as User A.
        userId.set('user-a');
        TestBed.tick();

        await vi.waitFor(() => {
            expect(store.loading()).toBe(false);
        });

        store.tasks.set([userATask]);

        // Hold User A's title update open.
        let resolveMutation!: (result: { data: Task; error: null }) => void;

        single.mockReturnValue(
            new Promise((resolve) => {
                resolveMutation = resolve;
            }),
        );

        const mutation = store.updateTitle(userATask, 'Updated User A task');

        await vi.waitFor(() => {
            expect(single).toHaveBeenCalledOnce();
        });

        // Switch to User B before User A's request completes.
        userId.set('user-b');
        TestBed.tick();

        await vi.waitFor(() => {
            expect(store.loading()).toBe(false);
        });

        store.tasks.set([userBTask]);

        // Complete User A's outstanding database request.
        resolveMutation({
            data: {
                ...userATask,
                title: 'Updated User A task',
            },
            error: null,
        });

        await mutation;

        // The response must not overwrite User B's task.
        expect(store.tasks()).toEqual([userBTask]);
        expect(store.error()).toBeNull();
    });

    it('restores only the deleted task when deletion fails', async () => {
        const taskA = createTask({
            id: 'task-a',
            title: 'Buy groceries',
        });

        const taskB = createTask({
            id: 'task-b',
            title: 'Book flights',
        });

        store.tasks.set([taskA, taskB]);

        // Hold the Supabase deletion request open.
        let resolveDelete!: (result: { error: Error }) => void;

        const deleteRequest = new Promise<{ error: Error }>((resolve) => {
            resolveDelete = resolve;
        });

        const deleteQuery = {
            eq: vi.fn(),
            then: (
                resolve: (value: { error: Error }) => unknown,
                reject?: (reason: unknown) => unknown,
            ) => deleteRequest.then(resolve, reject),
        };

        deleteQuery.eq.mockReturnValue(deleteQuery);

        const deleteMock = vi.fn().mockReturnValue(deleteQuery);

        from.mockReturnValue({
            delete: deleteMock,
        });

        // Start deleting Task A.
        const deletion = store.remove(taskA.id);

        // Wait until the optimistic deletion has happened.
        await vi.waitFor(() => {
            expect(store.tasks().map((task) => task.id)).toEqual(['task-b']);
        });

        // Another operation updates Task B while deletion is pending.
        const updatedTaskB = {
            ...taskB,
            title: 'Book flights to Athens',
        };

        store.tasks.update((tasks) =>
            tasks.map((task) => (task.id === taskB.id ? updatedTaskB : task)),
        );

        // Supabase rejects the deletion.
        resolveDelete({
            error: new Error('Delete failed'),
        });

        await expect(deletion).rejects.toThrow('Delete failed');

        // Task A should return, but Task B's newer title must survive.
        expect(store.tasks()).toEqual([taskA, updatedTaskB]);
    });

    it('does not restore a deleted task when deletion fails after logout', async () => {
        const task = createTask({
            id: 'task-a',
            user_id: 'user-1',
            title: 'Buy groceries',
        });

        // Mock the initial refresh triggered by authentication.
        const secondOrder = vi.fn().mockResolvedValue({
            data: [task],
            error: null,
        });

        const firstOrder = vi.fn().mockImplementation(() => snapshotQuery(secondOrder()));

        select.mockReturnValue({
            order: firstOrder,
        });

        // Sign in as User A.
        userId.set('user-1');
        TestBed.tick();

        await vi.waitFor(() => {
            expect(store.loading()).toBe(false);
        });

        store.tasks.set([task]);

        // Keep the database deletion pending.
        let resolveDelete!: (result: { error: Error }) => void;

        const deleteRequest = new Promise<{ error: Error }>((resolve) => {
            resolveDelete = resolve;
        });

        // Supabase's query builder supports chained .eq() calls
        // and executes when awaited.
        const deleteQuery = {
            eq: vi.fn(),
            then: (
                resolve: (value: { error: Error }) => unknown,
                reject?: (reason: unknown) => unknown,
            ) => deleteRequest.then(resolve, reject),
        };

        deleteQuery.eq.mockReturnValue(deleteQuery);

        const deleteMock = vi.fn().mockReturnValue(deleteQuery);

        from.mockReturnValue({
            delete: deleteMock,
        });

        // Begin the deletion while authenticated.
        const deletion = store.remove(task.id);

        await vi.waitFor(() => {
            expect(deleteMock).toHaveBeenCalledOnce();
        });

        // The optimistic deletion should already be visible.
        expect(store.tasks()).toEqual([]);

        // Log out before Supabase responds.
        userId.set(null);
        TestBed.tick();

        expect(store.tasks()).toEqual([]);
        expect(store.error()).toBeNull();

        // The request belonging to User A fails after logout.
        resolveDelete({
            error: new Error('Delete failed'),
        });

        await expect(deletion).rejects.toThrow('Delete failed');

        // User A's task must not reappear.
        expect(store.tasks()).toEqual([]);

        // An old request must not set an error in the new session.
        expect(store.error()).toBeNull();
    });

    it('does not report a task creation error after logout', async () => {
        // Mock the initial refresh triggered when User A signs in.
        const secondOrder = vi.fn().mockResolvedValue({
            data: [],
            error: null,
        });

        const firstOrder = vi.fn().mockImplementation(() => snapshotQuery(secondOrder()));

        select.mockReturnValue({
            order: firstOrder,
        });

        userId.set('user-1');
        TestBed.tick();

        await vi.waitFor(() => {
            expect(store.loading()).toBe(false);
        });

        // Keep the insert request pending.
        let resolveInsert!: (result: { data: null; error: Error }) => void;

        const insertRequest = new Promise<{
            data: null;
            error: Error;
        }>((resolve) => {
            resolveInsert = resolve;
        });

        const insert = vi.fn().mockReturnValue({
            select: vi.fn().mockReturnValue({
                single: vi.fn().mockReturnValue(insertRequest),
            }),
        });

        from.mockReturnValue({ insert });

        // Begin creating a task as User A.
        const creation = store.addTask({
            title: 'Buy groceries',
            description: null,
            projectId: null,
        });

        // Optimistic creation should appear immediately.
        expect(store.tasks().some((task) => task.title === 'Buy groceries')).toBe(true);

        expect(store.creating()).toBe(true);

        // Log out while the insert is still pending.
        userId.set(null);
        TestBed.tick();

        expect(store.tasks()).toEqual([]);
        expect(store.error()).toBeNull();
        expect(store.creating()).toBe(false);

        // The old insert now fails.
        resolveInsert({
            data: null,
            error: new Error('Insert failed'),
        });

        await expect(creation).rejects.toThrow('Insert failed');

        // The old session must not modify the logged-out store.
        expect(store.tasks()).toEqual([]);
        expect(store.error()).toBeNull();
        expect(store.creating()).toBe(false);
    });

    it('ignores Realtime events from a previous session after logout', async () => {
        const task = createTask({
            id: 'user-a-task',
            user_id: 'user-a',
            title: 'User A private task',
        });

        // Mock the initial task refresh when User A signs in.
        const secondOrder = vi.fn().mockResolvedValue({
            data: [],
            error: null,
        });

        const firstOrder = vi.fn().mockImplementation(() => snapshotQuery(secondOrder()));

        select.mockReturnValue({
            order: firstOrder,
        });

        // Capture the callback registered with Supabase Realtime.
        let realtimeCallback!: (payload: unknown) => void;

        const channel = {
            on: vi.fn(),
            subscribe: vi.fn(),
        };

        channel.on.mockImplementation(
            (_event: string, _filter: unknown, callback: (payload: unknown) => void) => {
                realtimeCallback = callback;
                return channel;
            },
        );

        channel.subscribe.mockReturnValue(channel);

        // Override the channel factory before signing in.
        const supabase = store['supabase'];

        vi.spyOn(supabase, 'channel').mockReturnValue(
            channel as unknown as ReturnType<typeof supabase.channel>,
        );

        // Sign in as User A.
        userId.set('user-a');
        TestBed.tick();

        await vi.waitFor(() => {
            expect(store.loading()).toBe(false);
        });

        expect(channel.on).toHaveBeenCalledOnce();
        expect(realtimeCallback).toBeDefined();

        // Sign out, which tears down the subscription.
        userId.set(null);
        TestBed.tick();

        expect(store.tasks()).toEqual([]);

        // Simulate an event already queued on the old channel.
        realtimeCallback({
            eventType: 'INSERT',
            new: task,
        });

        // The expired subscription must not reinsert User A's task.
        expect(store.tasks()).toEqual([]);
    });
    it('publishes a freshly materialized task through the accepted coherent snapshot', async () => {
        await authenticateApiOnly();
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-12-08T12:00:00Z'));
        try {
            const date = getLocalDateString(new Date());
            const rule = {
                ...recurringRule,
                version_no: 2,
                anchor_date: date,
                generation_from: `${date}T00:00:00Z`,
            };
            const series = { ...recurringSeries, generation_revision: 4 };
            mockCoherentReadOnce([], 'user-1', { series: [series], rules: [rule] });
            await store.refreshTasks();
            const evaluation = store.fixedOccurrenceProjections();
            expect(evaluation?.status).toBe('complete');
            if (evaluation?.status !== 'complete') return;
            const projection = evaluation.projections[0];
            const olderRead = pendingRpc();
            const olderRefresh = store.refreshTasks();
            await olderRead.started;
            const persisted = {
                ...recurringTask('pending'),
                planned_date: date,
                original_scheduled_date: date,
                recurrence_calendar_anchor_date: date,
                recurrence_revision: 1,
            };

            mockCoherentReadOnce([], 'user-1', { series: [series], rules: [rule] });
            rpc.mockResolvedValueOnce({
                data: {
                    operation: 'ensure',
                    series_id: recurringSeriesId,
                    rule_id: recurringRuleId,
                    slot_index: projection.slotIndex,
                    task_id: recurringTaskId,
                    affected_task_ids: [recurringTaskId],
                    resolution: 'created',
                    receipt_replayed: false,
                    applied_revision: 5,
                    current_series_revision: 5,
                    current_task_revision: 1,
                    current_outcome: 'pending',
                    refresh_required: true,
                },
                error: null,
            });
            mockCoherentReadOnce([persisted], 'user-1', {
                series: [{ ...series, generation_revision: 5 }],
                rules: [rule],
                slots: [
                    {
                        task_id: recurringTaskId,
                        series_id: recurringSeriesId,
                        rule_id: recurringRuleId,
                        recurrence_index: projection.slotIndex,
                        outcome: 'pending',
                        recurrence_advanced_at: null,
                        original_scheduled_date: date,
                    },
                ],
            });

            const result = await store.materializeRecurringOccurrence(projection);
            expect(result).toMatchObject({
                taskId: recurringTaskId,
                slotKey: projection.slotKey,
                published: true,
                actionable: true,
            });
            expect(store.tasks().map(({ id }) => id)).toEqual([recurringTaskId]);
            const after = store.fixedOccurrenceProjections();
            expect(after?.status).toBe('complete');
            if (after?.status === 'complete') {
                expect(
                    after.projections.some(({ slotKey }) => slotKey === projection.slotKey),
                ).toBe(false);
            }
            const rpcCall = rpc.mock.calls.find(([name]) => name === 'ensure_recurring_occurrence');
            expect(rpcCall?.[1]).toMatchObject({
                p_series_id: recurringSeriesId,
                p_rule_id: recurringRuleId,
                p_slot_index: projection.slotIndex,
                p_expected_series_revision: 4,
            });
            expect(rpcCall?.[1]).not.toHaveProperty('p_task_id');
            olderRead.request.resolve({ data: coherentResponse([], 'user-1'), error: null });
            await expect(olderRefresh).resolves.toBe(false);
            expect(store.tasks().map(({ id }) => id)).toEqual([recurringTaskId]);
        } finally {
            vi.useRealTimers();
        }
    });

    it('does not report an archived canonical slot as actionable or append an optimistic task', async () => {
        await authenticateApiOnly();
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-12-08T12:00:00Z'));
        try {
            const date = getLocalDateString(new Date());
            const rule = {
                ...recurringRule,
                version_no: 2,
                anchor_date: date,
                generation_from: `${date}T00:00:00Z`,
            };
            const metadata = {
                series: [{ ...recurringSeries, generation_revision: 4 }],
                rules: [rule],
            };
            const archivedMetadata = {
                ...metadata,
                slots: [
                    {
                        task_id: recurringTaskId,
                        series_id: recurringSeriesId,
                        rule_id: recurringRuleId,
                        recurrence_index: 0,
                        outcome: 'skipped',
                        recurrence_advanced_at: null,
                        original_scheduled_date: date,
                    },
                ],
            };
            mockCoherentReadOnce([], 'user-1', metadata);
            await store.refreshTasks();
            const evaluation = store.fixedOccurrenceProjections();
            if (evaluation?.status !== 'complete') throw new Error('Expected a valid projection');
            const projection = evaluation.projections[0];
            mockCoherentReadOnce([], 'user-1', metadata);
            rpc.mockResolvedValueOnce({
                data: {
                    operation: 'ensure',
                    series_id: recurringSeriesId,
                    rule_id: recurringRuleId,
                    slot_index: projection.slotIndex,
                    task_id: recurringTaskId,
                    affected_task_ids: [recurringTaskId],
                    resolution: 'existing_slot',
                    receipt_replayed: false,
                    applied_revision: 4,
                    current_series_revision: 4,
                    current_task_revision: 8,
                    current_outcome: 'skipped',
                    refresh_required: true,
                },
                error: null,
            });
            mockCoherentReadOnce([], 'user-1', archivedMetadata);

            const result = await store.materializeRecurringOccurrence(projection);
            expect(result).toMatchObject({
                taskId: recurringTaskId,
                published: true,
                actionable: false,
            });
            expect(store.tasks()).toEqual([]);
        } finally {
            vi.useRealTimers();
        }
    });

    it('does not retire a receipt when the coherent read assigns its natural slot to another task', async () => {
        await authenticateApiOnly();
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-12-09T12:00:00Z'));
        try {
            const date = getLocalDateString(new Date());
            const rule = {
                ...recurringRule,
                version_no: 2,
                anchor_date: date,
                generation_from: `${date}T00:00:00Z`,
            };
            const initialMetadata = {
                series: [{ ...recurringSeries, generation_revision: 4 }],
                rules: [rule],
            };
            mockCoherentReadOnce([], 'user-1', initialMetadata);
            await store.refreshTasks();
            const evaluation = store.fixedOccurrenceProjections();
            if (evaluation?.status !== 'complete') throw new Error('Expected a valid projection');
            const projection = evaluation.projections[0];
            const otherTaskId = '55555555-5555-4555-8555-555555555555';
            const otherTask = {
                ...recurringTask('pending', 1),
                id: otherTaskId,
                planned_date: projection.originalScheduledDate,
                original_scheduled_date: projection.originalScheduledDate,
                recurrence_calendar_anchor_date: date,
            } as Task;
            const contradictoryMetadata = {
                series: [{ ...recurringSeries, generation_revision: 5 }],
                rules: [rule],
                slots: [
                    {
                        task_id: otherTaskId,
                        series_id: recurringSeriesId,
                        rule_id: recurringRuleId,
                        recurrence_index: projection.slotIndex,
                        outcome: 'pending',
                        recurrence_advanced_at: null,
                        original_scheduled_date: projection.originalScheduledDate,
                    },
                ],
            };

            mockCoherentReadOnce([], 'user-1', initialMetadata);
            rpc.mockResolvedValueOnce({
                data: {
                    operation: 'ensure',
                    series_id: recurringSeriesId,
                    rule_id: recurringRuleId,
                    slot_index: projection.slotIndex,
                    task_id: recurringTaskId,
                    affected_task_ids: [recurringTaskId],
                    resolution: 'created',
                    receipt_replayed: false,
                    applied_revision: 5,
                    current_series_revision: 5,
                    current_task_revision: 1,
                    current_outcome: 'pending',
                    refresh_required: true,
                },
                error: null,
            });
            mockCoherentReadOnce([otherTask], 'user-1', contradictoryMetadata);
            mockCoherentReadOnce([otherTask], 'user-1', contradictoryMetadata);

            await expect(store.materializeRecurringOccurrence(projection)).rejects.toThrow(
                'The materialization receipt did not match the coherent task and slot snapshot.',
            );
            const originalCall = rpc.mock.calls.find(
                ([name]) => name === 'ensure_recurring_occurrence',
            );
            expect(originalCall).toBeDefined();

            mockCoherentReadOnce([otherTask], 'user-1', contradictoryMetadata);
            await store.refreshTasks();
            await expect(store.materializeRecurringOccurrence(projection)).rejects.toThrow(
                'An unresolved recurring operation exists; retry it explicitly first.',
            );

            const retriedSlot = {
                task_id: recurringTaskId,
                series_id: recurringSeriesId,
                rule_id: recurringRuleId,
                recurrence_index: projection.slotIndex,
                outcome: 'pending',
                recurrence_advanced_at: null,
                original_scheduled_date: projection.originalScheduledDate,
            };
            const canonicalTask = {
                ...recurringTask('pending', 1),
                planned_date: projection.originalScheduledDate,
                original_scheduled_date: projection.originalScheduledDate,
                recurrence_calendar_anchor_date: date,
            } as Task;
            const canonicalMetadata = {
                series: [{ ...recurringSeries, generation_revision: 5 }],
                rules: [rule],
                slots: [retriedSlot],
            };
            mockCoherentReadOnce([otherTask], 'user-1', contradictoryMetadata);
            rpc.mockResolvedValueOnce({
                data: {
                    operation: 'ensure',
                    series_id: recurringSeriesId,
                    rule_id: recurringRuleId,
                    slot_index: projection.slotIndex,
                    task_id: recurringTaskId,
                    affected_task_ids: [recurringTaskId],
                    resolution: 'created',
                    receipt_replayed: true,
                    applied_revision: 5,
                    current_series_revision: 5,
                    current_task_revision: 1,
                    current_outcome: 'pending',
                    refresh_required: true,
                },
                error: null,
            });
            mockCoherentReadOnce([canonicalTask], 'user-1', canonicalMetadata);

            const result = await store.retryRecurringOccurrenceMaterialization(
                recurringSeriesId,
                recurringRuleId,
                projection.slotIndex,
            );
            const calls = rpc.mock.calls.filter(([name]) => name === 'ensure_recurring_occurrence');
            expect(calls).toHaveLength(2);
            expect(calls[1]?.[1]).toEqual(calls[0]?.[1]);
            expect(result).toMatchObject({ taskId: recurringTaskId, actionable: true });
        } finally {
            vi.useRealTimers();
        }
    });

    it('retains a completed receipt when the working set omits its required task body', async () => {
        await authenticateApiOnly();
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-12-09T12:00:00Z'));
        try {
            const date = getLocalDateString(new Date());
            const rule = {
                ...recurringRule,
                version_no: 2,
                anchor_date: date,
                generation_from: `${date}T00:00:00Z`,
            };
            const metadata = {
                series: [{ ...recurringSeries, generation_revision: 4 }],
                rules: [rule],
            };
            mockCoherentReadOnce([], 'user-1', metadata);
            await store.refreshTasks();
            const evaluation = store.fixedOccurrenceProjections();
            if (evaluation?.status !== 'complete') throw new Error('Expected a valid projection');
            const projection = evaluation.projections[0];

            mockCoherentReadOnce([], 'user-1', metadata);
            rpc.mockResolvedValueOnce({
                data: {
                    operation: 'ensure',
                    series_id: recurringSeriesId,
                    rule_id: recurringRuleId,
                    slot_index: projection.slotIndex,
                    task_id: recurringTaskId,
                    affected_task_ids: [recurringTaskId],
                    resolution: 'existing_slot',
                    receipt_replayed: false,
                    applied_revision: 4,
                    current_series_revision: 4,
                    current_task_revision: 2,
                    current_outcome: 'completed',
                    refresh_required: true,
                },
                error: null,
            });
            mockCoherentReadOnce([], 'user-1', metadata);
            mockCoherentReadOnce([], 'user-1', metadata);

            await expect(store.materializeRecurringOccurrence(projection)).rejects.toThrow(
                'The materialization receipt did not match the coherent task and slot snapshot.',
            );
            await expect(store.materializeRecurringOccurrence(projection)).rejects.toThrow(
                'An unresolved recurring operation exists; retry it explicitly first.',
            );
            expect(rpc.mock.calls.filter(([name]) => name === 'ensure_recurring_occurrence')).toHaveLength(1);
        } finally {
            vi.useRealTimers();
        }
    });

    it('retries an uncertain materialization with the original slot request after its projection disappears', async () => {
        await authenticateApiOnly();
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-12-08T12:00:00Z'));
        try {
            const date = getLocalDateString(new Date());
            const rule = {
                ...recurringRule,
                version_no: 2,
                anchor_date: date,
                generation_from: `${date}T00:00:00Z`,
            };
            const activeMetadata = {
                series: [{ ...recurringSeries, generation_revision: 4 }],
                rules: [rule],
            };
            mockCoherentReadOnce([], 'user-1', activeMetadata);
            await store.refreshTasks();
            const evaluation = store.fixedOccurrenceProjections();
            if (evaluation?.status !== 'complete') throw new Error('Expected a valid projection');
            const projection = evaluation.projections[0];

            mockCoherentReadOnce([], 'user-1', activeMetadata);
            rpc.mockRejectedValueOnce(new Error('Connection closed after dispatch'));
            mockCoherentReadOnce([], 'user-1', activeMetadata);
            await expect(store.materializeRecurringOccurrence(projection)).rejects.toThrow(
                'Connection closed after dispatch',
            );
            const originalCall = rpc.mock.calls.find(
                ([name]) => name === 'ensure_recurring_occurrence',
            );
            expect(originalCall?.[1]).toMatchObject({
                p_series_id: recurringSeriesId,
                p_rule_id: recurringRuleId,
                p_slot_index: projection.slotIndex,
                p_expected_series_revision: 4,
            });

            const completedOccurrence = {
                ...recurringTask('completed', 2),
                planned_date: projection.originalScheduledDate,
                original_scheduled_date: projection.originalScheduledDate,
                recurrence_calendar_anchor_date: projection.originalScheduledDate,
            } as Task;
            const completedMetadata = {
                series: [
                    {
                        ...recurringSeries,
                        state: 'paused',
                        generation_revision: 5,
                    },
                ],
                rules: [rule],
                slots: [
                    {
                        task_id: recurringTaskId,
                        series_id: recurringSeriesId,
                        rule_id: recurringRuleId,
                        recurrence_index: projection.slotIndex,
                        outcome: 'completed',
                        recurrence_advanced_at: null,
                        original_scheduled_date: projection.originalScheduledDate,
                    },
                ],
            };
            mockCoherentReadOnce([completedOccurrence], 'user-1', completedMetadata);
            await store.refreshTasks();
            expect(store.fixedOccurrenceProjections()).toMatchObject({
                status: 'complete',
                projections: [],
            });

            mockCoherentReadOnce([completedOccurrence], 'user-1', completedMetadata);
            rpc.mockResolvedValueOnce({
                data: {
                    operation: 'ensure',
                    series_id: recurringSeriesId,
                    rule_id: recurringRuleId,
                    slot_index: projection.slotIndex,
                    task_id: recurringTaskId,
                    affected_task_ids: [recurringTaskId],
                    resolution: 'created',
                    receipt_replayed: true,
                    applied_revision: 5,
                    current_series_revision: 5,
                    current_task_revision: 2,
                    current_outcome: 'completed',
                    refresh_required: true,
                },
                error: null,
            });
            mockCoherentReadOnce([completedOccurrence], 'user-1', completedMetadata);

            const result = await store.retryRecurringOccurrenceMaterialization(
                recurringSeriesId,
                recurringRuleId,
                projection.slotIndex,
            );
            const calls = rpc.mock.calls.filter(([name]) => name === 'ensure_recurring_occurrence');
            expect(calls).toHaveLength(2);
            expect(calls[1]?.[1]).toEqual(calls[0]?.[1]);
            expect(result).toMatchObject({
                taskId: recurringTaskId,
                actionable: false,
                published: true,
            });
            expect(store.tasks()).toMatchObject([
                {
                    id: recurringTaskId,
                    recurrence_outcome: 'completed',
                    recurrence_index: projection.slotIndex,
                },
            ]);
        } finally {
            vi.useRealTimers();
        }
    });

    it('retains an acknowledged request across failed publication and an independent refresh', async () => {
        await authenticateApiOnly();
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-12-08T12:00:00Z'));
        try {
            const date = getLocalDateString(new Date());
            const rule = {
                ...recurringRule,
                version_no: 2,
                anchor_date: date,
                generation_from: `${date}T00:00:00Z`,
            };
            const metadata = {
                series: [{ ...recurringSeries, generation_revision: 4 }],
                rules: [rule],
            };
            mockCoherentReadOnce([], 'user-1', metadata);
            await store.refreshTasks();
            const evaluation = store.fixedOccurrenceProjections();
            if (evaluation?.status !== 'complete') throw new Error('Expected a valid projection');
            const projection = evaluation.projections[0];
            const persisted = {
                ...recurringTask('pending'),
                planned_date: date,
                original_scheduled_date: date,
                recurrence_calendar_anchor_date: date,
            };
            const publishedMetadata = {
                series: [{ ...recurringSeries, generation_revision: 5 }],
                rules: [rule],
                slots: [
                    {
                        task_id: recurringTaskId,
                        series_id: recurringSeriesId,
                        rule_id: recurringRuleId,
                        recurrence_index: projection.slotIndex,
                        outcome: 'pending',
                        recurrence_advanced_at: null,
                        original_scheduled_date: date,
                    },
                ],
            };

            mockCoherentReadOnce([], 'user-1', metadata);
            rpc.mockResolvedValueOnce({
                data: {
                    operation: 'ensure',
                    series_id: recurringSeriesId,
                    rule_id: recurringRuleId,
                    slot_index: projection.slotIndex,
                    task_id: recurringTaskId,
                    affected_task_ids: [recurringTaskId],
                    resolution: 'created',
                    receipt_replayed: false,
                    applied_revision: 5,
                    current_series_revision: 5,
                    current_task_revision: 1,
                    current_outcome: 'pending',
                    refresh_required: true,
                },
                error: null,
            });
            mockCoherentReadErrorOnce(new Error('Post-receipt snapshot failed'));
            mockCoherentReadErrorOnce(new Error('Recovery snapshot failed'));

            await expect(store.materializeRecurringOccurrence(projection)).rejects.toThrow();
            const originalCall = rpc.mock.calls.find(
                ([name]) => name === 'ensure_recurring_occurrence',
            );

            mockCoherentReadOnce([persisted], 'user-1', publishedMetadata);
            await store.refreshTasks();
            mockCoherentReadOnce([persisted], 'user-1', publishedMetadata);
            rpc.mockResolvedValueOnce({
                data: {
                    operation: 'ensure',
                    series_id: recurringSeriesId,
                    rule_id: recurringRuleId,
                    slot_index: projection.slotIndex,
                    task_id: recurringTaskId,
                    affected_task_ids: [recurringTaskId],
                    resolution: 'created',
                    receipt_replayed: true,
                    applied_revision: 5,
                    current_series_revision: 5,
                    current_task_revision: 1,
                    current_outcome: 'pending',
                    refresh_required: true,
                },
                error: null,
            });
            mockCoherentReadOnce([persisted], 'user-1', publishedMetadata);

            const retried = await store.retryRecurringOccurrenceMaterialization(
                recurringSeriesId,
                recurringRuleId,
                projection.slotIndex,
            );
            const calls = rpc.mock.calls.filter(([name]) => name === 'ensure_recurring_occurrence');
            expect(calls).toHaveLength(2);
            expect(calls[1]?.[1]).toEqual(calls[0]?.[1]);
            expect(originalCall?.[1]).toEqual(calls[1]?.[1]);
            expect(retried).toMatchObject({
                taskId: recurringTaskId,
                published: true,
                actionable: true,
            });
        } finally {
            vi.useRealTimers();
        }
    });

    it('coalesces duplicate slot intentions and shares the series guard with lifecycle operations', async () => {
        await authenticateApiOnly();
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-12-08T12:00:00Z'));
        try {
            const date = getLocalDateString(new Date());
            const rule = {
                ...recurringRule,
                version_no: 2,
                anchor_date: date,
                generation_from: `${date}T00:00:00Z`,
            };
            const series = { ...recurringSeries, generation_revision: 4 };
            const metadata = { series: [series], rules: [rule] };
            mockCoherentReadOnce([], 'user-1', metadata);
            await store.refreshTasks();
            const evaluation = store.fixedOccurrenceProjections();
            if (evaluation?.status !== 'complete') throw new Error('Expected a valid projection');
            const projection = evaluation.projections[0];

            const preflight = pendingRpc();
            const rpcReceipt = pendingRpc();
            const first = store.materializeRecurringOccurrence(projection);
            await preflight.started;
            const duplicate = store.materializeRecurringOccurrence(projection);
            await expect(store.pauseRecurringSeries(recurringSeriesId)).rejects.toThrow(
                'Another recurring operation for this series is in progress.',
            );
            expect(store.mutating()).toBe(true);

            preflight.request.resolve({
                data: coherentResponse([], 'user-1', metadata),
                error: null,
            });
            await rpcReceipt.started;
            const persisted = {
                ...recurringTask('pending'),
                planned_date: date,
                original_scheduled_date: date,
                recurrence_calendar_anchor_date: date,
            };
            mockCoherentReadOnce([persisted], 'user-1', {
                series: [{ ...series, generation_revision: 5 }],
                rules: [rule],
                slots: [
                    {
                        task_id: recurringTaskId,
                        series_id: recurringSeriesId,
                        rule_id: recurringRuleId,
                        recurrence_index: projection.slotIndex,
                        outcome: 'pending',
                        recurrence_advanced_at: null,
                        original_scheduled_date: date,
                    },
                ],
            });
            rpcReceipt.request.resolve({
                data: {
                    operation: 'ensure',
                    series_id: recurringSeriesId,
                    rule_id: recurringRuleId,
                    slot_index: projection.slotIndex,
                    task_id: recurringTaskId,
                    affected_task_ids: [recurringTaskId],
                    resolution: 'created',
                    receipt_replayed: false,
                    applied_revision: 5,
                    current_series_revision: 5,
                    current_task_revision: 1,
                    current_outcome: 'pending',
                    refresh_required: true,
                },
                error: null,
            });

            await Promise.all([first, duplicate]);
            expect(
                rpc.mock.calls.filter(([name]) => name === 'ensure_recurring_occurrence'),
            ).toHaveLength(1);
            expect(store.tasks().map(({ id }) => id)).toEqual([recurringTaskId]);
            expect(store.mutating()).toBe(false);
        } finally {
            vi.useRealTimers();
        }
    });

    it('rejects a stale projection when the preflight snapshot already contains its slot', async () => {
        await authenticateApiOnly();
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-12-08T12:00:00Z'));
        try {
            const date = getLocalDateString(new Date());
            const rule = {
                ...recurringRule,
                version_no: 2,
                anchor_date: date,
                generation_from: `${date}T00:00:00Z`,
            };
            const metadata = {
                series: [{ ...recurringSeries, generation_revision: 4 }],
                rules: [rule],
            };
            mockCoherentReadOnce([], 'user-1', metadata);
            await store.refreshTasks();
            const evaluation = store.fixedOccurrenceProjections();
            if (evaluation?.status !== 'complete') throw new Error('Expected a valid projection');
            const projection = evaluation.projections[0];
            const existing = {
                ...recurringTask('pending'),
                planned_date: date,
                original_scheduled_date: date,
                recurrence_calendar_anchor_date: date,
            };
            mockCoherentReadOnce([existing], 'user-1', {
                series: [{ ...recurringSeries, generation_revision: 5 }],
                rules: [rule],
                slots: [
                    {
                        task_id: recurringTaskId,
                        series_id: recurringSeriesId,
                        rule_id: recurringRuleId,
                        recurrence_index: projection.slotIndex,
                        outcome: 'pending',
                        recurrence_advanced_at: null,
                        original_scheduled_date: date,
                    },
                ],
            });

            await expect(store.materializeRecurringOccurrence(projection)).rejects.toThrow(
                'This recurring projection is stale or no longer eligible.',
            );
            expect(rpc.mock.calls.some(([name]) => name === 'ensure_recurring_occurrence')).toBe(
                false,
            );
            expect(store.tasks().map(({ id }) => id)).toEqual([recurringTaskId]);
        } finally {
            vi.useRealTimers();
        }
    });

    it('keeps materialization disabled by default and outside API-only synchronization', async () => {
        await authenticateForCreation();
        const projection = {
            kind: 'projection',
            seriesId: recurringSeriesId,
            ruleVersionId: recurringRuleId,
            slotIndex: 0,
            slotKey: JSON.stringify([recurringSeriesId, recurringRuleId, 0]),
        } as never;
        await expect(store.materializeRecurringOccurrence(projection)).rejects.toThrow(
            'Recurring occurrence materialization is disabled.',
        );
        const config = TestBed.inject(TASK_SYNC_CONFIG);
        config.recurrenceReadEnabled = true;
        await expect(store.materializeRecurringOccurrence(projection)).rejects.toThrow(
            'Recurring occurrence materialization requires API-only synchronization.',
        );
        expect(rpc.mock.calls.some(([name]) => name === 'ensure_recurring_occurrence')).toBe(false);
    });

    it('does not publish a late materialization receipt after logout', async () => {
        await authenticateApiOnly();
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-12-08T12:00:00Z'));
        try {
            const date = getLocalDateString(new Date());
            const rule = {
                ...recurringRule,
                version_no: 2,
                anchor_date: date,
                generation_from: `${date}T00:00:00Z`,
            };
            const metadata = {
                series: [{ ...recurringSeries, generation_revision: 4 }],
                rules: [rule],
            };
            mockCoherentReadOnce([], 'user-1', metadata);
            await store.refreshTasks();
            const evaluation = store.fixedOccurrenceProjections();
            if (evaluation?.status !== 'complete') throw new Error('Expected a valid projection');
            const projection = evaluation.projections[0];
            const preflight = pendingRpc();
            const lateReceipt = pendingRpc();
            const materializing = store.materializeRecurringOccurrence(projection);
            await preflight.started;
            preflight.request.resolve({
                data: coherentResponse([], 'user-1', metadata),
                error: null,
            });
            await lateReceipt.started;

            userId.set(null);
            TestBed.tick();
            lateReceipt.request.resolve({
                data: {
                    operation: 'ensure',
                    series_id: recurringSeriesId,
                    rule_id: recurringRuleId,
                    slot_index: projection.slotIndex,
                    task_id: recurringTaskId,
                    affected_task_ids: [recurringTaskId],
                    resolution: 'created',
                    receipt_replayed: false,
                    applied_revision: 5,
                    current_series_revision: 5,
                    current_task_revision: 1,
                    current_outcome: 'pending',
                    refresh_required: true,
                },
                error: null,
            });

            await expect(materializing).rejects.toThrow('Mutation cancelled: session changed');
            expect(store.tasks()).toEqual([]);
            expect(store.recurrenceServerSnapshot()).toBeNull();
            expect(store.mutating()).toBe(false);
        } finally {
            vi.useRealTimers();
        }
    });
});
