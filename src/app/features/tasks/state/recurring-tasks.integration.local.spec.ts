/** Opt-in, real Auth/TasksStore/PostgREST acceptance against the owned local harness only. */
import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it } from 'vitest';
import { createClient } from '@supabase/supabase-js';

import { TasksStore } from './tasks.store';
import { TASK_SYNC_CONFIG } from './task-sync.config';
import { AuthStore } from '@/shared/supabase/auth.store';
import { SUPABASE_CLIENT } from '@/shared/supabase/supabase.client';
import type { Task } from '@/features/tasks/models/tasks.model';
import type { ProjectedOccurrence } from '@/features/tasks/recurrence/recurrence-read.model';
import type { IsoWeekday } from '@/features/tasks/recurrence/recurrence-date.model';
import type {
    CompletionRecurringTaskConversionRule,
    FixedRecurringTaskConversionRule,
} from '@/features/tasks/recurrence/recurrence-conversion.model';
import { getLocalDateString } from '@/shared/utils/date.util';

interface LocalAcceptanceEnvironment {
    readonly url: string;
    readonly key: string;
    readonly email: string;
    readonly password: string;
    readonly secondEmail: string;
    readonly secondPassword: string;
    readonly project: string;
}

interface LocalAcceptanceApi {
    from(table: 'tasks'): {
        delete(): { eq(column: 'user_id', value: string): PromiseLike<{ error: unknown }> };
        insert(values: readonly { user_id: string; title: string }[]): PromiseLike<{ error: unknown }>;
        select(columns: 'id'): {
            eq(column: 'user_id', value: string): PromiseLike<{ data: unknown[] | null; error: unknown }>;
        };
    };
    rpc(
        functionName: 'read_recurring_task_working_set',
        args: {
            p_projection_from: string;
            p_projection_through: string;
            p_management_after: string | null;
            p_management_limit: number;
        },
    ): PromiseLike<{ data: unknown; error: unknown }>;
}

interface LocalMaterializationApi {
    rpc(
        functionName: 'ensure_recurring_occurrence',
        args: {
            p_series_id: string;
            p_rule_id: string;
            p_slot_index: number;
            p_request_id: string;
            p_expected_series_revision: number;
        },
    ): PromiseLike<{ data: unknown; error: unknown }>;
}

const raw = (globalThis as unknown as { process?: { env?: Record<string, string> } }).process?.env?.[
    'LITS_RECURRING_ACCEPTANCE_LOCAL'
];
const local = raw ? (JSON.parse(raw) as LocalAcceptanceEnvironment) : null;

describe.runIf(local)('real local recurrence TasksStore acceptance', () => {
    let client: ReturnType<typeof createClient> | null = null;

    afterEach(async () => {
        TestBed.resetTestingModule();
        if (client) await client.removeAllChannels();
        client = null;
    });

    it('runs authenticated CRUD, recurrence lifecycle, snapshots, retries, projections, and account isolation', async () => {
        if (!local) throw new Error('This test must be launched by the owned local acceptance harness.');
        expect(new URL(local.url).hostname).toBe('127.0.0.1');
        expect(local.project).toMatch(/^lits-recurrence-[a-f0-9]{8}$/);

        let loseNextSkipResponse = false;
        let lostResponseCount = 0;
        client = createClient(local.url, local.key, {
            auth: {
                persistSession: false,
                autoRefreshToken: false,
                detectSessionInUrl: false,
                storageKey: `lits-recurring-local-${crypto.randomUUID()}`,
            },
            global: {
                fetch: async (input, init) => {
                    const response = await fetch(input, init);
                    if (
                        loseNextSkipResponse &&
                        String(input).includes('/rpc/skip_recurring_occurrence')
                    ) {
                        loseNextSkipResponse = false;
                        lostResponseCount++;
                        throw new TypeError('Simulated response loss after local database commit');
                    }
                    return response;
                },
            },
        });
        const api = client as unknown as LocalAcceptanceApi;

        TestBed.configureTestingModule({
            providers: [
                TasksStore,
                AuthStore,
                { provide: SUPABASE_CLIENT, useValue: client },
                {
                    provide: TASK_SYNC_CONFIG,
                    useValue: {
                        mode: 'api-only',
                        recurrenceReadEnabled: true,
                        safetyRefreshMs: 120_000,
                    },
                },
            ],
        });
        const auth = TestBed.inject(AuthStore);
        const store = TestBed.inject(TasksStore);
        expect(TestBed.inject(TASK_SYNC_CONFIG)).toMatchObject({
            mode: 'api-only',
            recurrenceReadEnabled: true,
        });

        const anonymous = createClient(local.url, local.key, {
            auth: {
                persistSession: false,
                autoRefreshToken: false,
                detectSessionInUrl: false,
                storageKey: `lits-recurring-anonymous-${crypto.randomUUID()}`,
            },
        });
        const anonymousRead = await (anonymous as unknown as LocalAcceptanceApi).rpc(
            'read_recurring_task_working_set',
            {
                p_projection_from: getLocalDateString(),
                p_projection_through: addDays(getLocalDateString(), 89),
                p_management_after: null,
                p_management_limit: 50,
            },
        );
        expect(anonymousRead.error).toBeTruthy();
        await anonymous.auth.signOut();

        await auth.signIn(local.email, local.password);
        const accountA = auth.userId();
        expect(accountA).toBeTruthy();
        await waitForSnapshot(accountA!);

        const tomorrow = addDays(getLocalDateString(), 1);
        const fixedRule = (anchorDate: string, dateField: 'planned_date' | 'due_date' = 'planned_date', unfinishedPolicy: 'replace' | 'keep' = 'replace'): FixedRecurringTaskConversionRule => ({
            mode: 'fixed',
            frequency: 'day',
            interval: 1,
            anchorDate,
            dateField,
            timeZone: 'America/New_York',
            unfinishedPolicy,
        });
        const completionRule: CompletionRecurringTaskConversionRule = {
            mode: 'after_completion',
            frequency: 'day',
            interval: 1,
            anchorDate: tomorrow,
            dateField: 'planned_date',
            timeZone: 'America/New_York',
        };
        const add = async (title: string, plannedDate: string | null = tomorrow): Promise<Task> => {
            await store.addTask({ title, description: null, projectId: null, plannedDate });
            const created = store.tasks().find(task => task.title === title);
            expect(created).toBeTruthy();
            return created!;
        };
        const recurringTask = (id: string): Task => {
            const task = store.tasks().find(candidate => candidate.id === id);
            expect(task).toBeTruthy();
            return task!;
        };
        const projected = (seriesId: string, date: string): ProjectedOccurrence => {
            const evaluation = store.fixedOccurrenceProjections();
            const occurrence = evaluation?.status === 'complete'
                ? evaluation.projections.find(item => item.seriesId === seriesId && item.originalScheduledDate === date)
                : undefined;
            expect(occurrence).toBeTruthy();
            return occurrence!;
        };
        const snapshotTask = (id: string) => store.recurrenceServerSnapshot()?.tasks.find(task => task.id === id) as
            | (Task & Record<string, unknown>)
            | undefined;

        // Ordinary task CRUD remains on the established table path with recurrence enabled.
        const ordinary = await add(`Ordinary CRUD ${crypto.randomUUID()}`);
        await store.updateContent(ordinary, { title: `${ordinary.title} edited`, description: '**Saved**' });
        await store.updateDueDate(ordinary, addDays(tomorrow, 5));
        await store.toggleDone(recurringTask(ordinary.id));
        expect(recurringTask(ordinary.id)).toMatchObject({ is_done: true, due_date: addDays(tomorrow, 5) });
        await store.toggleDone(recurringTask(ordinary.id));
        await store.remove(ordinary.id);
        expect(store.tasks().some(task => task.id === ordinary.id)).toBe(false);

        // Conversion preserves existing companion dates; generated Planned slots clear them.
        const fixedSource = await add(`Fixed ${crypto.randomUUID()}`);
        const companionDueDate = addDays(tomorrow, 5);
        await store.updateDueDate(fixedSource, companionDueDate);
        await store.convertTaskToRecurring(fixedSource.id, fixedRule(tomorrow));
        const fixedOccurrence = recurringTask(fixedSource.id);
        const fixedMetadata = snapshotTask(fixedSource.id);
        expect(fixedMetadata?.['recurring_series_id']).toBeTruthy();
        expect(fixedOccurrence.due_date).toBe(companionDueDate);
        const fixedSeriesId = String(fixedMetadata?.['recurring_series_id']);
        const fixedSeries = store.recurrenceServerSnapshot()?.series.find(series => series.id === fixedSeriesId);
        expect(fixedSeries).toBeTruthy();
        const firstFutureDate = addDays(tomorrow, 1);

        const firstProjection = projected(fixedSeriesId, firstFutureDate);
        const [materializedA, materializedB] = await Promise.all([
            store.materializeRecurringOccurrence(firstProjection),
            store.materializeRecurringOccurrence(firstProjection),
        ]);
        expect(materializedA.taskId).toBe(materializedB.taskId);
        const generated = recurringTask(materializedA.taskId);
        expect(generated).toMatchObject({ planned_date: firstFutureDate, due_date: null });
        expect(store.recurrenceServerSnapshot()?.materializedSlots.filter(slot => slot.slotKey === firstProjection.slotKey)).toHaveLength(1);
        await expect(
            store.updatePlannedDate(generated, addDays(tomorrow, 4)),
        ).rejects.toThrow(/confirm that it should remain outstanding/i);
        await store.confirmRecurringOccurrenceKeep(generated.id, 'planned_date', addDays(tomorrow, 4));
        expect(snapshotTask(generated.id)).toMatchObject({
            planned_date: addDays(tomorrow, 4),
            original_scheduled_date: firstFutureDate,
            keep_outstanding_override: true,
            due_date: null,
        });

        // An uncertain committed Skip is recovered only through explicit receipt-first retry.
        const skipSource = await add(`Uncertain skip ${crypto.randomUUID()}`);
        await store.convertTaskToRecurring(skipSource.id, fixedRule(tomorrow));
        const skipSeriesId = String(snapshotTask(skipSource.id)?.['recurring_series_id']);
        const skipProjection = projected(skipSeriesId, addDays(tomorrow, 1));
        const skipCreated = await store.materializeRecurringOccurrence(skipProjection);
        loseNextSkipResponse = true;
        await expect(store.skipRecurringOccurrence(skipCreated.taskId)).rejects.toThrow();
        expect(lostResponseCount).toBe(1);
        expect(
            store.pendingRecurringTaskRecoveries().some(
                item => item.kind === 'task' && item.taskId === skipCreated.taskId,
            ),
        ).toBe(true);
        await store.retryRecurringOccurrenceOutcome(skipCreated.taskId);
        expect(snapshotTask(skipCreated.taskId)).toBeUndefined();
        expect(store.recurrenceServerSnapshot()?.materializedSlots.find(slot => slot.slotKey === skipProjection.slotKey)?.outcome).toBe('skipped');

        // Independent authenticated clients race for one slot; the database returns one canonical task.
        const raceSource = await add(`Concurrent materialization ${crypto.randomUUID()}`);
        await store.convertTaskToRecurring(raceSource.id, fixedRule(tomorrow));
        const raceSeriesId = String(snapshotTask(raceSource.id)?.['recurring_series_id']);
        const raceProjection = projected(raceSeriesId, addDays(tomorrow, 1));
        const raceSeries = store.recurrenceServerSnapshot()?.series.find(series => series.id === raceSeriesId);
        expect(raceSeries).toBeTruthy();
        const peer = createClient(local.url, local.key, {
            auth: {
                persistSession: false,
                autoRefreshToken: false,
                detectSessionInUrl: false,
                storageKey: `lits-recurring-peer-${crypto.randomUUID()}`,
            },
        });
        const peerLogin = await peer.auth.signInWithPassword({ email: local.email, password: local.password });
        expect(peerLogin.error).toBeNull();
        const firstMaterializer = client as unknown as LocalMaterializationApi;
        const secondMaterializer = peer as unknown as LocalMaterializationApi;
        const raceArguments = () => ({
            p_series_id: raceProjection.seriesId,
            p_rule_id: raceProjection.ruleVersionId,
            p_slot_index: raceProjection.slotIndex,
            p_request_id: crypto.randomUUID(),
            p_expected_series_revision: raceSeries!.generation_revision,
        });
        const raced = await Promise.all([
            firstMaterializer.rpc('ensure_recurring_occurrence', raceArguments()),
            secondMaterializer.rpc('ensure_recurring_occurrence', raceArguments()),
        ]);
        expect(raced[0].error).toBeNull();
        expect(raced[1].error).toBeNull();
        const canonicalTaskA = (raced[0].data as { task_id: string }).task_id;
        const canonicalTaskB = (raced[1].data as { task_id: string }).task_id;
        expect(canonicalTaskA).toBe(canonicalTaskB);
        await peer.auth.signOut();
        await peer.removeAllChannels();
        expect(await store.refreshTasks()).toBe(true);
        expect(store.recurrenceServerSnapshot()?.materializedSlots.filter(slot => slot.slotKey === raceProjection.slotKey)).toHaveLength(1);

        // Completion, Restore, recurrence rule revision, Pause, management, and Resume.
        await store.completeRecurringOccurrence(generated.id);
        expect(snapshotTask(generated.id)?.['recurrence_outcome']).toBe('completed');
        await store.toggleDone(recurringTask(generated.id));
        expect(snapshotTask(generated.id)?.['recurrence_outcome']).toBe('pending');
        await store.reviseFixedRecurringRule(
            fixedSeriesId,
            addDays(tomorrow, 8),
            fixedRule(addDays(tomorrow, 8)),
        );
        await store.pauseRecurringSeries(fixedSeriesId);
        expect(store.recurrenceServerSnapshot()?.series.find(series => series.id === fixedSeriesId)?.state).toBe('paused');
        await store.refreshRecurringManagementPage(null);
        expect(store.recurrenceServerSnapshot()?.managementPage.series.some(series => series.id === fixedSeriesId)).toBe(true);
        await store.resumeFixedRecurringSeries(
            fixedSeriesId,
            addDays(tomorrow, 10),
            fixedRule(addDays(tomorrow, 10)),
        );
        expect(store.recurrenceServerSnapshot()?.series.find(series => series.id === fixedSeriesId)?.state).toBe('active');

        // A multi-weekday, every-other-week Due rule creates Due-only occurrences.
        const firstDueDate = tomorrow;
        const secondDueDate = addDays(tomorrow, 1);
        const firstDueWeekday = (new Date(`${firstDueDate}T12:00:00`).getDay() || 7) as IsoWeekday;
        const secondDueWeekday = (new Date(`${secondDueDate}T12:00:00`).getDay() || 7) as IsoWeekday;
        const dueSource = await add(`Due weekdays ${crypto.randomUUID()}`, null);
        await store.updateDueDate(dueSource, firstDueDate);
        await store.convertTaskToRecurring(dueSource.id, {
            ...fixedRule(firstDueDate, 'due_date', 'keep'),
            frequency: 'week',
            interval: 2,
            weekdays: [firstDueWeekday, secondDueWeekday] as const,
        });
        const dueSeriesId = String(snapshotTask(dueSource.id)?.['recurring_series_id']);
        expect(recurringTask(dueSource.id)).toMatchObject({ planned_date: null, due_date: firstDueDate });
        const dueProjection = projected(dueSeriesId, secondDueDate);
        const dueMaterialization = await store.materializeRecurringOccurrence(dueProjection);
        expect(recurringTask(dueMaterialization.taskId)).toMatchObject({
            planned_date: null,
            due_date: secondDueDate,
        });
        await store.skipRecurringOccurrence(dueMaterialization.taskId);
        await store.skipRecurringOccurrence(dueSource.id);
        expect(store.tasks().some(task => task.id === dueSource.id || task.id === dueMaterialization.taskId)).toBe(false);
        await store.pauseRecurringSeries(dueSeriesId);
        await store.refreshRecurringManagementPage(null);
        expect(store.recurrenceServerSnapshot()?.managementPage.series.some(series => series.id === dueSeriesId)).toBe(true);

        // Completion-based Complete advances to a successor; Skip also advances and Restore does not rewind.
        const completionSource = await add(`Completion ${crypto.randomUUID()}`);
        await store.convertTaskToRecurring(completionSource.id, completionRule);
        const completionSeriesId = String(snapshotTask(completionSource.id)?.['recurring_series_id']);
        await store.completeRecurringOccurrence(completionSource.id);
        const completedSource = snapshotTask(completionSource.id);
        const completionSuccessorId = String(store.recurrenceServerSnapshot()?.series.find(series => series.id === completionSeriesId)?.advancing_task_id);
        expect(completionSuccessorId).not.toBe(completionSource.id);
        expect(store.tasks().some(task => task.id === completionSuccessorId)).toBe(true);
        await store.toggleDone(recurringTask(completionSource.id));
        expect(snapshotTask(completionSource.id)?.['recurrence_advanced_at']).toBe(
            completedSource?.['recurrence_advanced_at'],
        );
        await store.skipRecurringOccurrence(completionSuccessorId);
        const nextHeadId = store.recurrenceServerSnapshot()?.series.find(series => series.id === completionSeriesId)?.advancing_task_id;
        expect(nextHeadId).toBeTruthy();
        expect(nextHeadId).not.toBe(completionSuccessorId);

        await store.pauseRecurringSeries(completionSeriesId);
        const retainedHeadId = store.recurrenceServerSnapshot()?.series.find(series => series.id === completionSeriesId)?.advancing_task_id;
        expect(retainedHeadId).toBeTruthy();
        await store.resumeCompletionRecurringSeries(completionSeriesId, {
            kind: 'retain_head',
            expectedHeadId: retainedHeadId!,
            rule: completionRule,
        });
        await store.reviseCompletionRecurringRule(completionSeriesId, {
            ...completionRule,
            interval: 2,
        });

        // A paused, completed head can leave a legitimate headless series that resumes with an explicit restart.
        const headlessSource = await add(`Headless ${crypto.randomUUID()}`);
        await store.convertTaskToRecurring(headlessSource.id, completionRule);
        const headlessSeriesId = String(snapshotTask(headlessSource.id)?.['recurring_series_id']);
        await store.pauseRecurringSeries(headlessSeriesId);
        await store.completeRecurringOccurrence(headlessSource.id);
        expect(store.recurrenceServerSnapshot()?.series.find(series => series.id === headlessSeriesId)?.advancing_task_id).toBeNull();
        await store.resumeCompletionRecurringSeries(headlessSeriesId, {
            kind: 'restart_headless',
            restartDate: addDays(tomorrow, 3),
            rule: completionRule,
        });
        expect(store.recurrenceServerSnapshot()?.series.find(series => series.id === headlessSeriesId)?.state).toBe('active');
        await store.endRecurringSeries(headlessSeriesId);
        expect(store.recurrenceServerSnapshot()?.series.find(series => series.id === headlessSeriesId)?.state).toBe('ended');

        // Retain nontrivial archived history without projecting outside the UI horizon.
        for (let index = 0; index < 25; index++) {
            const historySource = await add(`Archived history ${index} ${crypto.randomUUID()}`);
            await store.convertTaskToRecurring(historySource.id, fixedRule(tomorrow));
            await store.skipRecurringOccurrence(historySource.id);
        }
        const multiSeriesStarted = performance.now();
        const multiSeriesResponse = await api.rpc('read_recurring_task_working_set', {
            p_projection_from: getLocalDateString(),
            p_projection_through: addDays(getLocalDateString(), 89),
            p_management_after: null,
            p_management_limit: 50,
        });
        expect(multiSeriesResponse.error).toBeNull();
        if (multiSeriesResponse.error) throw new Error('Multi-series working-set read failed.');
        const multiSeriesBytes = new TextEncoder().encode(JSON.stringify(multiSeriesResponse.data)).length;
        const multiSeriesData = multiSeriesResponse.data as {
            series_count: number;
            rule_version_count: number;
            materialized_slot_count: number;
            materialized_slots: { outcome: string }[];
            management_page: { series: unknown[] };
        };
        expect(multiSeriesData.series_count + multiSeriesData.management_page.series.length).toBeGreaterThanOrEqual(4);
        expect(multiSeriesData.rule_version_count).toBeGreaterThanOrEqual(8);
        expect(multiSeriesData.materialized_slot_count).toBeGreaterThanOrEqual(25);
        expect(multiSeriesData.materialized_slots.filter(slot => slot.outcome === 'skipped').length).toBeGreaterThanOrEqual(25);
        console.info(`RECURRENCE_LOCAL_SERIES_METRICS ${JSON.stringify({
            series: multiSeriesData.series_count,
            rules: multiSeriesData.rule_version_count,
            slots: multiSeriesData.materialized_slot_count,
            archivedSkipped: multiSeriesData.materialized_slots.filter(slot => slot.outcome === 'skipped').length,
            managementPageRows: multiSeriesData.management_page.series.length,
            bytes: multiSeriesBytes,
            elapsedMs: Number((performance.now() - multiSeriesStarted).toFixed(2)),
        })}`);

        // New account session replaces the real AuthStore identity and clears A's task/series snapshot.
        await auth.signOut();
        await waitFor(() => expect(store.tasks()).toEqual([]));
        await auth.signIn(local.secondEmail, local.secondPassword);
        const accountB = auth.userId();
        expect(accountB).toBeTruthy();
        expect(accountB).not.toBe(accountA);
        if (!accountB) throw new Error('The second synthetic account did not authenticate.');
        await waitForSnapshot(accountB!);
        expect(store.tasks()).toEqual([]);
        expect(store.recurrenceServerSnapshot()?.series).toEqual([]);
        const crossOwnerRows = await api.from('tasks').select('id').eq('user_id', accountA!);
        expect(crossOwnerRows.error).toBeNull();
        expect(crossOwnerRows.data).toEqual([]);

        // Measure complete authenticated RPC payloads at representative working-set sizes.
        const measurements: { tasks: number; bytes: number; elapsedMs: number }[] = [];
        for (const count of [100, 1_000, 5_000]) {
            const cleared = await api.from('tasks').delete().eq('user_id', accountB);
            expect(cleared.error).toBeNull();
            const rows = Array.from({ length: count }, (_, index) => ({
                user_id: accountB,
                title: `Local working set ${count} ${index}`,
            }));
            for (let offset = 0; offset < rows.length; offset += 250) {
                const inserted = await api.from('tasks').insert(rows.slice(offset, offset + 250));
                expect(inserted.error).toBeNull();
            }
            expect(await store.refreshTasks()).toBe(true);
            expect(store.tasks()).toHaveLength(count);
            const startedAt = performance.now();
            const response = await api.rpc('read_recurring_task_working_set', {
                p_projection_from: getLocalDateString(),
                p_projection_through: addDays(getLocalDateString(), 89),
                p_management_after: null,
                p_management_limit: 50,
            });
            const elapsedMs = Number((performance.now() - startedAt).toFixed(2));
            expect(response.error).toBeNull();
            if (response.error) throw new Error('Authenticated working-set request failed.');
            const body = JSON.stringify(response.data);
            const data = response.data as { complete?: boolean; task_count?: number };
            expect(data.complete).toBe(true);
            expect(data.task_count).toBe(count);
            measurements.push({ tasks: count, bytes: new TextEncoder().encode(body).length, elapsedMs });
        }
        console.info(`RECURRENCE_LOCAL_WORKING_SET_METRICS ${JSON.stringify(measurements)}`);
        const cleared = await api.from('tasks').delete().eq('user_id', accountB);
        expect(cleared.error).toBeNull();
        expect(await store.refreshTasks()).toBe(true);
        expect(store.tasks()).toEqual([]);

        // Bounded response-ceiling probe: 30,000 short synthetic rows remain
        // below the database's 32 MiB hard error threshold without truncation.
        const ceilingProbeRows = Array.from({ length: 30_000 }, (_, index) => ({
            user_id: accountB,
            title: `Resource probe ${index}`,
        }));
        for (let offset = 0; offset < ceilingProbeRows.length; offset += 250) {
            const inserted = await api.from('tasks').insert(ceilingProbeRows.slice(offset, offset + 250));
            expect(inserted.error).toBeNull();
        }
        const ceilingStartedAt = performance.now();
        const ceilingResponse = await api.rpc('read_recurring_task_working_set', {
            p_projection_from: getLocalDateString(),
            p_projection_through: addDays(getLocalDateString(), 89),
            p_management_after: null,
            p_management_limit: 50,
        });
        const ceilingElapsedMs = Number((performance.now() - ceilingStartedAt).toFixed(2));
        expect(ceilingResponse.error).toBeNull();
        if (ceilingResponse.error) throw new Error('Near-ceiling local RPC failed.');
        const ceilingBytes = new TextEncoder().encode(JSON.stringify(ceilingResponse.data)).length;
        expect((ceilingResponse.data as { task_count: number }).task_count).toBe(30_000);
        expect(ceilingBytes).toBeGreaterThan(20 * 1024 * 1024);
        expect(ceilingBytes).toBeLessThan(32 * 1024 * 1024);
        console.info(`RECURRENCE_LOCAL_RESOURCE_METRICS ${JSON.stringify({
            tasks: 30_000,
            completeResponseBytes: ceilingBytes,
            responseCeilingBytes: 33_554_432,
            elapsedMs: ceilingElapsedMs,
        })}`);
        const clearedCeilingProbe = await api.from('tasks').delete().eq('user_id', accountB);
        expect(clearedCeilingProbe.error).toBeNull();
        expect(await store.refreshTasks()).toBe(true);
        expect(store.tasks()).toEqual([]);

        // Cross the measured ceiling with one bounded synthetic workload and
        // require an explicit database error instead of a partial success.
        const overCeilingRows = Array.from({ length: 40_000 }, (_, index) => ({
            user_id: accountB,
            title: `Response ceiling probe ${index}`,
        }));
        for (let offset = 0; offset < overCeilingRows.length; offset += 250) {
            const inserted = await api.from('tasks').insert(overCeilingRows.slice(offset, offset + 250));
            expect(inserted.error).toBeNull();
        }
        const overCeiling = await api.rpc('read_recurring_task_working_set', {
            p_projection_from: getLocalDateString(),
            p_projection_through: addDays(getLocalDateString(), 89),
            p_management_after: null,
            p_management_limit: 50,
        });
        expect((overCeiling.error as { code?: string } | null)?.code).toBe('54000');
        expect(overCeiling.data).toBeNull();
        const clearedOverCeiling = await api.from('tasks').delete().eq('user_id', accountB);
        expect(clearedOverCeiling.error).toBeNull();
        expect(await store.refreshTasks()).toBe(true);
        expect(store.tasks()).toEqual([]);
        console.info('RECURRENCE_LOCAL_RESPONSE_LIMIT_METRICS explicit SQLSTATE 54000 at 40,000 eligible task rows');

        // Daily series exercise the visible projection budget and bounded management page.
        for (let index = 0; index < 51; index++) {
            const task = await add(`Management page series ${index} ${crypto.randomUUID()}`);
            await store.convertTaskToRecurring(task.id, fixedRule(tomorrow));
            const count = index + 1;
            if ([10, 20, 50].includes(count)) {
                expect(store.fixedOccurrenceProjectionStatus()).toBe('ready');
                expect(store.fixedOccurrenceProjections()?.status).toBe('complete');
                expect(store.fixedOccurrenceProjections()?.projections).toHaveLength(count);
            }
        }
        expect(store.fixedOccurrenceProjectionStatus()).toBe('ready');
        expect(store.fixedOccurrenceProjections()?.projections).toHaveLength(51);
        const pageStarted = performance.now();
        const pageOneResponse = await api.rpc('read_recurring_task_working_set', {
            p_projection_from: getLocalDateString(),
            p_projection_through: addDays(getLocalDateString(), 89),
            p_management_after: null,
            p_management_limit: 50,
        });
        expect(pageOneResponse.error).toBeNull();
        if (pageOneResponse.error) throw new Error('Management page measurement failed.');
        const pageOneBody = pageOneResponse.data as {
            management_page: { series: unknown[]; has_more: boolean; next_cursor: string | null };
        };
        expect(pageOneBody.management_page.series).toHaveLength(50);
        expect(pageOneBody.management_page.has_more).toBe(true);
        expect(pageOneBody.management_page.next_cursor).toBeTruthy();
        const pageOneBytes = new TextEncoder().encode(JSON.stringify(pageOneResponse.data)).length;
        const pageTwoResponse = await api.rpc('read_recurring_task_working_set', {
            p_projection_from: getLocalDateString(),
            p_projection_through: addDays(getLocalDateString(), 89),
            p_management_after: pageOneBody.management_page.next_cursor,
            p_management_limit: 50,
        });
        expect(pageTwoResponse.error).toBeNull();
        if (pageTwoResponse.error) throw new Error('Second management page measurement failed.');
        const pageTwo = pageTwoResponse.data as { management_page: { series: unknown[]; has_more: boolean } };
        expect(pageTwo.management_page.series).toHaveLength(1);
        expect(pageTwo.management_page.has_more).toBe(false);
        const pageTwoBytes = new TextEncoder().encode(JSON.stringify(pageTwoResponse.data)).length;
        expect(await store.refreshRecurringManagementPage(null)).toBe(true);
        expect(store.recurrenceServerSnapshot()?.managementPage.series).toHaveLength(50);
        expect(store.recurrenceServerSnapshot()?.managementPage.hasMore).toBe(true);
        expect(store.recurringManagementPageCursor()).toBeNull();
        expect(await store.refreshRecurringManagementPage(pageOneBody.management_page.next_cursor)).toBe(true);
        expect(store.recurrenceServerSnapshot()?.managementPage.series).toHaveLength(1);
        expect(store.recurringManagementPageCursor()).toBe(pageOneBody.management_page.next_cursor);
        console.info(`RECURRENCE_LOCAL_MANAGEMENT_METRICS ${JSON.stringify({
            totalSeries: 51,
            pageSize: 50,
            pageOneBytes,
            pageTwoBytes,
            completePagedTransferBytes: pageOneBytes + pageTwoBytes,
            elapsedMs: Number((performance.now() - pageStarted).toFixed(2)),
        })}`);

        expect(store.tasks().length).toBe(51);
        expect(store.tasks().every(task => task.user_id === accountB)).toBe(true);
        expect(store.recurrenceServerSnapshot()?.ownerId).toBe(accountB);

        await auth.signOut();
        await auth.signIn(local.email, local.password);
        await waitForSnapshot(accountA!);
        expect(store.tasks().some(task => task.user_id !== accountA)).toBe(false);
        expect(store.recurrenceServerSnapshot()?.ownerId).toBe(accountA);
        expect(store.realtimeConnected()).toBe(false);

        async function waitForSnapshot(ownerId: string): Promise<void> {
            await waitFor(() => {
                expect(auth.userId()).toBe(ownerId);
                expect(store.recurrenceServerSnapshot()?.ownerId).toBe(ownerId);
                expect(store.fixedOccurrenceProjectionStatus()).toBe('ready');
            });
        }
        async function waitFor(assertion: () => void): Promise<void> {
            await expect.poll(() => {
                try { assertion(); return true; } catch { return false; }
            }, { timeout: 30_000 }).toBe(true);
        }
    }, 600_000);
});

function addDays(date: string, days: number): string {
    const value = new Date(`${date}T12:00:00`);
    value.setDate(value.getDate() + days);
    return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}`;
}
