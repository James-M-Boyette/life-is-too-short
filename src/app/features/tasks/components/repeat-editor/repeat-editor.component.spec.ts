import { ComponentFixture, TestBed } from '@angular/core/testing';
import { vi } from 'vitest';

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

    beforeEach(async () => {
        await TestBed.configureTestingModule({ imports: [RepeatEditorComponent] }).compileComponents();
    });

    function button(text: string): HTMLButtonElement {
        return Array.from(
            dialog().querySelectorAll<HTMLButtonElement>('button'),
        ).find(
            (item) => item.textContent?.trim() === text,
        )!;
    }

    function dialog(): HTMLElement {
        return Array.from(document.querySelectorAll<HTMLElement>('.p-dialog'))
            .filter((element) => element.textContent?.includes('Water the garden'))
            .at(-1)!;
    }

    function mountTask(value: Task): void {
        fixture = TestBed.createComponent(RepeatEditorComponent);
        fixture.componentRef.setInput('task', value);
        fixture.componentRef.setInput('today', '2026-12-09');
        fixture.detectChanges();
    }

    it('requires an explicit Planned or Due choice when both dates exist', () => {
        mountTask(task({ due_date: '2026-12-12' }));

        expect(dialog().querySelector('.repeat-editor__validation')?.textContent).toContain(
            'Choose which date this recurrence uses',
        );
        expect(button('Make recurring').disabled).toBe(true);

        button('Due').click();
        fixture.detectChanges();

        expect((dialog().querySelector('#repeat-start-date') as HTMLInputElement).value).toBe(
            '2026-12-12',
        );
        expect(button('Make recurring').disabled).toBe(false);
    });

    it('keeps weekday intent explicit and validates the first selected date', () => {
        mountTask(task());
        button('Weekly').click();
        fixture.detectChanges();
        expect(dialog().querySelector('[aria-label="Thursday"]')?.getAttribute('aria-pressed')).toBe(
            'true',
        );

        const start = dialog().querySelector('#repeat-start-date') as HTMLInputElement;
        start.value = '2026-12-08';
        start.dispatchEvent(new Event('input', { bubbles: true }));
        start.dispatchEvent(new Event('change', { bubbles: true }));
        fixture.detectChanges();

        expect(dialog().querySelector('.repeat-editor__validation')?.textContent).toContain(
            'starting date must be one of the selected weekdays',
        );
        expect(button('Make recurring').disabled).toBe(true);
        expect(dialog().querySelector('[aria-label="Thursday"]')?.getAttribute('aria-pressed')).toBe(
            'true',
        );
    });

    it('submits a completed-date rule with explicit end and date-field choices', () => {
        mountTask(task({ due_date: '2026-12-12' }));
        const saved = vi.fn();
        fixture.componentInstance.save.subscribe(saved);
        button('Due').click();
        fixture.detectChanges();
        button('Completed date').click();
        button('On date').click();
        fixture.detectChanges();
        const ending = dialog().querySelector('#repeat-end-date') as HTMLInputElement;
        ending.value = '2026-12-31';
        ending.dispatchEvent(new Event('input', { bubbles: true }));
        ending.dispatchEvent(new Event('change', { bubbles: true }));
        button('Due').click();
        fixture.detectChanges();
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

    it('explains the selected field date change while preserving the separate task', () => {
        mountTask(task());
        const date = dialog().querySelector('#repeat-start-date') as HTMLInputElement;
        date.value = '2026-12-14';
        date.dispatchEvent(new Event('input', { bubbles: true }));
        date.dispatchEvent(new Event('change', { bubbles: true }));
        fixture.detectChanges();

        expect(dialog().querySelector('.repeat-editor__notice')?.textContent).toContain(
            'will move its Planned date from 2026-12-10 to 2026-12-14',
        );
        expect(fixture.componentInstance.task().due_date).toBeNull();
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
});
