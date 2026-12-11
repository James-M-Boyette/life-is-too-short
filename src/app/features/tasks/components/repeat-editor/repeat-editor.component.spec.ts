import { ComponentFixture, TestBed } from '@angular/core/testing';
import { afterEach, vi } from 'vitest';

import { DatePicker } from 'primeng/datepicker';
import { Select } from 'primeng/select';

import type { Task } from '@/features/tasks/models/tasks.model';
import { RepeatEditorComponent } from './repeat-editor.component';

const task = (overrides: Partial<Task> = {}): Task => ({
    id: 'task-1',
    user_id: 'user-1',
    project_id: null,
    title: 'Water the garden',
    is_done: false,
    completed_at: null,
    description: null,
    planned_date: '2026-12-10',
    due_date: null,
    due_at: null,
    project_position: 1,
    planned_position: 1,
    status: 'todo',
    created_at: '',
    updated_at: '',
    ...overrides,
});

describe('RepeatEditorComponent', () => {
    let fixture: ComponentFixture<RepeatEditorComponent>;

    afterEach(() => vi.useRealTimers());

    beforeEach(async () => {
        Object.defineProperty(window, 'matchMedia', {
            configurable: true,
            value: vi.fn().mockReturnValue({
                matches: false,
                addListener: vi.fn(),
                removeListener: vi.fn(),
                addEventListener: vi.fn(),
                removeEventListener: vi.fn(),
            }),
        });
        await TestBed.configureTestingModule({ imports: [RepeatEditorComponent] }).compileComponents();
    });

    function dialog(): HTMLElement {
        return Array.from(document.querySelectorAll<HTMLElement>('.p-dialog'))
            .filter((element) => element.textContent?.includes('Water the garden'))
            .at(-1)!;
    }

    function button(text: string): HTMLButtonElement {
        return Array.from(dialog().querySelectorAll<HTMLButtonElement>('button')).find(
            (item) => item.textContent?.trim() === text,
        )!;
    }

    function selectButton(text: string): void {
        const item = Array.from(
            dialog().querySelectorAll<HTMLButtonElement>('.repeat-editor__segment'),
        ).find((button) => button.textContent?.trim() === text);
        if (!item) throw new Error('Could not find segmented option ' + text + ': ' + dialog().innerHTML);
        item.click();
        fixture.detectChanges();
    }

    function setDate(id: string, value: string): void {
        const [, year, month, day] = value.match(/^(\d{4})-(\d{2})-(\d{2})$/)!;
        const picker = fixture.debugElement
            .queryAll((element) => element.componentInstance instanceof DatePicker)
            .find((element) => element.nativeElement.getAttribute('inputid') === id);
        if (!picker) throw new Error('Could not find date picker ' + id);
        picker.triggerEventHandler(
            'ngModelChange',
            new Date(Number(year), Number(month) - 1, Number(day)),
        );
        fixture.detectChanges();
    }

    function mountTask(value: Task): void {
        fixture = TestBed.createComponent(RepeatEditorComponent);
        fixture.componentRef.setInput('task', value);
        fixture.componentRef.setInput('today', '2026-12-09');
        fixture.detectChanges();
    }

    it('requires an explicit date-field choice without presenting the instruction as an error', () => {
        mountTask(task({ due_date: '2026-12-12' }));

        expect(dialog().querySelector('.repeat-editor__instruction')?.textContent).toContain(
            'Choose whether this recurrence uses',
        );
        expect(dialog().querySelector('[role="alert"]')).toBeNull();
        const basisGroup = dialog().querySelector('[aria-labelledby="repeat-basis-label"]');
        expect(
            basisGroup?.querySelector('.repeat-editor__segment[aria-pressed="true"]')?.textContent,
        ).toContain('Scheduled date');
        const dateFieldGroup = dialog().querySelector('[aria-labelledby="repeat-date-field-label"]');
        expect(
            dateFieldGroup?.querySelector('.repeat-editor__segment[aria-pressed="true"]'),
        ).toBeNull();
        expect(dialog().querySelector('.repeat-editor__summary')?.textContent).not.toContain(
            'Planned',
        );
        expect(button('Make recurring').disabled).toBe(true);

        selectButton('Due');

        expect(button('Make recurring').disabled).toBe(false);
        expect(
            dateFieldGroup?.querySelector('.repeat-editor__segment[aria-pressed="true"]')?.textContent,
        ).toContain('Due');
        expect(dialog().querySelector('.repeat-editor__summary')?.textContent).toContain('Due');
    });

    it('uses singular and plural frequency labels and describes fixed weekly weekday selection', async () => {
        mountTask(task());
        await fixture.whenStable();
        const interval = dialog().querySelector('#repeat-interval') as HTMLInputElement;
        interval.value = '2';
        interval.dispatchEvent(new Event('input', { bubbles: true }));
        interval.dispatchEvent(new Event('change', { bubbles: true }));
        fixture.detectChanges();
        await fixture.whenStable();

        const frequencySelect = fixture.debugElement.query(
            (element) => element.componentInstance instanceof Select,
        );
        expect(frequencySelect.componentInstance.value).toBe('day');
        expect(dialog().querySelector('p-select .p-select-label')?.textContent?.trim()).toBe(
            'days',
        );
        expect(
            (frequencySelect.componentInstance.options as { label: string }[]).map(
                (option) => option.label,
            ),
        ).toContain('weeks');

        (dialog().querySelector('p-select .p-select-dropdown') as HTMLElement).click();
        fixture.detectChanges();
        await fixture.whenStable();
        expect(
            Array.from(document.querySelectorAll<HTMLElement>('[role="option"]')).some((option) =>
                option.textContent?.trim().startsWith('weeks'),
            ),
        ).toBe(true);

        interval.value = '1';
        interval.dispatchEvent(new Event('input', { bubbles: true }));
        interval.dispatchEvent(new Event('change', { bubbles: true }));
        fixture.detectChanges();
        await fixture.whenStable();
        expect(dialog().querySelector('p-select .p-select-label')?.textContent?.trim()).toBe(
            'day',
        );
        const weekOption = Array.from(
            document.querySelectorAll<HTMLElement>('[role="option"]'),
        ).find((option) => option.textContent?.includes('week'));
        expect(weekOption).toBeTruthy();
        expect(weekOption!.textContent).toContain('Choose specific weekdays');
        weekOption!.click();
        fixture.detectChanges();
        await fixture.whenStable();

        expect(dialog().querySelector('[aria-label="Thursday"]')?.getAttribute('aria-pressed')).toBe('false');
        expect(dialog().querySelector('.repeat-editor__help')?.textContent).toBe(
            'Select one or more weekdays.',
        );
        expect(button('Make recurring').disabled).toBe(true);
    });

    it('moves the initial weekly start from a stable boundary as selected weekdays change', async () => {
        mountTask(task({ planned_date: null }));
        await fixture.whenStable();
        const frequencySelect = fixture.debugElement.query(
            (element) => element.componentInstance instanceof Select,
        );
        frequencySelect.componentInstance.value = 'week';
        fixture.componentInstance['changeFrequency']('week');
        fixture.detectChanges();

        const starts = () => {
            const picker = fixture.debugElement
                .queryAll((element) => element.componentInstance instanceof DatePicker)
                .find((element) => element.nativeElement.getAttribute('inputid') === 'repeat-start-date')!;
            return fixture.componentInstance['startDate']();
        };
        const weekday = (name: string) => dialog().querySelector(`[aria-label="${name}"]`) as HTMLButtonElement;

        weekday('Saturday').click();
        fixture.detectChanges();
        expect(starts()).toBe('2026-12-12');
        weekday('Monday').click();
        fixture.detectChanges();
        expect(starts()).toBe('2026-12-12');
        weekday('Saturday').click();
        fixture.detectChanges();
        expect(starts()).toBe('2026-12-14');

        setDate('repeat-start-date', '2026-12-10');
        expect(starts()).toBe('2026-12-10');
        expect(weekday('Monday').getAttribute('aria-pressed')).toBe('true');
        expect(weekday('Thursday').getAttribute('aria-pressed')).toBe('true');

        fixture.componentInstance['changeFrequency']('day');
        expect(starts()).toBe('2026-12-10');
        fixture.componentInstance['changeFrequency']('week');
        expect(starts()).toBe('2026-12-10');
    });

    it('offers the weekday shortcut only for fixed daily conversion and hides weekday guidance for completion recurrence', async () => {
        mountTask(task());
        await fixture.whenStable();
        fixture.componentInstance['changeInterval'](3);
        button('Repeat on specific weekdays instead').click();
        fixture.detectChanges();
        await fixture.whenStable();
        expect(dialog().querySelector('[aria-label="Days of the week"]')).toBeTruthy();
        expect(fixture.componentInstance['frequency']()).toBe('week');
        expect(fixture.componentInstance['interval']()).toBe(1);

        fixture.componentInstance['changeInterval'](4);
        fixture.componentInstance['changeFrequency']('month');
        fixture.componentInstance['changeFrequency']('week');
        expect(fixture.componentInstance['interval']()).toBe(4);

        selectButton('Completion date');
        expect(dialog().querySelector('[aria-label="Days of the week"]')).toBeNull();
        const select = fixture.debugElement.query(
            (element) => element.componentInstance instanceof Select,
        );
        expect(
            (select.componentInstance.options as { value: string; description: string | null }[])
                .find((option) => option.value === 'week')?.description,
        ).toBeNull();
        expect(dialog().querySelector('h2.repeat-editor__task')?.textContent?.trim()).toBe(
            'Water the garden',
        );
        expect(dialog().querySelector('#repeat-summary-heading')?.textContent).toContain(
            'Schedule summary',
        );
    });

    it('preserves the conversion start boundary across completion and fixed mode changes', () => {
        mountTask(task({ planned_date: null }));
        fixture.componentInstance['changeFrequency']('week');
        fixture.componentInstance['toggleWeekday'](2);
        setDate('repeat-start-date', '2026-12-11');
        fixture.componentInstance['toggleWeekday'](5);
        fixture.detectChanges();
        expect(fixture.componentInstance['startDate']()).toBe('2026-12-15');

        fixture.componentInstance['setMode']('after_completion');
        expect(fixture.componentInstance['startDate']()).toBe('2026-12-11');
        fixture.componentInstance['changeFrequency']('day');
        fixture.componentInstance['changeFrequency']('week');
        expect(fixture.componentInstance['startDate']()).toBe('2026-12-11');

        const saved = vi.fn();
        fixture.componentInstance.save.subscribe(saved);
        fixture.componentInstance['submit']();
        expect(saved).toHaveBeenCalledWith(
            expect.objectContaining({
                mode: 'after_completion',
                anchorDate: '2026-12-11',
                frequency: 'week',
            }),
        );
        expect(saved.mock.calls[0][0]).not.toHaveProperty('weekdays');

        fixture.componentInstance['setMode']('fixed');
        expect(fixture.componentInstance['startDate']()).toBe('2026-12-15');
        expect(fixture.componentInstance['selectedWeekdays']()).toEqual([2]);
    });

    it('recalculates the initial weekly date when the interval changes', async () => {
        mountTask(task({ planned_date: null }));
        await fixture.whenStable();
        fixture.componentInstance['changeFrequency']('week');
        fixture.componentInstance['toggleWeekday'](1);
        fixture.componentInstance['changeInterval'](2);
        fixture.detectChanges();
        expect(fixture.componentInstance['startDate']()).toBe('2026-12-21');
    });

    it('recalculates the initial weekly start when the selected Planned or Due field changes', () => {
        mountTask(task({ planned_date: '2026-12-10', due_date: '2026-12-12' }));
        selectButton('Planned');
        fixture.componentInstance['changeFrequency']('week');
        fixture.componentInstance['toggleWeekday'](4);
        fixture.detectChanges();
        expect(fixture.componentInstance['startDate']()).toBe('2026-12-10');

        selectButton('Due');
        expect(fixture.componentInstance['startDate']()).toBe('2026-12-17');
    });

    it('shows a Schedule summary with natural-language detail', () => {
        mountTask(task());
        const summary = dialog().querySelector('.repeat-editor__summary')!;
        expect(summary.textContent).toContain('Schedule summary');
        expect(summary.textContent).toContain('Every day');
        expect(summary.textContent).toContain('Starts December 10, 2026');
        expect(summary.textContent).toContain('Future occurrences have no automatic Due date.');
        expect(button('Make recurring').disabled).toBe(false);
    });

    it('keeps weekday validation actionable after removing every selected weekday', () => {
        mountTask(task({ planned_date: null }));
        fixture.componentInstance['changeFrequency']('week');
        fixture.componentInstance['toggleWeekday'](3);
        fixture.componentInstance['toggleWeekday'](3);
        fixture.detectChanges();
        expect(dialog().querySelector('.repeat-editor__instruction')?.textContent).toContain(
            'Choose at least one weekday',
        );
        expect(button('Make recurring').disabled).toBe(true);
    });

    it('requires a deliberate end date and submits a completion rule with explicit choices', () => {
        mountTask(task({ due_date: '2026-12-12' }));
        const saved = vi.fn();
        fixture.componentInstance.save.subscribe(saved);
        selectButton('Due');
        selectButton('Completion date');
        selectButton('On date');

        const ending = dialog().querySelector('#repeat-end-date') as HTMLInputElement;
        if (!ending) throw new Error('End date was not rendered: ' + dialog().innerHTML);
        expect(ending.value).toBe('');
        expect(dialog().querySelector('.repeat-editor__instruction')?.textContent).toContain(
            'Choose an end date',
        );
        expect(button('Make recurring').disabled).toBe(true);

        setDate('repeat-end-date', '2026-12-31');
        button('Make recurring').click();

        expect(saved).toHaveBeenCalledWith(
            expect.objectContaining({
                mode: 'after_completion',
                anchorDate: '2026-12-12',
                endDate: '2026-12-31',
                dateField: 'due_date',
            }),
        );
        expect(saved.mock.calls[0]?.[0]).not.toHaveProperty('unfinishedPolicy');
    });

    it('uses human-readable dates in the schedule change notice', () => {
        mountTask(task());
        setDate('repeat-start-date', '2026-12-14');

        expect(dialog().querySelector('.repeat-editor__notice')?.textContent).toContain(
            'will move its Planned date from December 10, 2026 to December 14, 2026',
        );
        expect(fixture.componentInstance.task()?.due_date).toBeNull();
    });

    it('submits manually entered start and end dates from the date-picker model', () => {
        mountTask(task({ due_date: '2026-12-12' }));
        const saved = vi.fn();
        fixture.componentInstance.save.subscribe(saved);
        selectButton('Due');
        selectButton('On date');
        const pickers = fixture.debugElement.queryAll(
            (element) => element.componentInstance instanceof DatePicker,
        );
        const endPicker = pickers.find(
            (element) => element.nativeElement.getAttribute('inputid') === 'repeat-end-date',
        )!;
        const startPicker = pickers.find(
            (element) => element.nativeElement.getAttribute('inputid') === 'repeat-start-date',
        )!;
        endPicker.triggerEventHandler('ngModelChange', new Date(2026, 11, 31));
        startPicker.triggerEventHandler('ngModelChange', new Date(2026, 11, 14));
        fixture.detectChanges();
        button('Make recurring').click();

        expect(saved).toHaveBeenCalledWith(
            expect.objectContaining({
                anchorDate: '2026-12-14',
                endDate: '2026-12-31',
                dateField: 'due_date',
            }),
        );
    });

    it('keeps calendar overlays inside dialog focus and closes the calendar before canceling', () => {
        mountTask(task());
        const startPicker = fixture.debugElement
            .queryAll((element) => element.componentInstance instanceof DatePicker)
            .find((element) => element.nativeElement.getAttribute('inputid') === 'repeat-start-date')!;
        expect(startPicker.componentInstance.appendTo()).toBe('self');
        expect(startPicker.componentInstance.focusTrap).toBe(true);

        startPicker.componentInstance.onShow.emit(document.createElement('div'));
        fixture.detectChanges();
        const escapeWhileOpen = new KeyboardEvent('keydown', {
            key: 'Escape',
            bubbles: true,
            cancelable: true,
        });
        const afterCalendarEscape = vi.fn();
        window.addEventListener('keydown', afterCalendarEscape);
        window.dispatchEvent(escapeWhileOpen);
        window.removeEventListener('keydown', afterCalendarEscape);
        expect(afterCalendarEscape).not.toHaveBeenCalled();
        expect(
            (fixture.componentInstance as unknown as { calendarOverlayOpen: () => boolean })
                .calendarOverlayOpen(),
        ).toBe(false);

        startPicker.componentInstance.onClose.emit(document.createElement('div'));
        fixture.detectChanges();
        const cancel = vi.fn();
        fixture.componentInstance.cancel.subscribe(cancel);
        window.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
        );
        expect(cancel).toHaveBeenCalledOnce();
    });

    it('offers only explicit retry and cancel while a conversion request is unresolved', () => {
        mountTask(task());
        fixture.componentRef.setInput('canRetry', true);
        fixture.componentRef.setInput('retryOnly', true);
        fixture.detectChanges();

        expect(button('Retry original request')).toBeTruthy();
        expect(dialog().querySelector('.repeat-editor__button--primary')).toBeNull();
        expect(button('Cancel')).toBeTruthy();
    });

    it('keeps errors visible and exposes a separate retry action for the original request', () => {
        mountTask(task());
        fixture.componentRef.setInput('error', 'The save result is uncertain.');
        fixture.componentRef.setInput('canRetry', true);
        fixture.detectChanges();
        const retry = vi.fn();
        const save = vi.fn();
        fixture.componentInstance.retry.subscribe(retry);
        fixture.componentInstance.save.subscribe(save);

        expect(dialog().querySelector('[role="alert"]')?.textContent).toContain(
            'The save result is uncertain',
        );
        button('Retry original request').click();

        expect(retry).toHaveBeenCalledOnce();
        expect(save).not.toHaveBeenCalled();
    });

    it('revises a fixed weekly rule without confusing its calendar anchor with the first occurrence', () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-12-10T12:00:00.000Z'));
        fixture = TestBed.createComponent(RepeatEditorComponent);
        fixture.componentRef.setInput('task', task());
        fixture.componentRef.setInput('today', '2026-12-09');
        fixture.componentRef.setInput('managementMode', 'revise');
        fixture.componentRef.setInput('completionHeadState', 'headless');
        fixture.componentRef.setInput('initialRule', {
            id: 'rule-1',
            user_id: 'user-1',
            series_id: 'series-1',
            mode: 'fixed',
            version_no: 1,
            definition_version: 1,
            frequency: 'week',
            interval: 2,
            weekdays: [4],
            anchor_date: '2026-12-07',
            end_date: null,
            date_field: 'planned_date',
            timezone: 'UTC',
            unfinished_policy: 'replace',
            calendar_policy: 'clamp',
            generation_from: '2026-12-10',
            generation_until: null,
            created_at: '',
        });
        fixture.detectChanges();
        const saved = vi.fn();
        fixture.componentInstance.managementSave.subscribe(saved);

        expect(dialog().querySelector('[aria-labelledby="repeat-basis-label"]')).toBeNull();
        const firstOccurrenceField = dialog()
            .querySelector('#repeat-first-occurrence')
            ?.closest('.repeat-editor__field');
        expect(
            firstOccurrenceField?.querySelector('.repeat-editor__help')?.parentElement?.classList.contains(
                'repeat-editor__calendar',
            ),
        ).toBe(true);
        expect(dialog().textContent).toContain('Existing outstanding occurrences and their expiry dates stay unchanged.');
        setDate('repeat-first-occurrence', '2026-12-10');
        expect(button('Save future rule').disabled).toBe(false);
        button('Save future rule').click();

        expect(saved).toHaveBeenCalledWith({
            rule: expect.objectContaining({
                mode: 'fixed',
                anchorDate: '2026-12-07',
                weekdays: [4],
            }),
            firstOccurrenceDate: '2026-12-10',
            completionHeadAvailable: false,
        });
    });

    it('preserves the managed rule timezone and calendar anchor when changing Planned or Due', () => {
        // It is Dec 10 in the managed Los Angeles timezone, though UTC has crossed midnight.
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-12-11T00:30:00.000Z'));
        fixture = TestBed.createComponent(RepeatEditorComponent);
        fixture.componentRef.setInput('task', task({ due_date: '2026-12-12' }));
        fixture.componentRef.setInput('today', '2026-12-09');
        fixture.componentRef.setInput('managementMode', 'revise');
        fixture.componentRef.setInput('initialRule', {
            id: 'rule-1',
            user_id: 'user-1',
            series_id: 'series-1',
            mode: 'fixed',
            version_no: 1,
            definition_version: 1,
            frequency: 'week',
            interval: 2,
            weekdays: [4],
            anchor_date: '2026-12-07',
            end_date: null,
            date_field: 'planned_date',
            timezone: 'America/Los_Angeles',
            unfinished_policy: 'replace',
            calendar_policy: 'clamp',
            generation_from: '2026-12-10',
            generation_until: null,
            created_at: '',
        });
        fixture.detectChanges();
        const dateBeforeFieldChange = fixture.componentInstance['startDate']();
        selectButton('Due');
        expect(fixture.componentInstance['startDate']()).toBe(dateBeforeFieldChange);
        setDate('repeat-first-occurrence', '2026-12-10');
        const saved = vi.fn();
        fixture.componentInstance.managementSave.subscribe(saved);
        button('Save future rule').click();

        expect(saved).toHaveBeenCalledWith(
            expect.objectContaining({
                rule: expect.objectContaining({
                    anchorDate: '2026-12-07',
                    dateField: 'due_date',
                    timeZone: 'America/Los_Angeles',
                }),
                firstOccurrenceDate: '2026-12-10',
            }),
        );
    });

    it('rejects a first future occurrence after its selected inclusive end date', () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-12-09T12:00:00.000Z'));
        fixture = TestBed.createComponent(RepeatEditorComponent);
        fixture.componentRef.setInput('task', task());
        fixture.componentRef.setInput('today', '2026-12-09');
        fixture.componentRef.setInput('managementMode', 'revise');
        fixture.componentRef.setInput('initialRule', {
            id: 'rule-1',
            user_id: 'user-1',
            series_id: 'series-1',
            mode: 'fixed',
            version_no: 1,
            definition_version: 1,
            frequency: 'week',
            interval: 1,
            weekdays: [4],
            anchor_date: '2026-12-07',
            end_date: null,
            date_field: 'planned_date',
            timezone: 'UTC',
            unfinished_policy: 'replace',
            calendar_policy: 'clamp',
            generation_from: '2026-12-10',
            generation_until: null,
            created_at: '',
        });
        fixture.detectChanges();
        setDate('repeat-first-occurrence', '2026-12-10');
        selectButton('On date');
        setDate('repeat-end-date', '2026-12-09');

        expect(button('Save future rule').disabled).toBe(true);
    });

    it('does not offer headless restart when the series names an invalid advancing head', () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-12-09T12:00:00.000Z'));
        fixture = TestBed.createComponent(RepeatEditorComponent);
        fixture.componentRef.setInput('task', task());
        fixture.componentRef.setInput('today', '2026-12-09');
        fixture.componentRef.setInput('managementMode', 'resume');
        fixture.componentRef.setInput('completionHeadState', 'invalid');
        fixture.componentRef.setInput('initialRule', {
            id: 'rule-1',
            user_id: 'user-1',
            series_id: 'series-1',
            mode: 'after_completion',
            version_no: 1,
            definition_version: 1,
            frequency: 'week',
            interval: 1,
            weekdays: [4],
            anchor_date: '2026-12-07',
            end_date: null,
            date_field: 'planned_date',
            timezone: 'UTC',
            unfinished_policy: null,
            calendar_policy: 'clamp',
            generation_from: '2026-12-10',
            generation_until: null,
            created_at: '',
        });
        fixture.detectChanges();

        expect(dialog().querySelector('#repeat-first-occurrence')).toBeNull();
        expect(button('Resume repetition').disabled).toBe(true);
        expect(dialog().textContent).toContain(
            'The designated completion occurrence is missing or no longer eligible',
        );
    });

    it('rejects a genuinely past first occurrence in the managed rule timezone', () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-12-11T12:00:00.000Z'));
        fixture = TestBed.createComponent(RepeatEditorComponent);
        fixture.componentRef.setInput('task', task());
        fixture.componentRef.setInput('today', '2026-12-11');
        fixture.componentRef.setInput('managementMode', 'revise');
        fixture.componentRef.setInput('initialRule', {
            id: 'rule-1',
            user_id: 'user-1',
            series_id: 'series-1',
            mode: 'fixed',
            version_no: 1,
            definition_version: 1,
            frequency: 'week',
            interval: 1,
            weekdays: [4],
            anchor_date: '2026-12-07',
            end_date: null,
            date_field: 'planned_date',
            timezone: 'UTC',
            unfinished_policy: 'replace',
            calendar_policy: 'clamp',
            generation_from: '2026-12-10',
            generation_until: null,
            created_at: '',
        });
        fixture.detectChanges();
        setDate('repeat-first-occurrence', '2026-12-10');

        expect(button('Save future rule').disabled).toBe(true);
    });
});
