
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { vi } from 'vitest';

import {
    TaskCreateComponent,
    type CreateTaskPayload,
} from './task-create.component';

describe('TaskCreateComponent', () => {
    let fixture: ComponentFixture<TaskCreateComponent>;

    beforeEach(async () => {
        TestBed.overrideComponent(TaskCreateComponent, {
            set: {
                template: `
                    <form [formGroup]="form" (ngSubmit)="onSubmit()">
                        <input formControlName="title" />
                        <textarea formControlName="description"></textarea>
                        <button type="submit">Add Task</button>
                    </form>
                `,
            },
        });

        await TestBed.configureTestingModule({
            imports: [TaskCreateComponent],
        }).compileComponents();

        fixture = TestBed.createComponent(TaskCreateComponent);
    });

    it('initializes its planned date from the provided context', async () => {
        fixture.componentRef.setInput(
            'defaultPlannedDate',
            '2026-10-30',
        );

        await fixture.whenStable();

        // Submit a valid title so we can inspect the emitted payload.
        const title = fixture.nativeElement.querySelector(
            'input',
        ) as HTMLInputElement;

        title.value = 'Finish project planning';
        title.dispatchEvent(new Event('input'));

        const createSpy = vi.fn<(payload: CreateTaskPayload) => void>();

        fixture.componentInstance.create.subscribe(createSpy);

        const form = fixture.nativeElement.querySelector(
            'form',
        ) as HTMLFormElement;

        form.dispatchEvent(
            new Event('submit', { bubbles: true, cancelable: true }),
        );

        expect(createSpy).toHaveBeenCalledWith({
            title: 'Finish project planning',
            description: null,
            projectId: null,
            plannedDate: '2026-10-30',
        });
    });

    it('preserves entered values after submitting', async () => {
        await fixture.whenStable();

        const title = fixture.nativeElement.querySelector(
            'input',
        ) as HTMLInputElement;

        title.value = 'Buy groceries';
        title.dispatchEvent(new Event('input'));

        const createSpy = vi.fn();
        fixture.componentInstance.create.subscribe(createSpy);

        const form = fixture.nativeElement.querySelector(
            'form',
        ) as HTMLFormElement;

        form.dispatchEvent(
            new Event('submit', { bubbles: true, cancelable: true }),
        );

        expect(createSpy).toHaveBeenCalledOnce();
        expect(title.value).toBe('Buy groceries');

        // The parent has not confirmed a successful save.
        // Therefore the form must not clear itself.
    });

    it('does not emit a creation request for an invalid title', async () => {
        await fixture.whenStable();

        const createSpy = vi.fn();
        fixture.componentInstance.create.subscribe(createSpy);

        const form = fixture.nativeElement.querySelector(
            'form',
        ) as HTMLFormElement;

        form.dispatchEvent(
            new Event('submit', { bubbles: true, cancelable: true }),
        );

        expect(createSpy).not.toHaveBeenCalled();
    });

    it('does not submit while disabled', async () => {
        fixture.componentRef.setInput('disabled', true);
        await fixture.whenStable();

        const title = fixture.nativeElement.querySelector(
            'input',
        ) as HTMLInputElement;

        title.value = 'Test task';
        title.dispatchEvent(new Event('input'));

        const createSpy = vi.fn();
        fixture.componentInstance.create.subscribe(createSpy);

        const form = fixture.nativeElement.querySelector(
            'form',
        ) as HTMLFormElement;

        form.dispatchEvent(
            new Event('submit', { bubbles: true, cancelable: true }),
        );

        expect(createSpy).not.toHaveBeenCalled();
    });

    it('creates with Markdown source without stripping indentation or trailing hard-break spaces', async () => {
        await fixture.whenStable();
        const title = fixture.nativeElement.querySelector('input');
        title.value = 'Markdown task';
        title.dispatchEvent(new Event('input'));
        const textarea = fixture.nativeElement.querySelector('textarea');
        const source = '    code\n\n- **First**  \n';
        textarea.value = source;
        textarea.dispatchEvent(new Event('input'));
        const create = vi.fn();
        fixture.componentInstance.create.subscribe(create);
        fixture.nativeElement.querySelector('form').dispatchEvent(new Event('submit', { cancelable: true }));
        expect(create).toHaveBeenCalledWith(expect.objectContaining({ description: source }));
    });
});

describe('TaskCreateComponent rendered accessible names', () => {
    it('names the native fields and PrimeNG focusable inputs while retaining Markdown help', async () => {
        await TestBed.configureTestingModule({
            imports: [TaskCreateComponent],
        }).compileComponents();
        const fixture = TestBed.createComponent(TaskCreateComponent);
        await fixture.whenStable();

        const title = fixture.nativeElement.querySelector('input[formcontrolname="title"]');
        const description = fixture.nativeElement.querySelector('textarea');
        const project = fixture.nativeElement.querySelector('p-treeselect input[role="combobox"]');
        const plannedDate = fixture.nativeElement.querySelector('p-datepicker input[role="combobox"]');
        expect(title.getAttribute('aria-label')).toBe('Task title');
        expect(description.getAttribute('aria-label')).toBe('Task description (Markdown)');
        expect(project).toBeTruthy();
        expect(project.getAttribute('aria-label')).toBe('Project');
        expect(plannedDate).toBeTruthy();
        expect(plannedDate.getAttribute('aria-label')).toBe('Planned date');
        const helpId = description.getAttribute('aria-describedby');
        expect(fixture.nativeElement.querySelector('#' + helpId)?.textContent)
            .toContain('Use Markdown for lists, bold, italic, and links.');
        fixture.destroy();
    });
});
