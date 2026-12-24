import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ProjectDialogService } from '@/features/projects/services/project-dialog.service';
import { TaskCreateDialogService } from '@/features/tasks/services/task-create-dialog.service';
import { TasksPage } from './tasks.page';
import { signal } from '@angular/core';
import { BreakpointObserver } from '@angular/cdk/layout';
import { BehaviorSubject } from 'rxjs';
import { MOBILE_LAYOUT_QUERY } from '@/shared/utils/mobile-layout';
import { Router, provideRouter } from '@angular/router';
import { By } from '@angular/platform-browser';
import { afterEach, vi } from 'vitest';
import { TasksStore } from '@/features/tasks/state/tasks.store';
import { TASK_SYNC_CONFIG } from '@/features/tasks/state/task-sync.config';
import { ProjectsStore } from '@/features/projects/state/projects.store';
import { AuthStore } from '@/shared/supabase/auth.store';
import { CalendarClockService } from '@/shared/services/calendar-clock.service';
import type { Project } from '@/features/projects/models/project.model';
import type { Task } from '@/features/tasks/models/tasks.model';
import type { TaskPriority } from '@/features/tasks/models/task-priority.model';
import type {
    ProjectedOccurrence,
    RecurrenceAwareWorkingSet,
    RecurringTask,
} from '@/features/tasks/recurrence/recurrence-read.model';
import {
    evaluateFixedOccurrenceProjections,
    type FixedProjectionEvaluation,
} from '@/features/tasks/recurrence/recurrence-projection.util';
import { ConfirmationService } from 'primeng/api';
import { Popover } from 'primeng/popover';
import { TaskSchedulerComponent } from '@/features/tasks/components/task-scheduler/task-scheduler.component';
import { TaskListComponent } from '@/features/tasks/components/task-list/task-list.component';
import { TaskRowComponent } from '@/features/tasks/components/task-row/task-row.component';
import { RecurringRescheduleKeepConfirmationRequiredError } from '@/features/tasks/recurrence/recurrence-reschedule.model';
import { CdkDrag, CdkDropList } from '@angular/cdk/drag-drop';
import type { TaskOrderField } from '@/features/tasks/utils/task-ordering.util';

const task = (id: string, plannedDate: string | null, overrides: Partial<Task> = {}): Task => ({
    id, user_id: 'user-1', title: id, description: null, project_id: null,
    planned_date: plannedDate, due_date: null, due_at: null, is_done: false, completed_at: null,
    status: 'todo', planned_position: 1000, project_position: 1000,
    created_at: '', updated_at: '', ...overrides,
});

describe('TasksPage', () => {
    let component: TasksPage;
    let fixture: ComponentFixture<TasksPage>;

    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllGlobals();
    });
    const viewport = new BehaviorSubject({ matches: false, breakpoints: {} });
    const tasks = signal<Task[]>([]);
    const priorities = signal<readonly TaskPriority[]>([]);
    const prioritiesAvailable = signal(false);
    const prioritiesLoading = signal(false);
    const prioritiesError = signal<string | null>(null);
    const recurrenceServerSnapshot = signal<RecurrenceAwareWorkingSet | null>(null);
    const fixedOccurrenceProjections = signal<FixedProjectionEvaluation | null>(null);
    const fixedOccurrenceProjectionStatus = signal<'disabled' | 'loading' | 'ready' | 'unavailable'>(
        'disabled',
    );
    const projects = signal<Project[]>([]);
    const updatePlannedDate = vi.fn();
    const updateDueDate = vi.fn();
    const updateTaskPosition = vi.fn();
    const updateContent = vi.fn();
    const toggleDone = vi.fn(); const updateProject = vi.fn(); const remove = vi.fn();
    const completeRecurringOccurrence = vi.fn();
    const refreshTasks = vi.fn();
    const refreshRecurringManagementPage = vi.fn();
    const managementCursor = signal<string | null>(null);
    const calendarDay = signal('2026-11-05');
    const loading = signal(false);
    const storeError = signal<string | null>(null);
    const syncError = signal<string | null>(null);
    const mutating = signal(false);
    const userId = signal<string | null>('user-1');
    const sessionGeneration = signal(0);
    const syncConfig = { mode: 'api-only' as const, recurrenceReadEnabled: false, safetyRefreshMs: 120_000 };
    const convertTaskToRecurring = vi.fn();
    const retryRecurringTaskConversion = vi.fn();
    const hasPendingRecurringTaskConversion = vi.fn();
    const skipRecurringOccurrence = vi.fn();
    const pauseRecurringSeries = vi.fn();
    const endRecurringSeries = vi.fn();
    const confirmRecurringOccurrenceKeep = vi.fn();
    const reviseFixedRecurringRule = vi.fn();
    const reviseCompletionRecurringRule = vi.fn();
    const resumeFixedRecurringSeries = vi.fn();
    const resumeCompletionRecurringSeries = vi.fn();
    const pendingRecurringTaskRecoveries = vi.fn().mockReturnValue([]);
    const retryRecurringOccurrenceOutcome = vi.fn();
    const retryRecurringOccurrenceReschedule = vi.fn();
    const materializeRecurringOccurrence = vi.fn();
    const retryRecurringOccurrenceMaterialization = vi.fn();
    const retryRecurringSeriesState = vi.fn();
    const retryRecurringSeriesRuleRevision = vi.fn();
    const retryRecurringSeriesResume = vi.fn();

    beforeEach(async () => {
        vi.stubGlobal(
            'matchMedia',
            vi.fn().mockImplementation((query: string) => ({
                matches: false,
                media: query,
                onchange: null,
                addListener: vi.fn(),
                removeListener: vi.fn(),
                addEventListener: vi.fn(),
                removeEventListener: vi.fn(),
                dispatchEvent: vi.fn(),
            })),
        );
        calendarDay.set('2026-11-05');
        storeError.set(null); syncError.set(null); loading.set(false);
        refreshTasks.mockReset().mockImplementation(async () => { storeError.set(null); });
        managementCursor.set(null);
        refreshRecurringManagementPage.mockReset().mockImplementation(async (cursor: string | null) => {
            managementCursor.set(cursor);
            return true;
        });
        completeRecurringOccurrence.mockReset().mockResolvedValue(undefined);
        for (const operation of [toggleDone, updateProject, remove]) operation.mockReset().mockResolvedValue(undefined);
        viewport.next({ matches: false, breakpoints: {} });
        projects.set([]);
        priorities.set([]);
        prioritiesAvailable.set(false);
        prioritiesLoading.set(false);
        prioritiesError.set(null);
        mutating.set(false);
        userId.set('user-1');
        sessionGeneration.set(0);
        syncConfig.recurrenceReadEnabled = false;
        convertTaskToRecurring.mockReset().mockResolvedValue(undefined);
        retryRecurringTaskConversion.mockReset().mockResolvedValue(undefined);
        hasPendingRecurringTaskConversion.mockReset().mockReturnValue(false);
        for (const operation of [
            skipRecurringOccurrence,
            pauseRecurringSeries,
            endRecurringSeries,
            confirmRecurringOccurrenceKeep,
        ]) operation.mockReset().mockResolvedValue(undefined);
        for (const operation of [reviseFixedRecurringRule, reviseCompletionRecurringRule, resumeFixedRecurringSeries, resumeCompletionRecurringSeries]) {
            operation.mockReset().mockResolvedValue(undefined);
        }
        pendingRecurringTaskRecoveries.mockReset().mockReturnValue([]);
        retryRecurringOccurrenceOutcome.mockReset().mockResolvedValue(undefined);
        retryRecurringOccurrenceReschedule.mockReset().mockResolvedValue(undefined);
        retryRecurringOccurrenceMaterialization.mockReset().mockResolvedValue(undefined);
        retryRecurringSeriesState.mockReset().mockResolvedValue(undefined);
        retryRecurringSeriesRuleRevision.mockReset().mockResolvedValue(undefined);
        retryRecurringSeriesResume.mockReset().mockResolvedValue(undefined);
        tasks.set([
            task('old', '2026-11-01'),
            task('due-only', null, { due_date: '2026-11-02' }),
            task('today', '2026-11-05'),
            task('future', '2026-11-06'),
            task('done', '2026-11-01', { is_done: true }),
            task('unscheduled', null),
            task('also-unscheduled', null),
            task('done-unscheduled', null, { is_done: true }),
        ]);
        recurrenceServerSnapshot.set(null);
        fixedOccurrenceProjections.set(null);
        fixedOccurrenceProjectionStatus.set('disabled');
        updatePlannedDate.mockReset().mockImplementation(async (t: Task, date: string | null) => {
            tasks.update(items => items.map(item => item.id === t.id ? { ...item, planned_date: date } : item));
        });
        updateDueDate.mockReset().mockImplementation(async (t: Task, date: string | null) => {
            tasks.update(items => items.map(item => item.id === t.id ? { ...item, due_date: date } : item));
        });
        updateTaskPosition.mockReset().mockImplementation(async (t: Task, field: TaskOrderField, position: number) => {
            tasks.update(items => items.map(item => item.id === t.id ? { ...item, [field]: position } : item));
        });
        updateContent.mockReset().mockImplementation(async (t: Task, content: { title: string; description: string | null }) => {
            tasks.update(items => items.map(item => item.id === t.id ? { ...item, ...content } : item));
        });
        await TestBed.configureTestingModule({
            imports: [TasksPage],
            providers: [
                TaskCreateDialogService, ProjectDialogService,
                { provide: BreakpointObserver, useValue: {
                    isMatched: () => viewport.value.matches,
                    observe: (query: string) => { expect(query).toBe(MOBILE_LAYOUT_QUERY); return viewport.asObservable(); },
                } },
                provideRouter([]),
                { provide: AuthStore, useValue: { userId, sessionGeneration } },
                { provide: ProjectsStore, useValue: { projects, projectTree: signal([]) } },
                { provide: CalendarClockService, useValue: { today: calendarDay } },
                { provide: TASK_SYNC_CONFIG, useValue: syncConfig },
                { provide: TasksStore, useValue: {
                    tasks, priorities, prioritiesAvailable, prioritiesLoading, prioritiesError,
                    retryTaskPriorities: vi.fn(), setTaskPriority: vi.fn(),
                    updatePlannedDate, updateDueDate, updateTaskPosition, updateContent, toggleDone, updateProject, remove, refreshTasks, refreshRecurringManagementPage, recurringManagementPageCursor: () => managementCursor(), mutating, error: storeError, loading,
                    convertTaskToRecurring, retryRecurringTaskConversion, hasPendingRecurringTaskConversion,
                    skipRecurringOccurrence, pauseRecurringSeries, endRecurringSeries,
                    completeRecurringOccurrence,
                    confirmRecurringOccurrenceKeep,
                    reviseFixedRecurringRule, reviseCompletionRecurringRule,
                    resumeFixedRecurringSeries, resumeCompletionRecurringSeries,
                    pendingRecurringTaskRecoveries,
                    retryRecurringOccurrenceOutcome,
                    retryRecurringOccurrenceReschedule,
                    hasPendingRecurringSeriesResume: vi.fn().mockReturnValue(false),
                    hasPendingRecurringSeriesRuleRevision: vi.fn().mockReturnValue(false),
                    recurrenceServerSnapshot,
                    fixedOccurrenceProjections,
                    fixedOccurrenceProjectionStatus,
                    materializeRecurringOccurrence,
                    retryRecurringOccurrenceMaterialization,
                    retryRecurringSeriesState,
                    retryRecurringSeriesRuleRevision,
                    retryRecurringSeriesResume,
                    pendingRecurringSeriesOperation: vi.fn().mockReturnValue(null),
                    hasPendingRecurringOccurrenceReschedule: vi.fn().mockReturnValue(false),
                    syncError, realtimeConnected: signal(false),
                } },
            ],
        }).compileComponents();

        fixture = TestBed.createComponent(TasksPage);
        component = fixture.componentInstance;
        fixture.componentRef.setInput('view', 'today');
        await fixture.whenStable();
    });

    function expandCompleted() {
        fixture.nativeElement.querySelector('.completed-toggle').click();
        fixture.detectChanges();
    }

    function completedIds() {
        return fixture.debugElement.queryAll(By.css('.completed-subgroup app-task-list'))
            .map(list => list.componentInstance.tasks().map((task: Task) => task.id));
    }

    function setRecurringSnapshot(
        mode: 'fixed' | 'after_completion',
        state: 'active' | 'paused' | 'ended',
    ) {
        const current = {
            ...tasks().find((item) => item.id === 'today')!,
            recurring_series_id: 'series-1',
            recurrence_rule_id: 'rule-1',
            recurrence_outcome: 'pending',
            recurrence_advanced_at: null,
            generated_from_task_id: null,
        } as Task;
        tasks.update((items) => items.map((item) => (item.id === current.id ? current : item)));
        recurrenceServerSnapshot.set({
            ownerId: 'user-1',
            tasks: [current],
            series: [
                {
                    id: 'series-1', user_id: 'user-1', state, mode, current_rule_id: 'rule-1',
                    generation_revision: 1,
                    advancing_task_id: mode === 'after_completion' && state === 'active' ? current.id : null,
                },
            ],
            rules: [
                {
                    id: 'rule-1', user_id: 'user-1', series_id: 'series-1', mode,
                    frequency: 'week', interval: 1, weekdays: [4], anchor_date: '2026-11-05',
                    end_date: null, date_field: 'planned_date', timezone: 'UTC',
                    unfinished_policy: mode === 'fixed' ? 'replace' : null,
                    calendar_policy: 'clamp', generation_from: '2026-11-05',
                },
            ],
            materializedSlots: [],
            projectionHorizon: { fromDate: '2026-11-05', throughDate: '2027-03-05' },
            managementPage: { series: [], currentRuleVersions: [], pageSize: 50, hasMore: false, nextCursor: null },
            resourceLimits: {},
            contractVersion: 1,
            consistency: { status: 'consistent', reasons: [] },
        } as never);
    }

    function projectedFixture(): ProjectedOccurrence {
        return {
            kind: 'projection',
            seriesId: 'projected-series',
            ruleVersionId: 'projected-rule',
            slotIndex: 1,
            slotKey: '["projected-series","projected-rule",1]',
            dateField: 'planned_date',
            originalScheduledDate: '2026-11-05',
            availableOn: { date: '2026-11-05', timeZone: 'UTC' },
            expiresOn: null,
            title: 'Synthetic projected task',
            description: null,
            projectId: null,
        };
    }

    function setProjectionState(projection: ProjectedOccurrence): void {
        syncConfig.recurrenceReadEnabled = true;
        tasks.set([]);
        recurrenceServerSnapshot.set({
            ownerId: 'user-1',
            tasks: [],
            series: [{
                id: projection.seriesId,
                user_id: 'user-1',
                state: 'active',
                mode: 'fixed',
                template_title: projection.title,
                template_description: null,
                template_project_id: null,
                current_rule_id: projection.ruleVersionId,
                generation_revision: 1,
                last_generated_rule_id: null,
                last_generated_index: null,
                reconciled_through: null,
                advancing_task_id: null,
                next_work_at: null,
                created_at: '',
                updated_at: '',
            }],
            rules: [{
                id: projection.ruleVersionId,
                user_id: 'user-1',
                series_id: projection.seriesId,
                mode: 'fixed',
                version_no: 1,
                definition_version: 1,
                frequency: 'week',
                interval: 1,
                weekdays: [4],
                anchor_date: '2026-11-05',
                end_date: null,
                date_field: projection.dateField,
                timezone: 'UTC',
                unfinished_policy: 'replace',
                calendar_policy: 'clamp',
                generation_from: '2026-11-05',
                generation_until: null,
                created_at: '',
            }],
            materializedSlots: [],
            projectionHorizon: { fromDate: '2026-11-05', throughDate: '2027-02-03' },
            managementPage: { series: [], currentRuleVersions: [], pageSize: 50, hasMore: false, nextCursor: null },
            resourceLimits: {} as never,
            contractVersion: 1,
            consistency: { status: 'consistent', reasons: [] },
        } as RecurrenceAwareWorkingSet);
        fixedOccurrenceProjections.set({ status: 'complete', projections: [projection] });
        fixedOccurrenceProjectionStatus.set('ready');
    }

    it('keeps the outer disclosure and renders dated and unknown completions with counts and restoration', () => {
        const recent = task('recent', null, { is_done: true, completed_at: new Date(2026, 10, 5, 18).toISOString() });
        tasks.set([task('legacy', null, { is_done: true }), recent,
            task('earlier', null, { is_done: true, completed_at: new Date(2026, 10, 4, 23).toISOString() }),
            task('invalid', null, { is_done: true, completed_at: 'invalid' })]);
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('.completed-toggle').textContent).toContain('Completed (4)');
        expect(fixture.nativeElement.querySelector('.completed-toggle').getAttribute('aria-expanded')).toBe('false');
        expect(fixture.nativeElement.querySelectorAll('.completed-subgroup')).toHaveLength(0);
        expandCompleted();
        expect(completedIds()).toEqual([['recent'], ['earlier', 'invalid', 'legacy']]);
        expect(fixture.nativeElement.querySelector('#completed-today-heading').textContent).toBe('Today (1)');
        expect(fixture.nativeElement.querySelector('#completed-earlier-heading').textContent).toBe('Earlier (3)');
        const list = fixture.debugElement.query(By.css('.completed-subgroup app-task-list')).componentInstance as TaskListComponent;
        list.toggleDone.emit(recent);
        expect(toggleDone).toHaveBeenCalledWith(recent);
    });

    it('updates groups when the calendar clock rolls over and shows helpful empty states', () => {
        tasks.set([task('done', null, { is_done: true, completed_at: new Date(2026, 10, 5, 23, 59).toISOString() })]);
        expandCompleted();
        expect(completedIds()).toEqual([['done'], []]);
        expect(fixture.nativeElement.textContent).toContain('No earlier completed tasks.');
        calendarDay.set('2026-11-06'); fixture.detectChanges();
        expect(completedIds()).toEqual([[], ['done']]);
        expect(fixture.nativeElement.textContent).toContain('No tasks completed today yet.');
        tasks.set([]); fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('.completed-toggle').textContent).toContain('Completed (0)');
        expect(completedIds()).toEqual([[], []]);
    });

    it('distinguishes an unavailable recurrence projection from a genuinely empty day', () => {
        syncConfig.recurrenceReadEnabled = true;
        tasks.set([]);
        fixedOccurrenceProjectionStatus.set('unavailable');
        fixture.detectChanges();

        expect(fixture.nativeElement.textContent).toContain(
            'Recurring schedule temporarily unavailable.',
        );
        expect(fixture.nativeElement.textContent).not.toContain('Nothing for today.');
    });

    it('includes fixed projections in Today without adding them to persisted task counts', () => {
        setProjectionState(projectedFixture());
        fixture.detectChanges();

        expect(fixture.nativeElement.querySelector('#today-heading').textContent).toContain(
            'Today (1)',
        );
        const list = fixture.debugElement.query(By.css('.today-board__column app-task-list'));
        expect(list.componentInstance.tasks()).toEqual([]);
        expect(list.componentInstance.projections()).toHaveLength(1);
        expect(fixture.debugElement.queryAll(By.directive(CdkDrag))).toHaveLength(0);
    });

    it('keeps Today and Upcoming projections visible with ended management metadata present', () => {
        const projection = projectedFixture();
        setProjectionState(projection);
        const initialSnapshot = recurrenceServerSnapshot()!;
        const activeSeries = {
            ...initialSnapshot.series[0],
            id: 'active-daily-series',
            state: 'active' as const,
            template_title: 'Active daily projection',
            current_rule_id: 'active-daily-rule',
        };
        const activeRule = {
            ...initialSnapshot.rules[0],
            id: activeSeries.current_rule_id,
            series_id: activeSeries.id,
            version_no: 2,
            frequency: 'day' as const,
            interval: 1,
            weekdays: null,
            anchor_date: '2026-11-05',
            generation_from: '2026-11-05T00:00:00.000000Z',
            generation_until: null,
        };
        const endedSeries = ['ended-one', 'ended-two'].map((id) => ({
            ...activeSeries,
            id,
            state: 'ended' as const,
            template_title: `Ended ${id}`,
            current_rule_id: `rule-${id}`,
        }));
        const pausedSeries = {
            ...activeSeries,
            id: 'paused-management-series',
            state: 'paused' as const,
            template_title: 'Paused management task',
            current_rule_id: 'paused-management-rule',
        };
        const managementSeries = [activeSeries, ...endedSeries, pausedSeries];
        const managementRules = managementSeries.map((series) => ({
            ...activeRule,
            id: series.current_rule_id,
            series_id: series.id,
        }));
        const mixedSnapshot: RecurrenceAwareWorkingSet = {
            ...initialSnapshot,
            tasks: [],
            series: [activeSeries],
            rules: managementRules,
            materializedSlots: [],
            projectionHorizon: { fromDate: '2026-11-05', throughDate: '2026-11-07' },
            managementPage: {
                ...initialSnapshot.managementPage,
                series: managementSeries,
                currentRuleVersions: managementRules,
            },
            resourceLimits: {
                maxProjectionHorizonDays: 90,
                managementPageSizeMax: 100,
                maxResponseBytes: 8_000_000,
                statementTimeoutMs: 25_000,
                workingSetTaskLimit: null,
            },
        };
        recurrenceServerSnapshot.set(mixedSnapshot);
        const evaluation = evaluateFixedOccurrenceProjections(
            mixedSnapshot,
            '2026-11-05T12:00:00.000000Z',
        );
        expect(evaluation.status).toBe('complete');
        expect(
            evaluation.status === 'complete'
                ? evaluation.projections.map((item) => [item.seriesId, item.originalScheduledDate])
                : [],
        ).toEqual([
            [activeSeries.id, '2026-11-05'],
            [activeSeries.id, '2026-11-06'],
            [activeSeries.id, '2026-11-07'],
        ]);
        fixedOccurrenceProjections.set(evaluation);
        fixedOccurrenceProjectionStatus.set('ready');

        fixture.detectChanges();
        const todayColumn = fixture.nativeElement.querySelector('.today-board__column');
        expect(todayColumn.textContent).toContain('Active daily projection');
        expect(todayColumn.querySelectorAll('app-projected-occurrence-row')).toHaveLength(1);

        fixture.componentRef.setInput('view', 'upcoming');
        fixture.detectChanges();
        const upcomingColumns = fixture.nativeElement.querySelectorAll('.upcoming-board__column');
        expect(upcomingColumns[1].textContent).toContain('Tomorrow');
        expect(upcomingColumns[1].textContent).toContain('Active daily projection');
        expect(upcomingColumns[1].querySelectorAll('app-projected-occurrence-row')).toHaveLength(1);
        expect(upcomingColumns[2].textContent).toContain('Active daily projection');
        expect(upcomingColumns[2].querySelectorAll('app-projected-occurrence-row')).toHaveLength(1);
        expect(fixture.nativeElement.textContent).not.toContain(
            'Recurring schedule temporarily unavailable.',
        );

        fixture.componentRef.setInput('view', 'recurring');
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('app-recurring-series-management')?.textContent)
            .toContain('Paused management task');
        expect(recurrenceServerSnapshot()!.managementPage.series.map((series) => series.state)).toEqual([
            'active',
            'ended',
            'ended',
            'paused',
        ]);
    });

    it('keeps Due projections in the unplanned obligation group and groups Upcoming slots by date', () => {
        const dueToday = { ...projectedFixture(), dateField: 'due_date' as const };
        setProjectionState(dueToday);
        fixture.detectChanges();
        expect(fixture.nativeElement.textContent).toContain('Due today · Not planned · projected');
        expect(fixture.nativeElement.querySelector('.projected-row__meta').textContent).toContain('Due');

        const tomorrow = {
            ...projectedFixture(),
            originalScheduledDate: '2026-11-06',
            availableOn: { date: '2026-11-06', timeZone: 'UTC' },
        };
        fixture.componentRef.setInput('view', 'upcoming');
        setProjectionState(tomorrow);
        fixture.detectChanges();
        const columns = fixture.nativeElement.querySelectorAll('.upcoming-board__column');
        expect(columns[1].textContent).toContain('1');
        expect(columns[1].querySelector('app-projected-occurrence-row')).toBeTruthy();
        expect(columns[0].querySelector('app-projected-occurrence-row')).toBeNull();
    });

    it('keeps an out-of-group materialized occurrence schedulable in Today Focus', async () => {
        syncConfig.recurrenceReadEnabled = true;
        const occurrence = task('materialized-overdue', null, { due_date: '2026-11-04' });
        tasks.set([occurrence]);
        component['materializedActionFallbackTaskId'].set(occurrence.id);
        fixture.detectChanges();

        expect(component['taskIsInCurrentList'](occurrence)).toBe(false);
        expect(component['materializedActionTarget']()?.id).toBe(occurrence.id);
        const fallback = fixture.nativeElement.querySelector('.materialized-action-target');
        expect(fallback).toBeTruthy();
        (fallback.querySelector(`[data-schedule-task-id="${occurrence.id}"]`) as HTMLButtonElement).click();
        fixture.detectChanges();
        await fixture.whenStable();
        fixture.detectChanges();

        expect(scheduler()).toBeTruthy();
        expect(component['scheduleContext']()?.location).toContain('materialized-action');

        component['setTodayLayout']('planning');
        fixture.detectChanges();
        expect(component['taskIsInCurrentList'](occurrence)).toBe(true);
        expect(fixture.nativeElement.querySelector('.materialized-action-target')).toBeNull();
    });

    it('shows and retries unresolved slot and series requests independently of task rows', async () => {
        syncConfig.recurrenceReadEnabled = true;
        pendingRecurringTaskRecoveries.mockReturnValue([
            {
                kind: 'materialization',
                seriesId: 'series-1',
                ruleId: 'rule-1',
                slotIndex: 4,
                status: 'unresolved',
                seriesTitle: 'Clean garage',
                nominalDate: '2026-12-11',
            },
            { kind: 'series', seriesId: 'headless-series', operation: 'resume', status: 'acknowledged', seriesTitle: 'Annual review' },
        ]);
        mutating.set(true);
        fixture.detectChanges();
        mutating.set(false);
        fixture.detectChanges();

        const panel = fixture.nativeElement.querySelector('[aria-label="Pending recurring task changes"]');
        expect(panel.textContent).toContain('Clean garage');
        expect(panel.textContent).toContain('December 11, 2026');
        expect(panel.textContent).toContain('Annual review');
        expect(panel.textContent).not.toContain('slot 5');
        expect(panel.textContent).not.toContain('headless-series');
        expect(panel.textContent).toContain('server acknowledged this change');
        const buttons = panel.querySelectorAll('p-button button');
        buttons[0].click();
        await fixture.whenStable();
        buttons[1].click();
        await fixture.whenStable();

        expect(retryRecurringOccurrenceMaterialization).toHaveBeenCalledExactlyOnceWith(
            'series-1',
            'rule-1',
            4,
        );
        expect(retryRecurringSeriesResume).toHaveBeenCalledExactlyOnceWith('headless-series');
        expect(fixture.nativeElement.querySelector('[aria-label="Pending recurring task changes"]'))
            .toBeTruthy();
    });

    it('materializes a projected slot, waits for its coherent row, then executes Complete once', async () => {
        const projection = projectedFixture();
        setProjectionState(projection);
        const persisted = {
            ...task('materialized-projection', projection.originalScheduledDate),
            recurring_series_id: projection.seriesId,
            recurrence_rule_id: projection.ruleVersionId,
            recurrence_index: projection.slotIndex,
            original_scheduled_date: projection.originalScheduledDate,
            recurrence_outcome: 'pending',
            recurrence_advanced_at: null,
        } as Task & Partial<RecurringTask>;
        materializeRecurringOccurrence.mockImplementation(async () => {
            tasks.set([persisted]);
            recurrenceServerSnapshot.update((snapshot) => ({
                ...(snapshot as RecurrenceAwareWorkingSet),
                tasks: [persisted],
                materializedSlots: [{
                    seriesId: projection.seriesId,
                    ruleVersionId: projection.ruleVersionId,
                    slotIndex: projection.slotIndex,
                    slotKey: projection.slotKey,
                    taskId: persisted.id,
                    outcome: 'pending',
                    recurrenceAdvancedAt: null,
                    originalScheduledDate: projection.originalScheduledDate,
                }],
            } as RecurrenceAwareWorkingSet));
            fixedOccurrenceProjections.set({ status: 'complete', projections: [] });
            return { taskId: persisted.id, slotKey: projection.slotKey, published: true, actionable: true } as never;
        });
        fixture.detectChanges();
        fixture.nativeElement.querySelector('.projected-row .complete-toggle').click();
        await fixture.whenStable();
        fixture.detectChanges();

        expect(materializeRecurringOccurrence).toHaveBeenCalledExactlyOnceWith(projection);
        expect(completeRecurringOccurrence).toHaveBeenCalledExactlyOnceWith(persisted.id);
        expect(toggleDone).not.toHaveBeenCalled();
        expect(fixture.nativeElement.querySelectorAll('app-projected-occurrence-row')).toHaveLength(0);
    });

    it.each(['all', 'today', 'upcoming', 'inbox', 'project'])('preserves completed scope for %s', (view) => {
        tasks.set([task('inbox', null, { is_done: true }),
            task('project', null, { is_done: true, project_id: 'p' }),
            task('open', null, { project_id: 'p' })]);
        fixture.componentRef.setInput('view', view);
        fixture.componentRef.setInput('projectId', 'p');
        expandCompleted();
        expect(completedIds()).toEqual([[], view === 'inbox' ? ['inbox'] : view === 'project' ? ['project'] : ['inbox', 'project']]);
    });

    function showProject(id = 'project-1') {
        projects.set([{ id, name: 'A project: "with punctuation"', user_id: 'user-1' } as Project]);
        fixture.componentRef.setInput('projectId', id);
        fixture.componentRef.setInput('view', 'project');
        fixture.detectChanges();
    }

    it('shows synchronization recovery in the existing alert without duplicating or hiding a task-action error', () => {
        syncError.set('Synchronization unavailable'); fixture.detectChanges();
        const header = () => fixture.nativeElement.querySelector('app-tasks-header').textContent;
        expect(header()).toContain('Synchronization unavailable');
        expect(fixture.nativeElement.textContent).toContain('Refresh task list');
        storeError.set('Task save failed'); fixture.detectChanges();
        expect(header()).toContain('Task save failed');
        expect(header()).not.toContain('Synchronization unavailable');
        expect(fixture.nativeElement.querySelectorAll('app-tasks-header [role="alert"]')).toHaveLength(1);
    });
    const projectAction = (name: string) => Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"] a'))
        .find(item => item.textContent?.trim() === name)!;

    it('projects actions into the reusable heading only for an existing owned project', () => {
        showProject();
        expect(fixture.nativeElement.querySelector('app-tasks-header .project-page-more')).toBeTruthy();
        for (const view of ['all', 'inbox', 'today', 'upcoming']) {
            fixture.componentRef.setInput('view', view); fixture.detectChanges();
            expect(fixture.nativeElement.querySelector('.project-page-more')).toBeNull();
        }
        fixture.componentRef.setInput('view', 'project');
        fixture.componentRef.setInput('projectId', 'missing'); fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('.project-page-more')).toBeNull();
        showProject(); userId.set('other'); fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('.project-page-more')).toBeNull();
    });

    it.each(['Edit project', 'Delete project'])('requests %s once with current identity/context and preserves route', async label => {
        document.body.appendChild(fixture.nativeElement);
        showProject();
        const intentions = vi.fn();
        const subscription = TestBed.inject(ProjectDialogService).requests.subscribe(intentions);
        const trigger = fixture.nativeElement.querySelector('.project-page-more');
        trigger.click(); await fixture.whenStable();
        const action = projectAction(label);
        action.click(); action.click(); await fixture.whenStable();
        expect(intentions).toHaveBeenCalledExactlyOnceWith({ action: label === 'Edit project' ? 'edit' : 'delete', projectId: 'project-1', userId: 'user-1', sourceUrl: '/', trigger });
        expect(TestBed.inject(Router).url).toBe('/');
        subscription.unsubscribe();
    });

    it('dismisses with keyboard Escape, restores focus and creates no dialog request', async () => {
        document.body.appendChild(fixture.nativeElement); showProject();
        const intentions = vi.fn();
        const subscription = TestBed.inject(ProjectDialogService).requests.subscribe(intentions);
        const trigger = fixture.nativeElement.querySelector('.project-page-more') as HTMLButtonElement;
        trigger.click(); await fixture.whenStable();
        await vi.waitFor(() => expect(document.activeElement?.getAttribute('role')).toBe('menu'));
        document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }));
        await vi.waitFor(() => expect(trigger.getAttribute('aria-expanded')).toBe('false'));
        expect(document.activeElement).toBe(trigger);
        expect(intentions).not.toHaveBeenCalled(); subscription.unsubscribe();
    });

    it('dismisses the popup on an outside click without requesting a dialog', async () => {
        document.body.appendChild(fixture.nativeElement); showProject();
        const intentions = vi.fn();
        const subscription = TestBed.inject(ProjectDialogService).requests.subscribe(intentions);
        const trigger = fixture.nativeElement.querySelector('.project-page-more');
        trigger.click(); await fixture.whenStable();
        await vi.waitFor(() => expect(document.activeElement?.getAttribute('role')).toBe('menu'));
        document.body.click();
        await vi.waitFor(() => expect(trigger.getAttribute('aria-expanded')).toBe('false'));
        expect(intentions).not.toHaveBeenCalled(); subscription.unsubscribe();
    });

    it.each(['project', 'session', 'route'])('rejects a stale menu after %s changes', async change => {
        document.body.appendChild(fixture.nativeElement); showProject();
        const intentions = vi.fn();
        const subscription = TestBed.inject(ProjectDialogService).requests.subscribe(intentions);
        fixture.nativeElement.querySelector('.project-page-more').click(); await fixture.whenStable();
        const oldAction = projectAction('Delete project');
        if (change === 'project') { projects.set([]); fixture.detectChanges(); }
        if (change === 'session') { userId.set('other'); fixture.detectChanges(); }
        if (change === 'route') await TestBed.inject(Router).navigateByUrl('/');
        oldAction.click(); await fixture.whenStable();
        expect(intentions).not.toHaveBeenCalled(); subscription.unsubscribe();
    });

    it.each(['today', 'upcoming', 'inbox', 'project'] as const)(
        'disables row and list dragging on mobile and restores desktop capabilities in %s', async view => {
            tasks.set([task('one', '2026-11-05', { project_id: view === 'project' ? 'p1' : null })]);
            fixture.componentRef.setInput('view', view);
            fixture.componentRef.setInput('projectId', 'p1');
            component['setTodayLayout']('planning');
            await fixture.whenStable();
            const drags = () => fixture.debugElement.queryAll(By.directive(CdkDrag)).map(el => el.injector.get(CdkDrag));
            const lists = () => fixture.debugElement.queryAll(By.directive(CdkDropList)).map(el => el.injector.get(CdkDropList));
            const desktopRows = drags().map(drag => drag.disabled);
            const desktopLists = lists().map(list => list.disabled);
            expect(desktopRows).toContain(false);
            expect(desktopLists).toContain(false);
            const original = tasks();
            viewport.next({ matches: true, breakpoints: {} });
            await fixture.whenStable();
            expect(drags().every(drag => drag.disabled)).toBe(true);
            expect(lists().every(list => list.disabled && list.sortingDisabled)).toBe(true);
            expect(fixture.nativeElement.querySelector('.task-drag-handle')).toBeNull();
            expect(fixture.nativeElement.textContent).not.toContain('Drop to clear the planned date');
            viewport.next({ matches: false, breakpoints: {} });
            await fixture.whenStable();
            expect(drags().map(drag => drag.disabled)).toEqual(desktopRows);
            expect(lists().map(list => list.disabled)).toEqual(desktopLists);
            expect(fixture.nativeElement.querySelector('.task-drag-handle')).not.toBeNull();
            expect(tasks()).toBe(original);
            expect(updateTaskPosition).not.toHaveBeenCalled();
            expect(updatePlannedDate).not.toHaveBeenCalled();
        },
    );

    it('ignores late scheduling and reorder intentions after switching to mobile', async () => {
        const original = tasks();
        viewport.next({ matches: true, breakpoints: {} });
        await fixture.whenStable();
        const list = todayList().componentInstance as TaskListComponent;
        list.taskDropped.emit({ task: original[0], plannedDate: '2026-11-05' });
        list.taskReordered.emit({ task: original[0], previousIndex: 0, currentIndex: 1, tasks: original, field: 'planned_position' });
        await fixture.whenStable();
        expect(updateTaskPosition).not.toHaveBeenCalled();
        expect(updatePlannedDate).not.toHaveBeenCalled();
        expect(tasks()).toBe(original);
    });

    it('shows project names verbatim and retains the missing/loading fallback', () => {
        fixture.componentRef.setInput('view', 'project');
        fixture.componentRef.setInput('projectId', 'project-1');
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('h1').textContent.trim()).toBe('Project');
        const name = 'ToDo App: "Life is too Short"';
        projects.set([{ id: 'project-1', name } as Project]);
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('h1').textContent.trim()).toBe(name);
        projects.set([]);
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('h1').textContent.trim()).toBe('Project');
    });

    it('should create', () => {
        expect(component).toBeTruthy();
    });

    it('routes Delete from More actions through the existing confirmation before mutating', async () => {
        const confirm = vi.spyOn(fixture.debugElement.injector.get(ConfirmationService), 'confirm');
        fixture.detectChanges();
        fixture.nativeElement.querySelector('.more-actions-btn').click();
        fixture.detectChanges();
        (Array.from(document.querySelectorAll('[role="menuitem"] a')).find(item => item.textContent?.includes('Delete task')) as HTMLElement).click();
        fixture.detectChanges();
        expect(confirm).toHaveBeenCalledTimes(1);
        expect(confirm.mock.calls[0][0]).toMatchObject({ header: 'Delete task?', acceptLabel: 'Delete', rejectLabel: 'Cancel' });
        await fixture.whenStable();
        expect(document.body.textContent).toContain('Delete task?');
    });

    it('retains both failed content drafts for retry, catches the failure and renders the confirmed Markdown', async () => {
        tasks.set([task('description-task', '2026-11-05', { description: '**Original**' })]);
        fixture.detectChanges();
        fixture.nativeElement.querySelector('.more-actions-btn').click();
        fixture.detectChanges();
        (document.querySelector('[role="menuitem"] a') as HTMLElement).click();
        fixture.detectChanges();
        const textarea = fixture.nativeElement.querySelector('textarea');
        const title = fixture.nativeElement.querySelector('input[aria-label="Task title"]');
        title.value = 'Updated title';
        title.dispatchEvent(new Event('input'));
        textarea.value = '- **Draft**\n- Second';
        textarea.dispatchEvent(new Event('input'));
        let fail!: (reason: Error) => void;
        updateContent.mockImplementationOnce(() => new Promise<void>((_, reject) => { fail = reject; }));
        const form = fixture.nativeElement.querySelector('.task-content-form');
        const submit = () => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
        submit();
        submit();
        expect(updateContent).toHaveBeenCalledTimes(1);
        fixture.detectChanges();
        expect(fixture.nativeElement.textContent).toContain('Saving task');
        fail(new Error('Offline'));
        await fixture.whenStable();
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('textarea').value).toBe('- **Draft**\n- Second');
        expect(fixture.nativeElement.querySelector('.task-content-form [role="alert"]').textContent).toContain('Could not save');
        expect(tasks()[0].description).toBe('**Original**');
        expect(title.value).toBe('Updated title');
        submit();
        await fixture.whenStable();
        fixture.detectChanges();
        expect(updateContent).toHaveBeenCalledTimes(2);
        expect(updateContent).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'description-task' }), { title: 'Updated title', description: '- **Draft**\n- Second' });
        expect(fixture.nativeElement.querySelector('textarea')).toBeNull();
        expect(fixture.nativeElement.querySelector('.markdown-content strong').textContent).toBe('Draft');
    });

    it('does not carry content save feedback into another account', async () => {
        fixture.detectChanges();
        fixture.nativeElement.querySelector('.more-actions-btn').click();
        fixture.detectChanges();
        (document.querySelector('[role="menuitem"] a') as HTMLElement).click();
        fixture.detectChanges();
        const textarea = fixture.nativeElement.querySelector('textarea');
        textarea.value = 'Old account draft';
        textarea.dispatchEvent(new Event('input'));
        let fail!: (reason: Error) => void;
        updateContent.mockImplementationOnce(() => new Promise<void>((_, reject) => { fail = reject; }));
        fixture.nativeElement.querySelector('.task-content-form').dispatchEvent(new Event('submit', { cancelable: true }));
        userId.set('user-2');
        fixture.detectChanges();
        fail(new Error('Old account error'));
        await fixture.whenStable();
        expect(component['contentFeedback']()).toEqual({});
    });

    function todayList() {
        return fixture.debugElement.queryAll(By.directive(TaskListComponent))
            .find(el => el.componentInstance.dropListId() === 'board-today')!;
    }

    it.each(['focus', 'planning'] as const)('shows ordered Planned and Due subsections in %s without changing placement', layout => {
        tasks.set([
            task('planned-both', '2026-11-05', { due_date: '2026-11-05', planned_position: 30 }),
            task('due-only', null, { due_date: '2026-11-05', planned_position: -100 }),
            task('planned-only', '2026-11-05', { planned_position: 10 }),
            task('planned-overdue', '2026-11-05', { due_date: '2026-11-04', planned_position: 20 }),
            task('unplanned-overdue', null, { due_date: '2026-11-04' }),
            task('future-overdue', '2026-11-06', { due_date: '2026-11-04' }),
            task('completed', '2026-11-05', { is_done: true }),
        ]);
        component['setTodayLayout'](layout);
        fixture.detectChanges();
        const today = todayList();
        expect(today.componentInstance.groups().map((group: { tasks: Task[] }) => group.tasks.map(t => t.id)))
            .toEqual([['planned-only', 'planned-overdue', 'planned-both'], ['due-only']]);
        expect(today.nativeElement.querySelectorAll('h3')).toHaveLength(2);
        expect(today.nativeElement.textContent).toContain('Planned for today');
        expect(today.nativeElement.textContent).toContain('Due today · Not planned');
        expect(fixture.nativeElement.querySelector('#today-heading').textContent).toContain('Today (4)');
        expect(today.queryAll(By.directive(CdkDropList))).toHaveLength(1);
        const rows = today.queryAll(By.directive(TaskRowComponent));
        expect(rows.map(row => row.componentInstance.task().id)).toEqual(['planned-only', 'planned-overdue', 'planned-both', 'due-only']);
        const overdueRow = rows.find(row => row.componentInstance.task().id === 'planned-overdue')!;
        expect(overdueRow.nativeElement.querySelector('.p-tag-danger')).toBeTruthy();
        expect(component['overdueTasks']().map(t => t.id)).toEqual(['unplanned-overdue']);
        expect(component['upcomingDays']()[1].tasks.map(t => t.id)).toEqual(['future-overdue']);
        expect(fixture.nativeElement.querySelectorAll('.today-board__column')).toHaveLength(layout === 'planning' ? 3 : 1);
    });

    it.each(['planned', 'due', 'empty'])('handles the %s single-group or empty state without empty headings', state => {
        tasks.set(state === 'planned' ? [task('one', '2026-11-05')] :
            state === 'due' ? [task('one', null, { due_date: '2026-11-05' })] : []);
        fixture.detectChanges();
        const today = todayList();
        expect(today.nativeElement.querySelectorAll('h3')).toHaveLength(state === 'empty' ? 0 : state === 'due' ? 2 : 1);
        expect(today.nativeElement.textContent).toContain(state === 'planned' ? 'Planned for today' :
            state === 'due' ? 'Due today · Not planned' : 'Nothing for today.');
        expect(fixture.nativeElement.querySelector('#today-heading').textContent).toContain(state === 'empty' ? '(0)' : '(1)');
    });

    it('clearing Today moves a due-today task between subsections while removing a task with no deadline', async () => {
        tasks.set([
            task('planned-both', '2026-11-05', { due_date: '2026-11-05' }),
            task('planned-only', '2026-11-05'),
        ]);
        component['setTodayLayout']('planning');
        fixture.detectChanges();
        const clear = Array.from(fixture.nativeElement.querySelectorAll('button') as NodeListOf<HTMLButtonElement>)
            .find(button => button.textContent?.includes("Clear Today's Schedule"))!;
        clear.click();
        await fixture.whenStable();
        fixture.detectChanges();
        expect(todayList().componentInstance.groups().map((group: { tasks: Task[] }) => group.tasks.map(t => t.id)))
            .toEqual([[], ['planned-both']]);
        expect(todayList().nativeElement.querySelector('.list__planning-target').textContent).toContain('Planned for today');
        expect(fixture.nativeElement.querySelector('#today-heading').textContent).toContain('(1)');
        expect(component['unscheduledTasks']().map(t => t.id)).toEqual(['planned-only']);
        expect(tasks().find(t => t.id === 'planned-both')?.due_date).toBe('2026-11-05');
    });

    it.each([
        ['beginning', 0, null, 'shower', 0, ['amazon', 'shower', 'breakfast', 'garbage']],
        ['middle', 2, 'breakfast', 'garbage', 2500, ['shower', 'breakfast', 'amazon', 'garbage']],
        ['end', 3, 'garbage', null, 4000, ['shower', 'breakfast', 'garbage', 'amazon']],
    ])('plans a due-only task at the %s through one scheduling operation', async (where, index, previousTaskId, nextTaskId, position, order) => {
        tasks.set([
            task('shower', '2026-11-05', { planned_position: 1000 }),
            task('breakfast', '2026-11-05', { planned_position: 2000 }),
            task('garbage', '2026-11-05', { planned_position: 3000 }),
            task('amazon', null, { due_date: '2026-11-05', planned_position: 9000 }),
        ]);
        updatePlannedDate.mockImplementationOnce(async (t: Task, date: string) => {
            mutating.set(true);
            tasks.update(items => items.map(item => item.id === t.id ? { ...item, planned_date: date, planned_position: position as number } : item));
            await Promise.resolve();
            mutating.set(false);
        });
        fixture.detectChanges();
        const today = todayList();
        const dropElement = today.query(By.directive(CdkDropList));
        const drop = dropElement.injector.get(CdkDropList<Task[]>);
        const drag = today.queryAll(By.directive(CdkDrag)).find(el => el.injector.get(CdkDrag).data.id === 'amazon')!
            .injector.get(CdkDrag<Task>);
        const target = today.nativeElement.querySelector('.list__planning-target');
        vi.spyOn(target, 'getBoundingClientRect').mockReturnValue({ left: 0, right: 200, top: 100, bottom: 140, height: 40, width: 200 });
        const event = {
            item: drag, previousContainer: drop, container: drop, previousIndex: 3, currentIndex: index,
            dropPoint: where === 'end' ? { x: 50, y: 120 } : { x: 50, y: 20 },
        };
        dropElement.triggerEventHandler('cdkDropListDropped', event);
        dropElement.triggerEventHandler('cdkDropListDropped', event);
        await fixture.whenStable();
        fixture.detectChanges();
        expect(updatePlannedDate).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 'amazon' }), '2026-11-05', {
            previousTaskId, nextTaskId,
        });
        expect(updateTaskPosition).not.toHaveBeenCalled();
        expect(updateDueDate).not.toHaveBeenCalled();
        expect(todayList().componentInstance.groups()[0].tasks.map((t: Task) => t.id)).toEqual(order);
        expect(todayList().componentInstance.groups()[1].tasks).toEqual([]);
        expect(tasks().find(t => t.id === 'amazon')?.due_date).toBe('2026-11-05');
    });

    it('reorders only against neighbors in the same Today subsection and preserves cross-column scheduling', async () => {
        tasks.set([
            task('p1', '2026-11-05', { planned_position: 5000, due_date: '2026-11-05' }),
            task('p2', '2026-11-05', { planned_position: 6000 }),
            task('d1', null, { due_date: '2026-11-05', planned_position: 1000 }),
            task('d2', null, { due_date: '2026-11-05', planned_position: 2000 }),
            task('unscheduled', null),
        ]);
        component['setTodayLayout']('planning');
        fixture.detectChanges();
        const today = todayList();
        const dropElement = today.query(By.directive(CdkDropList));
        const drop = dropElement.injector.get(CdkDropList<Task[]>);
        const drag = today.queryAll(By.directive(CdkDrag)).find(el => el.injector.get(CdkDrag).data.id === 'd2')!
            .injector.get(CdkDrag<Task>);
        dropElement.triggerEventHandler('cdkDropListDropped', {
            item: drag, previousContainer: drop, container: drop, previousIndex: 3, currentIndex: 2,
        });
        await fixture.whenStable();
        fixture.detectChanges();
        expect(updateTaskPosition).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 'd2' }), 'planned_position', 0);
        const source = fixture.debugElement.queryAll(By.directive(TaskListComponent))
            .find(el => el.componentInstance.dropListId() === 'board-unscheduled')!;
        const sourceDrop = source.query(By.directive(CdkDropList)).injector.get(CdkDropList<Task[]>);
        const external = source.query(By.directive(CdkDrag)).injector.get(CdkDrag<Task>);
        dropElement.triggerEventHandler('cdkDropListDropped', {
            item: external, previousContainer: sourceDrop, container: drop, previousIndex: 0, currentIndex: 3,
        });
        await fixture.whenStable();
        fixture.detectChanges();
        expect(updatePlannedDate).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 'unscheduled' }), '2026-11-05');
        expect(todayList().componentInstance.groups()[0].tasks.map((t: Task) => t.id)).toContain('unscheduled');
        const outgoing = todayList().queryAll(By.directive(CdkDrag))
            .find(el => el.injector.get(CdkDrag).data.id === 'p1')!.injector.get(CdkDrag<Task>);
        source.query(By.directive(CdkDropList)).triggerEventHandler('cdkDropListDropped', {
            item: outgoing, previousContainer: drop, container: sourceDrop, previousIndex: 0, currentIndex: 0,
        });
        await fixture.whenStable();
        fixture.detectChanges();
        expect(updatePlannedDate).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'p1' }), null);
        expect(todayList().componentInstance.groups()[1].tasks.map((t: Task) => t.id)).toContain('p1');
        expect(tasks().find(t => t.id === 'p1')?.due_date).toBe('2026-11-05');
    });

    it('opens date-specific tabs without writes, switches an open scheduler, and restores the clicked date control', async () => {
        tasks.set([task('both-dates', '2026-11-05', { due_date: '2026-11-06' })]);
        fixture.detectChanges();
        const due = fixture.nativeElement.querySelector('[aria-label^="Change due date"]');
        const planned = fixture.nativeElement.querySelector('[aria-label^="Change planned date"]');
        due.click();
        fixture.detectChanges();
        await fixture.whenStable();
        expect(scheduleButton('Tomorrow').getAttribute('aria-label')).toContain('due date');
        planned.click();
        fixture.detectChanges();
        await fixture.whenStable();
        expect(scheduleButton('Today').getAttribute('aria-label')).toContain('planned date');
        // Re-enter Due after switching the tab manually: every explicit request wins.
        due.click();
        fixture.detectChanges();
        await fixture.whenStable();
        scheduleButton('Planned').click();
        fixture.detectChanges();
        due.click();
        fixture.detectChanges();
        await fixture.whenStable();
        expect(scheduleButton('Tomorrow').getAttribute('aria-label')).toContain('due date');
        planned.click();
        fixture.detectChanges();
        await fixture.whenStable();
        expect(scheduleButton('Today').getAttribute('aria-label')).toContain('planned date');
        expect(updatePlannedDate).not.toHaveBeenCalled();
        expect(updateDueDate).not.toHaveBeenCalled();
        fixture.nativeElement.ownerDocument.querySelector('[aria-label="Close scheduling"]').click();
        fixture.detectChanges();
        await fixture.whenStable();
        expect(document.activeElement).toBe(planned);
    });

    async function openScheduler(id = 'unscheduled') {
        component['setTodayLayout']('planning');
        fixture.detectChanges();
        fixture.nativeElement.querySelector(`[data-schedule-task-id="${id}"]`).click();
        fixture.detectChanges();
        await fixture.whenStable();
    }

    function scheduler() {
        return fixture.debugElement.query(By.directive(TaskSchedulerComponent));
    }

    function scheduleButton(label: string): HTMLElement {
        return Array.from(scheduler().nativeElement.querySelectorAll('button, [role="button"]') as NodeListOf<HTMLElement>)
            .find(button => button.textContent?.trim() === label || button.getAttribute('aria-label')?.startsWith(label + ' —'))!;
    }

    async function settleSchedule() {
        await fixture.whenStable();
        fixture.detectChanges();
    }

    function popover(): Popover {
        return fixture.debugElement.query(By.directive(Popover)).componentInstance;
    }

    it('closes Planned immediately before a save settles and blocks duplicate actions', async () => {
        await openScheduler();
        let finish!: () => void;
        updatePlannedDate.mockImplementationOnce((t: Task, date: string) => {
            tasks.update(items => items.map(item => item.id === t.id ? { ...item, planned_date: date } : item));
            return new Promise<void>(resolve => { finish = resolve; });
        });
        const today = scheduleButton('Today');
        today.click();
        today.click();
        expect(popover().overlayVisible).toBe(false);
        expect(updatePlannedDate).toHaveBeenCalledTimes(1);
        expect(updateDueDate).not.toHaveBeenCalled();
        expect(tasks().find(t => t.id === 'unscheduled')?.planned_date).toBe('2026-11-05');
        await settleSchedule();
        expect(scheduler()).toBeNull();
        finish();
        await settleSchedule();
    });

    it.each(['Today', 'No date'])('closes an unchanged Planned %s selection without writing', async label => {
        await openScheduler(label === 'Today' ? 'today' : 'unscheduled');
        scheduleButton(label).click();
        expect(popover().overlayVisible).toBe(false);
        await settleSchedule();
        expect(updatePlannedDate).not.toHaveBeenCalled();
        expect(updateDueDate).not.toHaveBeenCalled();
        expect(scheduler()).toBeNull();
    });

    it('keeps Due open in the same column, including clearing, then allows a Planned selection', async () => {
        await openScheduler('today');
        const editor = scheduler().componentInstance;
        scheduleButton('Due').click();
        await settleSchedule();
        scheduleButton('Tomorrow').click();
        await settleSchedule();
        expect(popover().overlayVisible).toBe(true);
        expect(scheduler().componentInstance).toBe(editor);
        expect(updateDueDate).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 'today' }), '2026-11-06');
        expect(tasks().find(t => t.id === 'today')?.planned_date).toBe('2026-11-05');
        scheduleButton('No date').click();
        await settleSchedule();
        expect(popover().overlayVisible).toBe(true);
        expect(tasks().find(t => t.id === 'today')?.due_date).toBeNull();
        scheduleButton('Planned').click();
        await settleSchedule();
        scheduleButton('Tomorrow').click();
        expect(popover().overlayVisible).toBe(false);
        await settleSchedule();
        expect(updatePlannedDate).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 'today' }), '2026-11-06');
    });

    it('keeps an unchanged Due selection open without a write', async () => {
        await openScheduler('today');
        scheduleButton('Due').click();
        await settleSchedule();
        scheduleButton('No date').click();
        expect(popover().overlayVisible).toBe(true);
        expect(updateDueDate).not.toHaveBeenCalled();
    });

    it('keeps Due open when a calendar selection stays within Overdue', async () => {
        await openScheduler('due-only');
        scheduleButton('Due').click();
        await settleSchedule();
        const day = Array.from(scheduler().nativeElement.querySelectorAll('td span[data-date]') as NodeListOf<HTMLElement>)
            .find(cell => cell.textContent?.trim() === '1')!;
        day.click();
        await settleSchedule();
        expect(popover().overlayVisible).toBe(true);
        expect(updateDueDate).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 'due-only' }), '2026-11-01');
        expect(fixture.nativeElement.querySelector('[aria-labelledby="overdue-heading"] [data-schedule-task-id="due-only"]')).toBeTruthy();
    });

    it('clears Planned without clearing the overdue obligation or moving it automatically into Today', async () => {
        tasks.set([task('item', '2026-11-05', { due_date: '2026-11-04' })]);
        await openScheduler('item');
        scheduleButton('No date').click();
        await settleSchedule();
        expect(scheduler()).toBeNull();
        expect(tasks()[0]).toMatchObject({ planned_date: null, due_date: '2026-11-04' });
        const overdue = fixture.nativeElement.querySelector('[aria-labelledby="overdue-heading"]');
        expect(overdue.textContent).toContain('Due: Nov 4');
        expect(overdue.querySelector('[data-schedule-task-id="item"]')).toBeTruthy();
        expect(fixture.nativeElement.querySelector('[aria-labelledby="today-heading"] [data-schedule-task-id="item"]')).toBeNull();
    });

    it.each(['Today', 'No date', 'Next week'])('closes Due %s when an unplanned overdue task changes visible column', async label => {
        await openScheduler('due-only');
        scheduleButton('Due').click();
        await settleSchedule();
        let finish!: () => void;
        updateDueDate.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
        scheduleButton(label).click();
        expect(popover().overlayVisible).toBe(false);
        expect(updateDueDate).toHaveBeenCalledTimes(1);
        finish();
        await settleSchedule();
        expect(scheduler()).toBeNull();
    });

    it('closes Due when an unplanned obligation leaves Today focus and restores fallback focus', async () => {
        tasks.set([task('obligation', null, { due_date: '2026-11-05' })]);
        await openScheduler('obligation');
        component['setTodayLayout']('focus');
        await settleSchedule();
        fixture.nativeElement.querySelector('[data-schedule-task-id="obligation"]').click();
        await settleSchedule();
        scheduleButton('Due').click();
        await settleSchedule();
        scheduleButton('Tomorrow').click();
        expect(popover().overlayVisible).toBe(false);
        await settleSchedule();
        expect(fixture.nativeElement.querySelector('[data-schedule-task-id="obligation"]')).toBeNull();
        expect(document.activeElement).toBe(fixture.nativeElement.querySelector('.tasks-page'));
    });

    it('uses individual Upcoming dates as visible columns', async () => {
        tasks.set([task('obligation', null, { due_date: '2026-11-05' })]);
        fixture.componentRef.setInput('view', 'upcoming');
        await openScheduler('obligation');
        scheduleButton('Due').click();
        await settleSchedule();
        scheduleButton('Tomorrow').click();
        expect(popover().overlayVisible).toBe(false);
        await settleSchedule();
        expect(fixture.nativeElement.querySelector('[aria-labelledby="upcoming-2026-11-06"] [data-schedule-task-id="obligation"]')).toBeTruthy();
    });

    it.each(['all', 'inbox', 'project'])('keeps Due open in the same %s list despite a different display date', async view => {
        tasks.set([task('item', null, { project_id: view === 'project' ? 'project-1' : null })]);
        fixture.componentRef.setInput('view', view);
        fixture.componentRef.setInput('projectId', view === 'project' ? 'project-1' : undefined);
        await openScheduler('item');
        scheduleButton('Due').click();
        await settleSchedule();
        scheduleButton('Tomorrow').click();
        await settleSchedule();
        expect(popover().overlayVisible).toBe(true);
        expect(tasks().find(t => t.id === 'item')?.planned_date).toBeNull();
    });

    it('shows a failed Planned save after closing and retries without reopening the popover', async () => {
        await openScheduler();
        updatePlannedDate.mockRejectedValueOnce(new Error('offline'));
        scheduleButton('Today').click();
        expect(popover().overlayVisible).toBe(false);
        await settleSchedule();
        expect(scheduler()).toBeNull();
        const message = fixture.nativeElement.querySelector('.schedule-save-error');
        expect(message.textContent).toContain('planned date for');
        expect(message.textContent).toContain('unscheduled');
        expect(tasks().find(t => t.id === 'unscheduled')?.planned_date).toBeNull();
        message.querySelector('button').click();
        await settleSchedule();
        expect(updatePlannedDate).toHaveBeenCalledTimes(2);
        expect(updateDueDate).not.toHaveBeenCalled();
        expect(tasks().find(t => t.id === 'unscheduled')?.planned_date).toBe('2026-11-05');
        expect(fixture.nativeElement.querySelector('.schedule-save-error')).toBeNull();
        expect(scheduler()).toBeNull();
    });

    it('preserves failed Due feedback after closing manually and retries only that field', async () => {
        await openScheduler('today');
        scheduleButton('Due').click();
        await settleSchedule();
        const align = vi.spyOn(popover(), 'align');
        updateDueDate.mockRejectedValueOnce(new Error('offline'));
        scheduleButton('Tomorrow').click();
        await settleSchedule();
        expect(popover().overlayVisible).toBe(true);
        expect(align).toHaveBeenCalled();
        scheduler().nativeElement.querySelector('section').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        await settleSchedule();
        expect(fixture.nativeElement.querySelector('.schedule-save-error').textContent).toContain('due date');
        fixture.nativeElement.querySelector('.schedule-save-error button').click();
        await settleSchedule();
        expect(updateDueDate).toHaveBeenCalledTimes(2);
        expect(updatePlannedDate).not.toHaveBeenCalled();
    });

    it('Escape and outside clicks dismiss without writes and restore sensible focus', async () => {
        await openScheduler();
        scheduler().nativeElement.querySelector('section').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        await settleSchedule();
        expect(scheduler()).toBeNull();
        expect(document.activeElement?.getAttribute('data-schedule-task-id')).toBe('unscheduled');
        await openScheduler();
        document.body.click();
        await settleSchedule();
        expect(popover().overlayVisible).toBe(false);
        expect(updatePlannedDate).not.toHaveBeenCalled();
        expect(updateDueDate).not.toHaveBeenCalled();
    });

    it('discards a previous task\'s late failure after another editor is opened', async () => {
        await openScheduler();
        let fail!: (reason: Error) => void;
        updatePlannedDate.mockImplementationOnce(() => new Promise<void>((_, reject) => { fail = reject; }));
        scheduleButton('Today').click();
        await settleSchedule();
        await openScheduler('old');
        fail(new Error('late failure'));
        await settleSchedule();
        expect(scheduler().componentInstance.task().id).toBe('old');
        expect(fixture.nativeElement.querySelector('.schedule-save-error')).toBeNull();
    });

    it('ignores a previous account\'s pending failure after dismissal', async () => {
        await openScheduler();
        let fail!: (reason: Error) => void;
        updatePlannedDate.mockImplementationOnce(() => new Promise<void>((_, reject) => { fail = reject; }));
        scheduleButton('Today').click();
        userId.set('user-2');
        fixture.detectChanges();
        fail(new Error('old session failure'));
        await settleSchedule();
        expect(scheduler()).toBeNull();
        expect(fixture.nativeElement.querySelector('.schedule-save-error')).toBeNull();
        expect(component['scheduleSaving']()).toBe(false);
    });

    it('dismisses when live task state invalidates its original visible location', async () => {
        await openScheduler();
        tasks.update(items => items.map(t => t.id === 'unscheduled' ? { ...t, planned_date: '2026-11-10' } : t));
        await settleSchedule();
        expect(scheduler()).toBeNull();
        expect(updatePlannedDate).not.toHaveBeenCalled();
    });

    it('shows bulk actions only in the planning columns', () => {
        fixture.detectChanges();
        expect(fixture.nativeElement.textContent).not.toContain('Reschedule for today');
        expect(fixture.nativeElement.textContent).not.toContain("Clear Today's Schedule");
        component['setTodayLayout']('planning');
        fixture.detectChanges();
        expect(fixture.nativeElement.textContent).toContain('Reschedule for today');
        expect(fixture.nativeElement.querySelector('[aria-labelledby="today-heading"] .today-board__column-header').textContent)
            .toContain("Clear Today's Schedule");
        expect(fixture.nativeElement.querySelector('[aria-labelledby="unscheduled-heading"]').textContent)
            .toContain('Reschedule for today');
    });

    it('reschedules only open overdue tasks and preserves due dates', async () => {
        component['setTodayLayout']('planning');
        await component['rescheduleOverdueToToday']();
        expect(updatePlannedDate.mock.calls.map(([t, date]) => [t.id, date])).toEqual([
            ['old', '2026-11-05'], ['due-only', '2026-11-05'],
        ]);
        expect(tasks().find(t => t.id === 'due-only')?.due_date).toBe('2026-11-02');
        expect(component['overdueTasks']()).toEqual([]);
    });

    it('stops after a failed save and reports partial progress', async () => {
        updatePlannedDate.mockImplementationOnce(async () => {}).mockRejectedValueOnce(new Error('offline'));
        component['setTodayLayout']('planning');
        await component['rescheduleOverdueToToday']();
        expect(component['overdueRescheduleError']()).toContain('Rescheduled 1 of 2 tasks');
        expect(component['reschedulingOverdue']()).toBe(false);
    });

    it('does not reschedule from focus mode or submit twice while saving', async () => {
        await component['rescheduleOverdueToToday']();
        expect(updatePlannedDate).not.toHaveBeenCalled();
        component['setTodayLayout']('planning');
        let finish!: () => void;
        updatePlannedDate.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
        const saving = component['rescheduleOverdueToToday']();
        await component['rescheduleOverdueToToday']();
        expect(updatePlannedDate).toHaveBeenCalledTimes(1);
        finish();
        await saving;
        expect(updatePlannedDate).toHaveBeenCalledTimes(2);
    });

    it('reschedules only open unscheduled tasks to today', async () => {
        component['setTodayLayout']('planning');
        await component['rescheduleUnscheduledToToday']();
        expect(updatePlannedDate.mock.calls.map(([t, date]) => [t.id, date])).toEqual([
            ['also-unscheduled', '2026-11-05'], ['unscheduled', '2026-11-05'],
        ]);
        expect(component['unscheduledTasks']()).toEqual([]);
        expect(tasks().find(t => t.id === 'done-unscheduled')?.planned_date).toBeNull();
        expect(component['overdueTasks']()).toHaveLength(2);
    });

    it('reports partial progress in the Unscheduled column when saving fails', async () => {
        updatePlannedDate.mockImplementationOnce(async () => {}).mockRejectedValueOnce(new Error('offline'));
        component['setTodayLayout']('planning');
        await component['rescheduleUnscheduledToToday']();
        expect(component['unscheduledRescheduleError']()).toContain('Rescheduled 1 of 2 tasks');
        expect(component['overdueRescheduleError']()).toBeNull();
        expect(component['reschedulingUnscheduled']()).toBe(false);
    });

    it('blocks Unscheduled in focus mode and prevents overlapping bulk actions', async () => {
        await component['rescheduleUnscheduledToToday']();
        expect(updatePlannedDate).not.toHaveBeenCalled();
        component['setTodayLayout']('planning');
        let finish!: () => void;
        updatePlannedDate.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
        const saving = component['rescheduleUnscheduledToToday']();
        await component['rescheduleUnscheduledToToday']();
        await component['rescheduleOverdueToToday']();
        expect(updatePlannedDate).toHaveBeenCalledTimes(1);
        finish();
        await saving;
        expect(updatePlannedDate).toHaveBeenCalledTimes(2);
    });

    it('clears planned dates only for open Today tasks while preserving due dates', async () => {
        tasks.set([
            task('planned-only', '2026-11-05'),
            task('due-today', '2026-11-05', { due_date: '2026-11-05' }),
            task('due-later', '2026-11-05', { due_date: '2026-11-12' }),
            task('due-only', null, { due_date: '2026-11-05' }),
            task('done-today', '2026-11-05', { is_done: true }),
            task('future', '2026-11-12'),
        ]);
        component['setTodayLayout']('planning');
        await component['clearTodaySchedule']();
        expect(updatePlannedDate.mock.calls.map(([t, date]) => [t.id, date])).toEqual([
            ['due-later', null], ['due-today', null], ['planned-only', null],
        ]);
        expect(tasks().find(t => t.id === 'due-today')?.due_date).toBe('2026-11-05');
        expect(tasks().find(t => t.id === 'due-later')?.due_date).toBe('2026-11-12');
        expect(component['todayTasks']().map(t => t.id)).toEqual(['due-only', 'due-today']);
        expect(tasks().find(t => t.id === 'done-today')?.planned_date).toBe('2026-11-05');
        expect(tasks().find(t => t.id === 'future')?.planned_date).toBe('2026-11-12');
        expect(component['clearableTodayTasks']()).toEqual([]);
    });

    it('reports failed clearing and restores the bulk action state', async () => {
        updatePlannedDate.mockRejectedValueOnce(new Error('offline'));
        component['setTodayLayout']('planning');
        await component['clearTodaySchedule']();
        expect(component['clearTodayError']()).toContain('Cleared planned dates for 0 of 1 tasks');
        expect(component['bulkScheduleBusy']()).toBe(false);
        expect(tasks().find(t => t.id === 'today')?.planned_date).toBe('2026-11-05');
    });

    it('blocks clearing in focus mode and other bulk actions while clearing', async () => {
        await component['clearTodaySchedule']();
        expect(updatePlannedDate).not.toHaveBeenCalled();
        component['setTodayLayout']('planning');
        let finish!: () => void;
        updatePlannedDate.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
        const saving = component['clearTodaySchedule']();
        await component['clearTodaySchedule']();
        await component['rescheduleUnscheduledToToday']();
        await component['rescheduleOverdueToToday']();
        expect(updatePlannedDate).toHaveBeenCalledTimes(1);
        finish();
        await saving;
        expect(component['bulkScheduleBusy']()).toBe(false);
    });
    for (const action of ['completion', 'assignment', 'deletion'] as const) {
        it(`handles rejected ${action} from the UI while keeping the store failure visible`, async () => {
            let fail!: (error: Error) => void;
            const request = new Promise<void>((_resolve, reject) => { fail = reject; });
            const operation = { completion: toggleDone, assignment: updateProject, deletion: remove }[action];
            operation.mockImplementationOnce(async () => {
                try { await request; } catch (error) { storeError.set((error as Error).message); throw error; }
            });
            const list = todayList().componentInstance as TaskListComponent;
            const current = tasks().find(item => item.id === 'today')!;
            if (action === 'completion') list.toggleDone.emit(current);
            else if (action === 'assignment') list.projectChange.emit({ task: current, projectId: 'project-1' });
            else {
                const confirmations = fixture.debugElement.injector.get(ConfirmationService);
                const confirm = vi.spyOn(confirmations, 'confirm');
                list.remove.emit(current.id); confirm.mock.calls[0][0].accept!();
            }
            fail(new Error('Network unavailable')); await fixture.whenStable(); fixture.detectChanges();
            expect(operation).toHaveBeenCalledTimes(1);
            expect(fixture.nativeElement.querySelector('app-tasks-header')?.textContent).toContain('Network unavailable');
        });
    }

    it('shows actionable feedback for an ordering calculation failure before persistence', async () => {
        const current = task('today', '2026-11-05');
        const neighbor = task('neighbor', '2026-11-05', { planned_position: null });
        tasks.set([current, neighbor]); fixture.detectChanges();
        (todayList().componentInstance as TaskListComponent).taskReordered.emit({
            task: current, previousIndex: 0, currentIndex: 1, tasks: [current, neighbor], field: 'planned_position',
        });
        await fixture.whenStable(); fixture.detectChanges();
        expect(updateTaskPosition).not.toHaveBeenCalled();
        expect(fixture.nativeElement.querySelector('app-tasks-header')?.textContent).toMatch(/Could not reorder.*try again/i);
    });

    for (const action of ['completion', 'assignment', 'deletion'] as const) {
        it(`permits a successful ${action} retry after failure without a duplicate error message`, async () => {
            const operation = { completion: toggleDone, assignment: updateProject, deletion: remove }[action];
            operation.mockRejectedValueOnce(new Error('Supabase denied'));
            const list = todayList().componentInstance as TaskListComponent;
            const current = tasks().find(item => item.id === 'today')!;
            const invoke = () => {
                if (action === 'completion') list.toggleDone.emit(current);
                else if (action === 'assignment') list.projectChange.emit({ task: current, projectId: null });
                else {
                    const confirm = vi.spyOn(fixture.debugElement.injector.get(ConfirmationService), 'confirm');
                    list.remove.emit(current.id); confirm.mock.calls.at(-1)![0].accept!();
                }
            };
            invoke(); await fixture.whenStable(); fixture.detectChanges();
            expect(fixture.nativeElement.querySelectorAll('app-tasks-header [role="alert"]')).toHaveLength(1);
            expect(fixture.nativeElement.querySelector('app-tasks-header')?.textContent).toMatch(/Could not .*try again/i);
            invoke(); await fixture.whenStable(); fixture.detectChanges();
            expect(operation).toHaveBeenCalledTimes(2);
            expect(fixture.nativeElement.querySelector('app-tasks-header [role="alert"]')).toBeNull();
        });
    }

    for (const change of ['account', 'navigation'] as const) {
        it(`ignores late completion feedback after ${change}`, async () => {
            let fail!: (error: Error) => void;
            const request = new Promise<void>((_resolve, reject) => { fail = reject; });
            toggleDone.mockReturnValueOnce(request);
            (todayList().componentInstance as TaskListComponent).toggleDone.emit(tasks().find(item => item.id === 'today')!);
            if (change === 'account') { userId.set('other'); fixture.detectChanges(); }
            else await TestBed.inject(Router).navigateByUrl('/');
            fail(new Error('Obsolete failure')); await fixture.whenStable(); fixture.detectChanges();
            expect(fixture.nativeElement.querySelector('app-tasks-header [role="alert"]')).toBeNull();
        });
    }

    it('rejects an obsolete delete confirmation after an account switch', async () => {
        const confirm = vi.spyOn(fixture.debugElement.injector.get(ConfirmationService), 'confirm');
        (todayList().componentInstance as TaskListComponent).remove.emit('today');
        const accept = confirm.mock.calls[0][0].accept!;
        userId.set('other'); accept(); await fixture.whenStable();
        expect(remove).not.toHaveBeenCalled();
    });

    it('recovers ordering feedback by refreshing task data without automatically replaying the reorder', async () => {
        const current = task('today', '2026-11-05'); const neighbor = task('neighbor', '2026-11-05', { planned_position: null });
        tasks.set([current, neighbor]); fixture.detectChanges();
        (todayList().componentInstance as TaskListComponent).taskReordered.emit({ task: current, previousIndex: 0, currentIndex: 1, tasks: [current, neighbor], field: 'planned_position' });
        await fixture.whenStable(); fixture.detectChanges();
        let finish!: () => void;
        refreshTasks.mockImplementationOnce(async () => { loading.set(true); await new Promise<void>(resolve => { finish = resolve; }); loading.set(false); });
        const retry = fixture.nativeElement.querySelector('p-button[label="Refresh task list"] button') as HTMLButtonElement;
        expect(retry).toBeTruthy(); retry.click(); retry.click(); fixture.detectChanges();
        expect(refreshTasks).toHaveBeenCalledTimes(1);
        finish(); await fixture.whenStable(); fixture.detectChanges();
        expect(updateTaskPosition).not.toHaveBeenCalled();
        expect(fixture.nativeElement.querySelector('app-tasks-header [role="alert"]')).toBeNull();
    });

    it('catches a failed task refresh and keeps a retry action available', async () => {
        storeError.set('Initial load failed'); fixture.detectChanges();
        refreshTasks.mockImplementationOnce(async () => { storeError.set(null); throw new Error('Offline'); });
        fixture.nativeElement.querySelector('p-button[label="Refresh task list"] button').click();
        await fixture.whenStable(); fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('app-tasks-header')?.textContent).toMatch(/Could not refresh tasks.*try again/i);
        expect(fixture.nativeElement.querySelector('p-button[label="Refresh task list"]')).toBeTruthy();
    });

    it('shows rejected drop feedback even when validation failed before the store recorded an error', async () => {
        updatePlannedDate.mockRejectedValueOnce(new Error('Invalid insertion boundary'));
        (todayList().componentInstance as TaskListComponent).taskDropped.emit({ task: tasks().find(item => item.id === 'old')!, plannedDate: '2026-11-05' });
        await fixture.whenStable(); fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('app-tasks-header')?.textContent).toMatch(/Could not reschedule.*try again/i);
    });

    it('opens Repeat from the task menu and closes only after the store conversion resolves', async () => {
        syncConfig.recurrenceReadEnabled = true;
        fixture.destroy();
        fixture = TestBed.createComponent(TasksPage);
        component = fixture.componentInstance;
        fixture.componentRef.setInput('view', 'today');
        fixture.detectChanges();
        const row = todayList().query(By.directive(TaskRowComponent));
        const trigger = row.nativeElement.querySelector('.more-actions-btn') as HTMLButtonElement;
        trigger.click();
        fixture.detectChanges();
        await fixture.whenStable();
        const repeat = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"] a')).find(
            (item) => item.textContent?.trim() === 'Repeat…',
        )!;
        repeat.click();
        fixture.detectChanges();
        await fixture.whenStable();

        expect(fixture.nativeElement.querySelector('app-repeat-editor')).toBeTruthy();
        expect(fixture.nativeElement.querySelector('.add-task-button')).toBeTruthy();
        fixture.nativeElement.querySelector('.repeat-editor__button--primary').click();
        await fixture.whenStable();
        fixture.detectChanges();

        expect(convertTaskToRecurring).toHaveBeenCalledWith(
            'today',
            expect.objectContaining({ mode: 'fixed', anchorDate: '2026-11-05', dateField: 'planned_date' }),
        );
        expect(fixture.nativeElement.querySelector('app-repeat-editor')).toBeNull();
        expect(document.activeElement).toBe(trigger);
    });

    it('cancels the repeat draft without writing and restores focus to the task menu trigger', async () => {
        syncConfig.recurrenceReadEnabled = true;
        fixture.destroy();
        fixture = TestBed.createComponent(TasksPage);
        component = fixture.componentInstance;
        fixture.componentRef.setInput('view', 'today');
        fixture.detectChanges();

        const trigger = todayList().query(By.directive(TaskRowComponent)).nativeElement.querySelector(
            '.more-actions-btn',
        ) as HTMLButtonElement;
        trigger.click();
        fixture.detectChanges();
        await fixture.whenStable();
        Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"] a'))
            .find((item) => item.textContent?.trim() === 'Repeat…')!
            .click();
        fixture.detectChanges();
        await fixture.whenStable();
        fixture.nativeElement.querySelector('.repeat-editor__button:not(.repeat-editor__button--primary)').click();
        await fixture.whenStable();
        fixture.detectChanges();

        expect(fixture.nativeElement.querySelector('app-repeat-editor')).toBeNull();
        expect(convertTaskToRecurring).not.toHaveBeenCalled();
        expect(retryRecurringTaskConversion).not.toHaveBeenCalled();
        expect(document.activeElement).toBe(trigger);
    });

    it('keeps the retry interface when the uncertain conversion becomes linked and retries its original identity', async () => {
        syncConfig.recurrenceReadEnabled = true;
        fixture.destroy();
        fixture = TestBed.createComponent(TasksPage);
        component = fixture.componentInstance;
        fixture.componentRef.setInput('view', 'today');
        fixture.detectChanges();
        let pendingConversion = false;
        hasPendingRecurringTaskConversion.mockImplementation(() => pendingConversion);
        convertTaskToRecurring.mockImplementationOnce(async () => {
            pendingConversion = true;
            throw new Error('Network result is uncertain.');
        });

        const trigger = todayList().query(By.directive(TaskRowComponent)).nativeElement.querySelector(
            '.more-actions-btn',
        ) as HTMLButtonElement;
        trigger.click();
        fixture.detectChanges();
        await fixture.whenStable();
        Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"] a'))
            .find((item) => item.textContent?.trim() === 'Repeat…')!
            .click();
        fixture.detectChanges();
        await fixture.whenStable();
        fixture.nativeElement.querySelector('.repeat-editor__button--primary').click();
        await fixture.whenStable();
        fixture.detectChanges();

        expect(fixture.nativeElement.querySelector('app-repeat-editor')).toBeTruthy();
        expect(fixture.nativeElement.querySelector('[role="alert"]')?.textContent).toContain(
            'Network result is uncertain',
        );
        tasks.update((items) => items.map((item) =>
            item.id === 'today' ? { ...item, recurring_series_id: 'series-1' } as Task : item,
        ));
        await fixture.whenStable();
        fixture.detectChanges();

        expect(fixture.nativeElement.querySelector('app-repeat-editor')).toBeTruthy();
        expect(fixture.nativeElement.querySelector('.repeat-editor__button--primary')).toBeNull();
        const retry = Array.from(document.querySelectorAll<HTMLButtonElement>('.repeat-editor__button'))
            .find((button) => button.textContent?.trim() === 'Retry original request');
        expect(retry).toBeTruthy();
        retry!.click();
        await fixture.whenStable();
        fixture.detectChanges();

        expect(convertTaskToRecurring).toHaveBeenCalledOnce();
        expect(retryRecurringTaskConversion).toHaveBeenCalledWith('today');
        expect(fixture.nativeElement.querySelector('app-repeat-editor')).toBeNull();
    });

    it('keeps an explicit retry for an archived Skip whose task is absent from the working set', async () => {
        syncConfig.recurrenceReadEnabled = true;
        pendingRecurringTaskRecoveries.mockReturnValue([
            { taskId: 'archived-occurrence', operation: 'skip', status: 'unresolved' },
        ]);
        fixture.destroy();
        fixture = TestBed.createComponent(TasksPage);
        component = fixture.componentInstance;
        fixture.componentRef.setInput('view', 'today');
        fixture.detectChanges();

        const recovery = fixture.nativeElement.querySelector(
            '[aria-label="Pending recurring task changes"]',
        );
        expect(recovery.textContent).toContain('original task or occurrence');
        expect(recovery.textContent).not.toContain('archived-occurrence');
        const retry = recovery.querySelector('button') as HTMLButtonElement;
        expect(retry.textContent).toContain('Retry original change');
        retry.click();
        await fixture.whenStable();

        expect(retryRecurringOccurrenceOutcome).toHaveBeenCalledWith('archived-occurrence');
        expect(skipRecurringOccurrence).not.toHaveBeenCalled();
    });

    it('confirms Skip with completion-based meaning and rechecks the coherent series before writing', async () => {
        syncConfig.recurrenceReadEnabled = true;
        setRecurringSnapshot('after_completion', 'active');
        fixture.detectChanges();
        const confirm = vi.spyOn(fixture.debugElement.injector.get(ConfirmationService), 'confirm');
        const trigger = todayList().nativeElement.querySelector('.more-actions-btn') as HTMLButtonElement;
        trigger.click();
        fixture.detectChanges();
        await fixture.whenStable();
        Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"] a'))
            .find((item) => item.textContent?.trim() === 'Skip occurrence')!
            .click();
        expect(confirm.mock.calls.at(-1)?.[0].message).toContain(
            'may create a successor if its current rule has another eligible occurrence',
        );
        confirm.mock.calls.at(-1)![0].accept!();
        await fixture.whenStable();
        expect(skipRecurringOccurrence).toHaveBeenCalledWith('today');
    });

    it('rejects a pending lifecycle confirmation after same-account reauthentication', async () => {
        syncConfig.recurrenceReadEnabled = true;
        setRecurringSnapshot('fixed', 'active');
        fixture.detectChanges();
        const confirm = vi.spyOn(fixture.debugElement.injector.get(ConfirmationService), 'confirm');
        const trigger = todayList().nativeElement.querySelector('.more-actions-btn') as HTMLButtonElement;
        trigger.click();
        fixture.detectChanges();
        await fixture.whenStable();
        Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"] a'))
            .find((item) => item.textContent?.trim() === 'Skip occurrence')!
            .click();
        const accept = confirm.mock.calls.at(-1)![0].accept!;

        sessionGeneration.update((generation) => generation + 1);
        fixture.detectChanges();
        accept();
        await fixture.whenStable();

        expect(skipRecurringOccurrence).not.toHaveBeenCalled();
    });

    it('closes a repeat draft after same-account reauthentication', async () => {
        syncConfig.recurrenceReadEnabled = true;
        fixture.destroy();
        fixture = TestBed.createComponent(TasksPage);
        component = fixture.componentInstance;
        fixture.componentRef.setInput('view', 'today');
        fixture.detectChanges();
        const trigger = todayList().query(By.directive(TaskRowComponent)).nativeElement.querySelector(
            '.more-actions-btn',
        ) as HTMLButtonElement;
        trigger.click();
        fixture.detectChanges();
        await fixture.whenStable();
        Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"] a'))
            .find((item) => item.textContent?.trim() === 'Repeat…')!
            .click();
        fixture.detectChanges();
        await fixture.whenStable();
        expect(fixture.nativeElement.querySelector('app-repeat-editor')).toBeTruthy();

        sessionGeneration.update((generation) => generation + 1);
        fixture.detectChanges();

        expect(fixture.nativeElement.querySelector('app-repeat-editor')).toBeNull();
        expect(convertTaskToRecurring).not.toHaveBeenCalled();
    });

    it('shows dismissible restore information only after a recurring restoration succeeds', async () => {
        syncConfig.recurrenceReadEnabled = true;
        const completed = task('done', null, {
            is_done: true,
            completed_at: '2026-11-05T18:00:00.000Z',
            recurring_series_id: 'series-1',
            recurrence_outcome: 'completed',
        } as Partial<Task>);
        tasks.set([completed]);
        fixture.detectChanges();
        expandCompleted();
        (fixture.debugElement.query(By.css('.completed-subgroup app-task-list')).componentInstance as TaskListComponent)
            .toggleDone.emit(completed);
        await fixture.whenStable();
        fixture.detectChanges();

        expect(toggleDone).toHaveBeenCalledWith(completed);
        expect(fixture.nativeElement.querySelector('[role="status"]')?.textContent).toContain(
            'Other occurrences and the repetition schedule are unchanged',
        );
        fixture.nativeElement.querySelector('[role="status"] button').click();
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('[role="status"]')).toBeNull();
    });

    it('opens fixed rule editing from coherent metadata without allowing a basis switch', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-12-10T12:00:00.000Z'));
        syncConfig.recurrenceReadEnabled = true;
        setRecurringSnapshot('fixed', 'active');
        fixture.detectChanges();
        const trigger = todayList().nativeElement.querySelector('.more-actions-btn') as HTMLButtonElement;
        trigger.click();
        fixture.detectChanges();
        await fixture.whenStable();
        Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"] a'))
            .find((item) => item.textContent?.trim() === 'Edit repetition')!
            .click();
        fixture.detectChanges();
        await fixture.whenStable();

        expect(fixture.nativeElement.querySelector('app-repeat-editor')).toBeTruthy();
        expect(fixture.nativeElement.querySelector('[aria-labelledby="repeat-basis-label"]')).toBeNull();
        expect(fixture.nativeElement.textContent).toContain('First future occurrence');
        expect(fixture.nativeElement.textContent).toContain('Existing outstanding occurrences and their expiry dates stay unchanged');
        expect(reviseFixedRecurringRule).not.toHaveBeenCalled();

        const editor = fixture.debugElement.query(By.css('app-repeat-editor')).componentInstance;
        editor['changeFirstOccurrenceDate'](new Date(2026, 11, 10));
        fixture.detectChanges();
        Array.from(fixture.nativeElement.querySelectorAll('.repeat-editor__button') as NodeListOf<HTMLButtonElement>)
            .find((button) => button.textContent?.trim() === 'Save future rule')!
            .click();
        await fixture.whenStable();
        expect(reviseFixedRecurringRule).toHaveBeenCalledWith(
            'series-1',
            '2026-12-10',
            expect.objectContaining({ mode: 'fixed', anchorDate: '2026-11-05', weekdays: [4] }),
            expect.objectContaining({
                currentRuleId: 'rule-1',
                state: 'active',
                mode: 'fixed',
                requireSameHead: false,
            }),
        );
    });

    it('requires an explicit date when resuming a headless completion-based series', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-12-10T12:00:00.000Z'));
        syncConfig.recurrenceReadEnabled = true;
        setRecurringSnapshot('after_completion', 'paused');
        fixture.detectChanges();
        const trigger = todayList().nativeElement.querySelector('.more-actions-btn') as HTMLButtonElement;
        trigger.click();
        fixture.detectChanges();
        await fixture.whenStable();
        Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"] a'))
            .find((item) => item.textContent?.trim() === 'Resume repetition')!
            .click();
        fixture.detectChanges();
        await fixture.whenStable();

        expect(fixture.nativeElement.querySelector('#repeat-first-occurrence')).toBeTruthy();
        expect(fixture.nativeElement.textContent).toContain('Restart date');
        expect(fixture.nativeElement.textContent).toContain('A successful Resume creates the first pending occurrence on this date');
        const editor = fixture.debugElement.query(By.css('app-repeat-editor')).componentInstance;
        editor['changeFirstOccurrenceDate'](new Date(2026, 11, 10));
        fixture.detectChanges();
        Array.from(fixture.nativeElement.querySelectorAll('.repeat-editor__button') as NodeListOf<HTMLButtonElement>)
            .find((button) => button.textContent?.trim() === 'Resume repetition')!
            .click();
        await fixture.whenStable();
        expect(resumeCompletionRecurringSeries).toHaveBeenCalledWith('series-1', {
            kind: 'restart_headless',
            restartDate: '2026-12-10',
            rule: expect.objectContaining({ mode: 'after_completion' }),
        }, expect.objectContaining({
            currentRuleId: 'rule-1',
            state: 'paused',
            advancingTaskId: null,
            requireSameHead: true,
        }));
    });

    it('keeps a paused headless series discoverable and pages the bounded management contract', async () => {
        syncConfig.recurrenceReadEnabled = true;
        fixture.componentRef.setInput('view', 'recurring');
        setRecurringSnapshot('fixed', 'paused');
        tasks.set([]);
        const current = recurrenceServerSnapshot()!;
        const series = { ...current.series[0], template_title: 'Quarterly garage check' };
        recurrenceServerSnapshot.set({
            ...current,
            tasks: [],
            series: [],
            rules: [],
            managementPage: {
                series: [series],
                currentRuleVersions: current.rules,
                pageSize: 50,
                hasMore: true,
                nextCursor: 'series-1',
            },
        });
        expect(component['recurrenceEnabled']).toBe(true);
        expect(component['recurringManagementPage']()).toBeTruthy();
        fixture.detectChanges();

        const manager = fixture.nativeElement.querySelector('app-recurring-series-management') as HTMLElement;
        expect(manager).toBeTruthy();
        expect(manager.textContent).toContain('Quarterly garage check');
        expect(manager.textContent).toContain('More schedules are available');
        manager.querySelector('.series-management__menu-button')!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        await fixture.whenStable();
        (Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"] a')).find((item) =>
            item.textContent?.includes('Resume repetition'),
        ) as HTMLElement).click();
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('app-repeat-editor')).toBeTruthy();
        expect(fixture.nativeElement.textContent).toContain('Quarterly garage check');
        fixture.nativeElement.querySelector('.repeat-editor__button:not(.repeat-editor__button--primary)').click();
        fixture.detectChanges();

        Array.from(manager.querySelectorAll('button')).find((button: HTMLButtonElement) => button.textContent?.includes('Next'))!.click();
        await fixture.whenStable();
        expect(refreshRecurringManagementPage).toHaveBeenCalledExactlyOnceWith('series-1');
        expect(manager.textContent).toContain('Page 2');
        Array.from(manager.querySelectorAll('button')).find((button: HTMLButtonElement) => button.textContent?.includes('Previous'))!.click();
        await fixture.whenStable();
        expect(refreshRecurringManagementPage).toHaveBeenLastCalledWith(null);
        expect(manager.textContent).toContain('Page 1');
    });

    it('keeps the management interface off ordinary task pages when recurrence is enabled', () => {
        syncConfig.recurrenceReadEnabled = true;
        setRecurringSnapshot('fixed', 'active');
        fixture.detectChanges();

        expect(fixture.nativeElement.querySelector('app-recurring-series-management')).toBeNull();
        expect(fixture.nativeElement.textContent).not.toContain('Loading more repetition schedules');
    });

    it('renders the unavailable state without instantiating the ordinary task list', () => {
        fixture.componentRef.setInput('view', 'recurring');
        fixture.detectChanges();

        expect(fixture.nativeElement.querySelector('.open-group')).toBeNull();
        expect(fixture.nativeElement.querySelector('app-task-list')).toBeNull();
        expect(fixture.nativeElement.textContent).toContain(
            'Recurring task management is unavailable in this environment.',
        );
        expect(fixture.nativeElement.querySelector('app-recurring-series-management')).toBeNull();
    });

    it('keeps shared recovery and refresh controls visible in Recurring Tasks', () => {
        syncConfig.recurrenceReadEnabled = true;
        pendingRecurringTaskRecoveries.mockReturnValue([
            {
                kind: 'series',
                seriesId: 'headless-series',
                operation: 'resume',
                status: 'unresolved',
                seriesTitle: 'Annual review',
            },
        ]);
        storeError.set('Recurring schedule read failed');
        fixture.componentRef.setInput('view', 'recurring');
        mutating.set(true);
        fixture.detectChanges();
        mutating.set(false);
        fixture.detectChanges();

        expect(fixture.nativeElement.querySelector('app-task-list')).toBeNull();
        expect(fixture.nativeElement.querySelector('.open-group')).toBeNull();
        expect(
            fixture.nativeElement.querySelector('[aria-label="Pending recurring task changes"]')
                ?.textContent,
        ).toContain('Annual review');
        expect(fixture.nativeElement.textContent).toContain(
            'Repetition schedules are unavailable until the task list refreshes.',
        );
        expect(
            Array.from(
                fixture.nativeElement.querySelectorAll('button') as NodeListOf<HTMLButtonElement>,
            ).some((button) =>
                button.textContent?.includes('Refresh task list'),
            ),
        ).toBe(true);
        expect(fixture.nativeElement.querySelector('app-recurring-series-management')).toBeNull();
    });

    it('shows a failed first management read as an error with an explicit retry', async () => {
        syncConfig.recurrenceReadEnabled = true;
        fixture.componentRef.setInput('view', 'recurring');
        refreshRecurringManagementPage.mockRejectedValueOnce(new Error('Offline'));
        await component['loadRecurringSeriesPage'](null, 0, [null]);
        fixture.detectChanges();

        expect(fixture.nativeElement.querySelector('app-task-list')).toBeNull();
        expect(fixture.nativeElement.querySelector('app-recurring-series-management')).toBeNull();
        expect(fixture.nativeElement.querySelector('[role="alert"]')?.textContent).toContain(
            'Could not load more repetition schedules.',
        );
        expect(
            Array.from(
                fixture.nativeElement.querySelectorAll('button') as NodeListOf<HTMLButtonElement>,
            ).some((button) =>
                button.textContent?.includes('Retry loading repetition schedules'),
            ),
        ).toBe(true);
    });

    it('keeps the last successful management page visible and reports a failed next page', async () => {
        syncConfig.recurrenceReadEnabled = true;
        setRecurringSnapshot('fixed', 'active');
        fixture.componentRef.setInput('view', 'recurring');
        refreshRecurringManagementPage.mockRejectedValueOnce(new Error('Offline'));
        await component['loadRecurringSeriesPage']('next-page', 1, [null, 'next-page']);
        fixture.detectChanges();

        const manager = fixture.nativeElement.querySelector(
            'app-recurring-series-management',
        ) as HTMLElement;
        expect(manager).toBeTruthy();
        expect(manager.textContent).toContain('Page 1');
        expect(manager.textContent).not.toContain('Page 2');
        expect(fixture.nativeElement.querySelector('[role="alert"]')?.textContent).toContain(
            'Could not load more repetition schedules.',
        );
        expect(fixture.nativeElement.querySelector('app-task-list')).toBeNull();
    });

    it('invalidates pending materialized action handoffs on route, session, and page destruction', async () => {
        const handoff = {
            requestId: 'handoff-1', taskId: 'materialized', seriesId: 'series-1',
            ruleVersionId: 'rule-1', slotIndex: 1, originalScheduledDate: '2026-11-05',
            sessionGeneration: 0, route: '/', action: 'edit' as const, dateField: 'planned_date' as const,
        };
        const router = fixture.debugElement.injector.get(Router);
        component['materializedTaskAction'].set(handoff);
        await router.navigateByUrl('/tasks/inbox').catch(() => false);
        fixture.detectChanges();
        expect(component['materializedTaskAction']()).toBeNull();

        component['materializedTaskAction'].set({ ...handoff, route: router.url });
        sessionGeneration.set(1);
        fixture.detectChanges();
        expect(component['materializedTaskAction']()).toBeNull();

        sessionGeneration.set(0);
        component['materializedTaskAction'].set(handoff);
        fixture.destroy();
        expect(component['materializedTaskAction']()).toBeNull();
    });

    it('uses the existing explicit Keep confirmation for recurring scheduling', async () => {
        syncConfig.recurrenceReadEnabled = true;
        const recurring = {
            ...task('today', '2026-11-05'),
            recurring_series_id: 'series-1',
            recurrence_rule_id: 'rule-1',
            recurrence_outcome: 'pending',
        } as Task;
        tasks.set([recurring]);
        updatePlannedDate.mockRejectedValueOnce(
            new RecurringRescheduleKeepConfirmationRequiredError('planned_date', '2026-11-12'),
        );
        const confirm = vi.spyOn(fixture.debugElement.injector.get(ConfirmationService), 'confirm');
        await component['persistSchedule'](recurring, {
            field: 'planned_date',
            date: '2026-11-12',
        });
        expect(confirm.mock.calls.at(-1)?.[0].message).toContain('will stay outstanding');
        confirm.mock.calls.at(-1)![0].accept!();
        await fixture.whenStable();
        expect(confirmRecurringOccurrenceKeep).toHaveBeenCalledWith(
            'today',
            'planned_date',
            '2026-11-12',
        );
        expect(updatePlannedDate).toHaveBeenCalledOnce();
    });

});
