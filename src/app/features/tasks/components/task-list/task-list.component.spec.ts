import { ComponentFixture, TestBed } from '@angular/core/testing';

import { TaskListComponent } from './task-list.component';
import { provideRouter } from '@angular/router';
import { By } from '@angular/platform-browser';
import { CdkDrag, CdkDropList } from '@angular/cdk/drag-drop';
import { afterEach, beforeEach, vi } from 'vitest';
import type { Task } from '@/features/tasks/models/tasks.model';
import type { ProjectedOccurrence } from '@/features/tasks/recurrence/recurrence-read.model';
import type { RecurrenceAwareWorkingSet } from '@/features/tasks/recurrence/recurrence-read.model';

describe('TaskListComponent', () => {
    let component: TaskListComponent;
    let fixture: ComponentFixture<TaskListComponent>;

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
        await TestBed.configureTestingModule({
            imports: [TaskListComponent],
            providers: [provideRouter([])],
        }).compileComponents();

        fixture = TestBed.createComponent(TaskListComponent);
        component = fixture.componentInstance;

        fixture.componentRef.setInput('tasks', []);

        await fixture.whenStable();
    });

    afterEach(() => vi.unstubAllGlobals());

    it('should create', () => {
        expect(component).toBeTruthy();
    });

    it('disables action controls for archived Missed and Skipped outcomes', () => {
        fixture.componentRef.setInput('tasks', [
            { id: 'missed', title: 'Missed', recurrence_outcome: 'missed' },
            { id: 'skipped', title: 'Skipped', recurrence_outcome: 'skipped' },
        ] as unknown as Task[]);
        fixture.detectChanges();

        const rows = fixture.debugElement.queryAll(By.css('app-task-row'));
        expect(rows).toHaveLength(2);
        expect(rows.every((row) => row.componentInstance.disabled())).toBe(true);
    });

    it('keeps recurrence context references stable until relevant snapshot inputs change', () => {
        const series = {
            id: 'series-1',
            user_id: 'owner-1',
            state: 'active',
            mode: 'fixed',
            template_title: 'Recurring task',
            template_description: null,
            template_project_id: null,
            current_rule_id: 'rule-1',
            generation_revision: 1,
            last_generated_rule_id: null,
            last_generated_index: null,
            reconciled_through: null,
            advancing_task_id: null,
            next_work_at: null,
            created_at: '2026-01-01T00:00:00Z',
            updated_at: '2026-01-01T00:00:00Z',
        } as const;
        const makeRule = (id: string, versionNo: number) => ({
            id,
            user_id: 'owner-1',
            series_id: 'series-1',
            mode: 'fixed',
            version_no: versionNo,
            definition_version: 1,
            frequency: 'week',
            interval: 1,
            weekdays: [2],
            anchor_date: '2026-01-06',
            end_date: null,
            date_field: 'planned_date',
            timezone: 'UTC',
            unfinished_policy: 'replace',
            calendar_policy: 'clamp',
            generation_from: '2026-01-06',
            generation_until: null,
            created_at: '2026-01-01T00:00:00Z',
        } as const);
        const firstRule = makeRule('rule-1', 1);
        const secondRule = makeRule('rule-2', 2);
        const recurringTask = {
            id: 'task-1',
            user_id: 'owner-1',
            title: 'Recurring task',
            recurring_series_id: 'series-1',
            recurrence_rule_id: 'rule-1',
            is_done: false,
            status: 'pending',
            completed_at: null,
        } as unknown as Task;
        const ordinaryTask = {
            id: 'task-2',
            user_id: 'owner-1',
            title: 'Ordinary task',
        } as Task;
        const snapshot = {
            ownerId: 'owner-1',
            tasks: [recurringTask, ordinaryTask],
            series: [series],
            rules: [firstRule],
            materializedSlots: [],
            projectionHorizon: { fromDate: '2026-01-01', throughDate: '2026-03-31' },
            managementPage: { series: [], currentRuleVersions: [], pageSize: 20, hasMore: false, nextCursor: null },
            resourceLimits: { maxProjectionHorizonDays: 90, managementPageSizeMax: 100, maxResponseBytes: 1_000_000, statementTimeoutMs: 5_000, workingSetTaskLimit: null },
            contractVersion: 1,
            consistency: { status: 'consistent', reasons: [] },
        } as unknown as RecurrenceAwareWorkingSet;

        fixture.componentRef.setInput('tasks', [recurringTask, ordinaryTask]);
        fixture.componentRef.setInput('recurrenceEnabled', true);
        fixture.componentRef.setInput('recurrenceSnapshot', snapshot);
        fixture.detectChanges();

        const recurringRow = fixture.debugElement.queryAll(By.css('app-task-row'))[0]
            .componentInstance as { recurrenceActionContext: () => { currentRule: { id: string } } | null };
        const ordinaryRow = fixture.debugElement.queryAll(By.css('app-task-row'))[1]
            .componentInstance as { recurrenceActionContext: () => unknown };
        const firstContext = recurringRow.recurrenceActionContext();
        expect(firstContext?.currentRule.id).toBe('rule-1');
        expect(ordinaryRow.recurrenceActionContext()).toBeNull();

        fixture.detectChanges();
        fixture.detectChanges();
        expect(recurringRow.recurrenceActionContext()).toBe(firstContext);

        const revisedSnapshot = {
            ...snapshot,
            series: [{ ...series, current_rule_id: 'rule-2', generation_revision: 2 }],
            rules: [firstRule, secondRule],
        } as unknown as RecurrenceAwareWorkingSet;
        fixture.componentRef.setInput('recurrenceSnapshot', revisedSnapshot);
        fixture.detectChanges();
        const revisedContext = recurringRow.recurrenceActionContext();
        expect(revisedContext).not.toBe(firstContext);
        expect(revisedContext?.currentRule.id).toBe('rule-2');

        fixture.componentRef.setInput('recurrenceSnapshot', {
            ...revisedSnapshot,
            consistency: { status: 'inconsistent', reasons: ['test'] },
        } as unknown as RecurrenceAwareWorkingSet);
        fixture.detectChanges();
        expect(recurringRow.recurrenceActionContext()).toBeNull();
    });

    function groupedList() {
        const task = (id: string, position: number) => ({
            id, title: id, project_id: null, planned_date: null, due_date: null,
            planned_position: position,
        }) as Task;
        const planned = [task('p1', 10), task('p2', 30)];
        const due = [task('d1', 20), task('d2', 40)];
        fixture.componentRef.setInput('tasks', [planned[0], due[0], planned[1], due[1]]);
        fixture.componentRef.setInput('groups', [
            { id: 'planned', label: 'Planned for today', tasks: planned },
            { id: 'due', label: 'Due today · Not planned', tasks: due },
        ]);
        fixture.componentRef.setInput('draggable', true);
        fixture.componentRef.setInput('sortable', true);
        fixture.componentRef.setInput('destinationDate', '2026-11-05');
        fixture.detectChanges();
        const listElement = fixture.debugElement.query(By.directive(CdkDropList));
        const list = listElement.injector.get(CdkDropList<Task[]>);
        const drags = fixture.debugElement.queryAll(By.directive(CdkDrag)).map(el => el.injector.get(CdkDrag<Task>));
        return { listElement, list, drags, planned, due };
    }

    it('rejects late CDK drops while disabled and restores existing desktop sorting', () => {
        const { listElement, list, drags } = groupedList();
        const reordered = vi.fn();
        const dropped = vi.fn();
        component.taskReordered.subscribe(reordered);
        component.taskDropped.subscribe(dropped);
        fixture.componentRef.setInput('draggable', false);
        fixture.detectChanges();
        expect(list.disabled).toBe(true);
        expect(list.sortingDisabled).toBe(true);
        expect(drags.every(drag => drag.disabled)).toBe(true);
        expect(list.enterPredicate(drags[0], list)).toBe(false);
        expect(list.sortPredicate(1, drags[0], list)).toBe(false);
        const event = { item: drags[0], previousContainer: list, container: list, previousIndex: 0, currentIndex: 1 };
        listElement.triggerEventHandler('cdkDropListDropped', event);
        listElement.triggerEventHandler('cdkDropListDropped', { ...event, previousContainer: { id: 'external' } });
        expect(reordered).not.toHaveBeenCalled();
        expect(dropped).not.toHaveBeenCalled();
        fixture.componentRef.setInput('draggable', true);
        fixture.detectChanges();
        expect(list.disabled).toBe(false);
        expect(drags.every(drag => !drag.disabled)).toBe(true);
        listElement.triggerEventHandler('cdkDropListDropped', event);
        expect(reordered).toHaveBeenCalledTimes(1);
        expect(dropped).not.toHaveBeenCalled();
    });

    it('renders visual headings within one drop list while keeping each section in its supplied order', () => {
        const { list } = groupedList();
        expect(fixture.debugElement.queryAll(By.directive(CdkDropList))).toHaveLength(1);
        expect(fixture.nativeElement.querySelectorAll('h3')).toHaveLength(2);
        expect(list.data.map(task => task.id)).toEqual(['p1', 'p2', 'd1', 'd2']);
        expect(list.getSortedItems().map(drag => drag.data.id)).toEqual(['p1', 'p2', 'd1', 'd2']);
        // A foreign CDK placeholder may be inserted inside any destination row host.
        // Hosts must not create a second layout box that swallows the list's gap.
        for (const host of fixture.nativeElement.querySelectorAll('app-task-row')) {
            expect(getComputedStyle(host).display).toBe('contents');
        }
    });

    it('sorts priorities stably within each supplied group and treats No priority as Normal', () => {
        const task = (id: string, priority_id: string | null) => ({
            id, title: id, project_id: null, planned_date: null, due_date: null, priority_id,
        }) as Task;
        const firstHigh = task('high-1', 'high');
        const normal = task('normal', 'normal');
        const unassigned = task('unassigned', null);
        const lastHigh = task('high-2', 'high');
        const laterGroup = task('later-group', 'low');
        fixture.componentRef.setInput('tasks', [firstHigh, normal, unassigned, lastHigh, laterGroup]);
        fixture.componentRef.setInput('groups', [
            { id: 'first', label: 'First group', tasks: [firstHigh, normal, unassigned, lastHigh] },
            { id: 'second', label: 'Second group', tasks: [laterGroup] },
        ]);
        fixture.componentRef.setInput('priorities', [
            { id: 'high', sort_order: 10, is_default: false, archived_at: null },
            { id: 'normal', sort_order: 20, is_default: true, archived_at: null },
            { id: 'low', sort_order: 30, is_default: false, archived_at: null },
        ]);
        fixture.componentRef.setInput('prioritySortEnabled', true);
        fixture.detectChanges();

        const rendered = fixture.debugElement.queryAll(By.css('app-task-row'))
            .map((row) => (row.componentInstance as { task: () => Task }).task().id);
        expect(rendered).toEqual(['high-1', 'high-2', 'normal', 'unassigned', 'later-group']);
    });

    it('renders projections as non-task rows outside the CDK task ordering data', () => {
        const persisted = { id: 'persisted', title: 'Persisted' } as Task;
        const projection: ProjectedOccurrence = {
            kind: 'projection',
            seriesId: 'series-1',
            ruleVersionId: 'rule-1',
            slotIndex: 3,
            slotKey: '["series-1","rule-1",3]',
            dateField: 'planned_date',
            originalScheduledDate: '2026-11-08',
            availableOn: { date: '2026-11-08', timeZone: 'UTC' },
            expiresOn: null,
            title: 'Projected task',
            description: null,
            projectId: null,
        };
        fixture.componentRef.setInput('tasks', [persisted]);
        fixture.componentRef.setInput('projections', [projection]);
        fixture.componentRef.setInput('draggable', true);
        fixture.detectChanges();

        const dropList = fixture.debugElement.query(By.directive(CdkDropList))
            .injector.get(CdkDropList<Task[]>);
        const actionRequested = vi.fn();
        component.projectedActionRequested.subscribe(actionRequested);
        fixture.nativeElement
            .querySelector('app-projected-occurrence-row button')
            .click();
        fixture.detectChanges();

        expect(dropList.data).toEqual([persisted]);
        expect(fixture.debugElement.queryAll(By.directive(CdkDrag))).toHaveLength(1);
        expect(fixture.nativeElement.textContent).toContain('Projected task');
        expect(actionRequested).toHaveBeenCalledWith(
            expect.objectContaining({ projection, action: 'complete' }),
        );
    });

    it('blocks internal sorting across sections and emits subgroup-relative reorder indices and neighbors', () => {
        const { listElement, list, drags, due } = groupedList();
        expect(list.sortPredicate(1, drags[0], list)).toBe(true);
        expect(list.sortPredicate(2, drags[0], list)).toBe(false);
        expect(list.sortPredicate(1, drags[2], list)).toBe(false);
        expect(list.sortPredicate(3, drags[2], list)).toBe(true);
        const reordered = vi.fn();
        component.taskReordered.subscribe(reordered);
        listElement.triggerEventHandler('cdkDropListDropped', {
            item: drags[2], previousContainer: list, container: list, previousIndex: 2, currentIndex: 3,
        });
        expect(reordered).toHaveBeenCalledExactlyOnceWith({
            task: due[0], previousIndex: 0, currentIndex: 1, tasks: due, field: 'planned_position',
        });
        listElement.triggerEventHandler('cdkDropListDropped', {
            item: drags[0], previousContainer: list, container: list, previousIndex: 0, currentIndex: 2,
        });
        expect(reordered).toHaveBeenCalledTimes(1);
    });

    it('keeps cross-column drops as scheduling actions regardless of the hovered visual section', () => {
        const { listElement, list } = groupedList();
        const external = { id: 'outside' } as Task;
        const drag = { data: external, dropContainer: { id: 'board-unscheduled' } } as CdkDrag<Task>;
        expect(list.enterPredicate(drag, list)).toBe(true);
        expect(list.sortPredicate(3, drag, list)).toBe(true);
        const dropped = vi.fn();
        const reordered = vi.fn();
        component.taskDropped.subscribe(dropped);
        component.taskReordered.subscribe(reordered);
        listElement.triggerEventHandler('cdkDropListDropped', {
            item: drag, previousContainer: drag.dropContainer, container: list, previousIndex: 0, currentIndex: 3,
        });
        expect(dropped).toHaveBeenCalledExactlyOnceWith({ task: external, plannedDate: '2026-11-05' });
        expect(reordered).not.toHaveBeenCalled();
    });

    it('omits empty section headings and leaves ordinary lists unrestricted', () => {
        groupedList();
        fixture.componentRef.setInput('groups', [{ id: 'empty', label: 'Empty section', tasks: [] }]);
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('h3')).toBeNull();
        expect(fixture.nativeElement.textContent).toContain('No tasks.');
        fixture.componentRef.setInput('groups', []);
        fixture.detectChanges();
        const list = fixture.debugElement.query(By.directive(CdkDropList)).injector.get(CdkDropList<Task[]>);
        const drags = list.getSortedItems();
        expect(list.data).toHaveLength(4);
        expect(list.sortPredicate(3, drags[0], list)).toBe(true);
    });

    function allowPlanning() {
        fixture.componentRef.setInput('planningTransition', {
            sourceGroupId: 'due', targetGroupId: 'planned', plannedDate: '2026-11-05',
        });
        fixture.detectChanges();
    }

    function endTargetPoint() {
        const target = fixture.nativeElement.querySelector('.list__planning-target');
        vi.spyOn(target, 'getBoundingClientRect').mockReturnValue({ left: 0, right: 200, top: 100, bottom: 140, width: 200, height: 40 });
        return { x: 50, y: 120 };
    }

    it.each([
        ['beginning', 0, null, 'p1'],
        ['middle', 1, 'p1', 'p2'],
        ['end', 2, 'p2', null],
    ])('plans a due-only task at the %s using task indices rather than heading indices', (where, index, previous, next) => {
        const { listElement, list, drags, due } = groupedList();
        allowPlanning();
        expect(list.sortPredicate(0, drags[2], list)).toBe(true);
        expect(list.sortPredicate(2, drags[0], list)).toBe(false);
        const dropped = vi.fn();
        const reordered = vi.fn();
        component.taskDropped.subscribe(dropped);
        component.taskReordered.subscribe(reordered);
        listElement.triggerEventHandler('cdkDropListDropped', {
            item: drags[2], previousContainer: list, container: list, previousIndex: 2, currentIndex: index,
            dropPoint: where === 'end' ? endTargetPoint() : { x: 50, y: 20 },
        });
        expect(dropped).toHaveBeenCalledExactlyOnceWith({
            task: due[0], plannedDate: '2026-11-05', placement: { previousTaskId: previous, nextTaskId: next },
        });
        expect(reordered).not.toHaveBeenCalled();
        // Headings and the end target are not registered as draggables.
        expect(list.getSortedItems()).toHaveLength(4);
    });

    it('makes an empty Planned section reachable even when the only task retains CDK index zero', () => {
        const { listElement, list, drags, due } = groupedList();
        fixture.componentRef.setInput('groups', [
            { id: 'planned', label: 'Planned for today', tasks: [] },
            { id: 'due', label: 'Due today · Not planned', tasks: [due[0]] },
        ]);
        allowPlanning();
        const dropped = vi.fn();
        component.taskDropped.subscribe(dropped);
        expect(fixture.nativeElement.querySelector('.list__planning-target').textContent).toContain('Planned for today');
        listElement.triggerEventHandler('cdkDropListDropped', {
            item: drags[2], previousContainer: list, container: list, previousIndex: 0, currentIndex: 0,
            dropPoint: endTargetPoint(),
        });
        expect(dropped).toHaveBeenCalledExactlyOnceWith({
            task: due[0], plannedDate: '2026-11-05', placement: { previousTaskId: null, nextTaskId: null },
        });
    });

    it('does not plan an unchanged Due drop or reverse a Planned task into Due, and ignores outside releases', () => {
        const { listElement, list, drags } = groupedList();
        allowPlanning();
        const dropped = vi.fn();
        component.taskDropped.subscribe(dropped);
        for (const event of [
            { item: drags[2], previousIndex: 2, currentIndex: 2 },
            { item: drags[0], previousIndex: 0, currentIndex: 2 },
            { item: drags[2], previousIndex: 2, currentIndex: 0, isPointerOverContainer: false },
        ]) {
            listElement.triggerEventHandler('cdkDropListDropped', { ...event, previousContainer: list, container: list });
        }
        expect(dropped).not.toHaveBeenCalled();
    });

    it.each([false, true])('plans around a single Planned item (at end: %s)', atEnd => {
        const { listElement, list, drags, planned, due } = groupedList();
        fixture.componentRef.setInput('groups', [
            { id: 'planned', label: 'Planned for today', tasks: [planned[0]] },
            { id: 'due', label: 'Due today · Not planned', tasks: [due[0]] },
        ]);
        allowPlanning();
        const dropped = vi.fn();
        component.taskDropped.subscribe(dropped);
        listElement.triggerEventHandler('cdkDropListDropped', {
            item: drags[2], previousContainer: list, container: list, previousIndex: 1, currentIndex: atEnd ? 1 : 0,
            dropPoint: atEnd ? endTargetPoint() : { x: 50, y: 20 },
        });
        expect(dropped).toHaveBeenCalledExactlyOnceWith({
            task: due[0], plannedDate: '2026-11-05', placement: {
                previousTaskId: atEnd ? 'p1' : null, nextTaskId: atEnd ? null : 'p1',
            },
        });
    });
});
