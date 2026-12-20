import { ComponentFixture, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { provideRouter } from '@angular/router';
import { afterEach, vi } from 'vitest';

import { RecurringTasksPreviewComponent } from './recurring-tasks-preview.component';

describe('RecurringTasksPreviewComponent', () => {
    let fixture: ComponentFixture<RecurringTasksPreviewComponent>;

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
            imports: [RecurringTasksPreviewComponent],
            providers: [provideRouter([])],
        }).compileComponents();
        fixture = TestBed.createComponent(RecurringTasksPreviewComponent);
        fixture.detectChanges();
    });

    afterEach(() => vi.unstubAllGlobals());

    async function chooseProjectedMenuAction(label: string): Promise<void> {
        (fixture.nativeElement.querySelector('.projected-row .more-actions-btn') as HTMLButtonElement).click();
        fixture.detectChanges();
        await fixture.whenStable();
        const item = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"] a'))
            .find((candidate) => candidate.textContent?.includes(label));
        if (!item) throw new Error(`Projected menu item not found: ${label}`);
        item.click();
        fixture.detectChanges();
        await fixture.whenStable();
    }

    it('opens the real repeat editor from the task menu and previews conversion locally', async () => {
        const moreActions = fixture.nativeElement.querySelector('.more-actions-btn') as HTMLButtonElement;
        moreActions.click();
        fixture.detectChanges();
        await fixture.whenStable();

        Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"] a'))
            .find((item) => item.textContent?.trim() === 'Repeat…')!
            .click();
        fixture.detectChanges();
        await fixture.whenStable();

        expect(fixture.nativeElement.querySelector('app-repeat-editor')).toBeTruthy();
        const dialog = Array.from(document.querySelectorAll<HTMLElement>('.p-dialog'))
            .find((item) => item.textContent?.includes('Clean garage'))!;
        const choosePlanned = Array.from(
            dialog.querySelectorAll<HTMLButtonElement>('.repeat-editor__segment'),
        )
            .find((item) => item.textContent?.trim() === 'Planned')!;
        choosePlanned.click();
        fixture.detectChanges();
        Array.from(dialog.querySelectorAll<HTMLButtonElement>('button'))
            .find((item) => item.textContent?.trim() === 'Make recurring')!
            .click();
        fixture.detectChanges();

        expect(fixture.nativeElement.querySelector('app-repeat-editor')).toBeNull();
        expect(fixture.nativeElement.querySelector('.recurring-indicator')).toBeTruthy();
        expect(fixture.nativeElement.querySelector('[role="status"]')?.textContent).toContain(
            'Local conversion preview complete',
        );
        expect(fixture.nativeElement.textContent).toContain('Saved preview rule');
    });

    it('shows synthetic assigned priorities and carries the converted template to projections', () => {
        const initialIndicators = fixture.nativeElement.querySelectorAll('.priority-indicator');
        expect(
            Array.from(initialIndicators, (indicator: HTMLElement) => indicator.textContent.trim()),
        ).toEqual(['High', 'Normal']);

        fixture.componentInstance['completeLocalConversion']({
            mode: 'fixed',
            frequency: 'week',
            interval: 1,
            weekdays: [2],
            anchorDate: '2026-12-08',
            endDate: null,
            dateField: 'planned_date',
            timeZone: 'UTC',
            unfinishedPolicy: 'replace',
        });
        fixture.detectChanges();

        const projected = fixture.nativeElement.querySelector(
            '.projected-row .priority-indicator',
        ) as HTMLElement;
        expect(projected.textContent.trim()).toBe('High');
        expect(projected.style.color).toBe('rgb(255, 255, 255)');
        expect(projected.style.backgroundColor).toBe('rgb(173, 48, 41)');
    });

    it('changes synthetic priority through the nested menu without persistence', async () => {
        const trigger = fixture.nativeElement.querySelector('.more-actions-btn') as HTMLButtonElement;
        trigger.click();
        fixture.detectChanges();
        await fixture.whenStable();

        const priority = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]'))
            .find((item) => item.getAttribute('aria-label') === 'Priority')!;
        priority.querySelector('a')!.click();
        fixture.detectChanges();
        await fixture.whenStable();

        const normal = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]'))
            .find((item) => item.getAttribute('aria-label') === 'Normal')!;
        normal.querySelector('a')!.click();
        fixture.detectChanges();

        const indicator = fixture.nativeElement.querySelector('.priority-indicator') as HTMLElement;
        expect(indicator.textContent.trim()).toBe('Normal');
    });

    it('previews Skip, Pause, Resume and End through the real task menu with local confirmations', async () => {
        fixture.componentInstance['completeLocalConversion']({
            mode: 'fixed',
            frequency: 'week',
            interval: 1,
            weekdays: [2],
            anchorDate: '2026-12-08',
            endDate: null,
            dateField: 'planned_date',
            timeZone: 'UTC',
            unfinishedPolicy: 'replace',
        });
        fixture.detectChanges();
        expect(fixture.componentInstance['task']().recurring_series_id).toBe('ui-preview-series-1');

        const openMenu = () => {
            (fixture.nativeElement.querySelector('.more-actions-btn') as HTMLButtonElement).click();
            fixture.detectChanges();
        };
        const selectAction = async (label: string) => {
            await fixture.whenStable();
            const item = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"] a'))
                .find((candidate) => candidate.textContent?.trim() === label);
            if (!item) throw new Error(`Missing ${label}. Menu: ${document.querySelector('[role="menu"]')?.textContent}`);
            item.click();
            fixture.detectChanges();
            await fixture.whenStable();
        };

        openMenu();
        await selectAction('Skip occurrence');
        expect(fixture.nativeElement.querySelector('[role="dialog"]')?.textContent).toContain(
            'Skip archives only this occurrence',
        );
        fixture.nativeElement.querySelector('[role="dialog"] button')!.click();
        fixture.detectChanges();
        openMenu();
        await selectAction('Pause repetition');
        fixture.nativeElement.querySelector('[role="dialog"] button:last-child')!.click();
        fixture.detectChanges();
        expect(fixture.nativeElement.textContent).toContain('Paused');

        openMenu();
        await selectAction('Resume repetition');
        expect(fixture.nativeElement.querySelector('app-repeat-editor')).toBeTruthy();
        expect(fixture.nativeElement.querySelector('[aria-labelledby="repeat-basis-label"]')).toBeNull();
        expect(fixture.nativeElement.textContent).toContain('Resume repetition');
        fixture.nativeElement.querySelector('.repeat-editor__button:not(.repeat-editor__button--primary)')!.click();
        fixture.detectChanges();

        openMenu();
        await selectAction('End repetition');
        fixture.nativeElement.querySelector('[role="dialog"] button:last-child')!.click();
        fixture.detectChanges();
        expect(fixture.nativeElement.textContent).toContain('Ended');
    });

    it('previews both completion-based Resume paths with a retained head or explicit headless restart', async () => {
        fixture.componentInstance['completeLocalConversion']({
            mode: 'after_completion',
            frequency: 'week',
            interval: 1,
            anchorDate: '2026-12-08',
            endDate: null,
            dateField: 'planned_date',
            timeZone: 'UTC',
        });
        fixture.detectChanges();
        fixture.nativeElement.querySelector('.recurring-preview__states button:nth-of-type(2)').click();
        fixture.detectChanges();

        const openResume = async () => {
            (fixture.nativeElement.querySelector('.more-actions-btn') as HTMLButtonElement).click();
            fixture.detectChanges();
            await fixture.whenStable();
            Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"] a'))
                .find((item) => item.textContent?.trim() === 'Resume repetition')!
                .click();
            fixture.detectChanges();
            await fixture.whenStable();
        };

        await openResume();
        expect(fixture.nativeElement.querySelector('app-repeat-editor')).toBeTruthy();
        expect(fixture.nativeElement.textContent).toContain('retains the existing advancing occurrence');
        fixture.nativeElement.querySelector('.repeat-editor__button:not(.repeat-editor__button--primary)')!.click();
        fixture.detectChanges();

        fixture.nativeElement.querySelector('.recurring-preview__states button:last-child').click();
        fixture.detectChanges();
        await openResume();
        expect(fixture.nativeElement.querySelector('#repeat-first-occurrence')).toBeTruthy();
        expect(fixture.nativeElement.textContent).toContain(
            'A successful Resume creates the first pending occurrence on this date',
        );
    });

    it('shows fixed projections and materializes before applying an occurrence action', async () => {
        fixture.componentInstance['completeLocalConversion']({
            mode: 'fixed',
            frequency: 'week',
            interval: 1,
            weekdays: [4],
            anchorDate: '2026-12-08',
            endDate: null,
            dateField: 'planned_date',
            timeZone: 'UTC',
            unfinishedPolicy: 'replace',
        });
        fixture.detectChanges();

        const projectionList = fixture.nativeElement.querySelector(
            '.recurring-preview__projection app-task-list',
        );
        expect(projectionList.textContent).toContain('Projected · Planned');
        expect(fixture.nativeElement.querySelectorAll('app-projected-occurrence-row')).toHaveLength(1);
        expect(fixture.componentInstance['task']().due_date).toBe('2026-12-11');

        (projectionList.querySelector('.complete-toggle') as HTMLButtonElement).click();
        fixture.detectChanges();

        expect(fixture.nativeElement.querySelectorAll('app-projected-occurrence-row')).toHaveLength(0);
        expect(fixture.nativeElement.textContent).toContain('Completed occurrence shown');
        expect(fixture.nativeElement.textContent).not.toContain('successor occurrence');
        expect(fixture.componentInstance['materializedTask']()).toMatchObject({
            planned_date: '2026-12-10',
            due_date: null,
            recurrence_outcome: 'completed',
        });
    });

    it('keeps an uncertain slot retryable with the same projected Skip intention', async () => {
        fixture.componentInstance['completeLocalConversion']({
            mode: 'fixed',
            frequency: 'week',
            interval: 1,
            weekdays: [4],
            anchorDate: '2026-12-08',
            endDate: null,
            dateField: 'planned_date',
            timeZone: 'UTC',
            unfinishedPolicy: 'replace',
        });
        fixture.componentInstance['chooseProjectionMode']('uncertain');
        fixture.detectChanges();

        await chooseProjectedMenuAction('Skip occurrence');
        fixture.detectChanges();
        expect(fixture.nativeElement.textContent).toContain('mock response was lost');
        expect(fixture.nativeElement.querySelectorAll('app-projected-occurrence-row')).toHaveLength(1);

        Array.from(
            fixture.nativeElement.querySelectorAll(
                '.recurring-preview__projection > button',
            ) as NodeListOf<HTMLButtonElement>,
        )
            .find((button) => button.textContent?.trim() === 'Retry original materialization')!
            .click();
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('[role="dialog"]')?.textContent).toContain(
            'Skip this occurrence?',
        );
        fixture.nativeElement.querySelector('[role="dialog"] button:last-child')!.click();
        fixture.detectChanges();
        expect(fixture.componentInstance['materializedTask']()?.recurrence_outcome).toBe('skipped');
    });

    it('pauses future projections without materializing and keeps existing obligations visible', async () => {
        fixture.componentInstance['completeLocalConversion']({
            mode: 'fixed',
            frequency: 'week',
            interval: 1,
            weekdays: [4],
            anchorDate: '2026-12-08',
            endDate: null,
            dateField: 'planned_date',
            timeZone: 'UTC',
            unfinishedPolicy: 'replace',
        });
        fixture.detectChanges();
        await chooseProjectedMenuAction('Pause repetition');
        fixture.detectChanges();
        fixture.nativeElement.querySelector('[role="dialog"] button:last-child')!.click();
        fixture.detectChanges();

        expect(fixture.componentInstance['seriesState']()).toBe('paused');
        expect(fixture.componentInstance['materializedTask']()).toBeNull();
        expect(fixture.componentInstance['task']().recurring_series_id).toBe('ui-preview-series-1');
        expect(fixture.nativeElement.querySelectorAll('app-projected-occurrence-row')).toHaveLength(0);
    });

    it('does not project future successors for a completion-based rule', () => {
        fixture.componentInstance['completeLocalConversion']({
            mode: 'after_completion',
            frequency: 'week',
            interval: 1,
            anchorDate: '2026-12-08',
            endDate: null,
            dateField: 'planned_date',
            timeZone: 'UTC',
        });
        fixture.detectChanges();

        expect(fixture.nativeElement.textContent).toContain(
            'Completion-based rules show existing obligations only',
        );
        expect(fixture.nativeElement.querySelectorAll('app-projected-occurrence-row')).toHaveLength(0);
    });

    it('materializes before forwarding Edit and Reschedule to the persisted task controls', async () => {
        fixture.componentInstance['completeLocalConversion']({
            mode: 'fixed',
            frequency: 'week',
            interval: 1,
            weekdays: [4],
            anchorDate: '2026-12-08',
            endDate: null,
            dateField: 'planned_date',
            timeZone: 'UTC',
            unfinishedPolicy: 'replace',
        });
        fixture.detectChanges();
        await chooseProjectedMenuAction('Edit task');

        expect(fixture.componentInstance['materializedTask']()).not.toBeNull();
        expect(fixture.nativeElement.querySelector('app-task-content-editor')).toBeTruthy();

        fixture.componentInstance['resetPreview']();
        fixture.componentInstance['completeLocalConversion']({
            mode: 'fixed',
            frequency: 'week',
            interval: 1,
            weekdays: [4],
            anchorDate: '2026-12-08',
            endDate: null,
            dateField: 'planned_date',
            timeZone: 'UTC',
            unfinishedPolicy: 'replace',
        });
        fixture.detectChanges();
        (fixture.nativeElement.querySelector('.projected-row .schedule-task-btn') as HTMLButtonElement).click();
        fixture.detectChanges();

        expect(fixture.componentInstance['materializedTask']()).not.toBeNull();
        expect(fixture.nativeElement.querySelector('app-task-scheduler')).toBeTruthy();
    });

    it('keeps the materialized recurring task menu stable through repeated board checks', async () => {
        fixture.componentInstance['completeLocalConversion']({
            mode: 'fixed',
            frequency: 'week',
            interval: 1,
            weekdays: [4],
            anchorDate: '2026-12-08',
            endDate: null,
            dateField: 'planned_date',
            timeZone: 'UTC',
            unfinishedPolicy: 'replace',
        });
        fixture.detectChanges();
        await chooseProjectedMenuAction('Edit task');

        const cancelEdit = fixture.nativeElement.querySelector(
            '[aria-label="Cancel editing task"]',
        ) as HTMLButtonElement;
        expect(cancelEdit).toBeTruthy();
        cancelEdit.click();
        fixture.detectChanges();

        const taskRow = fixture.debugElement.query(By.css('app-task-row')).componentInstance as {
            recurrenceActionContext: () => unknown;
            menuItems: () => unknown;
        };
        const context = taskRow.recurrenceActionContext();
        const menuItems = taskRow.menuItems();
        const moreActions = fixture.nativeElement.querySelector(
            'app-task-row .more-actions-btn',
        ) as HTMLButtonElement;
        moreActions.click();
        fixture.detectChanges();
        await fixture.whenStable();

        for (let pass = 0; pass < 4; pass += 1) {
            fixture.detectChanges();
            await fixture.whenStable();
        }

        const menuText = document.querySelector('[role="menu"]')?.textContent ?? '';
        expect(menuText).toContain('Priority');
        expect(menuText).toContain('This occurrence');
        expect(menuText).toContain('Repetition');
        expect(taskRow.recurrenceActionContext()).toBe(context);
        expect(taskRow.menuItems()).toBe(menuItems);
    });

    it('shows rule-cutover removal of unmaterialized slots while retaining persisted task rows', () => {
        fixture.componentInstance['completeLocalConversion']({
            mode: 'fixed',
            frequency: 'week',
            interval: 1,
            weekdays: [4],
            anchorDate: '2026-12-08',
            endDate: null,
            dateField: 'planned_date',
            timeZone: 'UTC',
            unfinishedPolicy: 'replace',
        });
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelectorAll('app-projected-occurrence-row')).toHaveLength(1);
        fixture.nativeElement.querySelector('.recurring-preview__projection > button').click();
        fixture.detectChanges();

        expect(fixture.nativeElement.querySelectorAll('app-projected-occurrence-row')).toHaveLength(0);
        expect(fixture.nativeElement.querySelector('app-task-row')).toBeTruthy();
        expect(fixture.nativeElement.textContent).toContain('rule cutover removed the old unmaterialized projection');
    });

    it('switches the synthetic occurrence between Today and Upcoming date sections', () => {
        fixture.componentInstance['completeLocalConversion']({
            mode: 'fixed',
            frequency: 'week',
            interval: 1,
            weekdays: [4],
            anchorDate: '2026-12-08',
            endDate: null,
            dateField: 'planned_date',
            timeZone: 'UTC',
            unfinishedPolicy: 'replace',
        });
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('.recurring-preview__projection h3').textContent).toContain('Upcoming');
        expect(fixture.componentInstance['projectedOccurrences']()[0].originalScheduledDate).toBe('2026-12-10');

        fixture.nativeElement
            .querySelector('.recurring-preview__projection-modes[aria-label="Projected task date"] button')
            .click();
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('.recurring-preview__projection h3').textContent).toContain('Today');
        expect(fixture.componentInstance['projectedOccurrences']()[0].originalScheduledDate).toBe('2026-12-09');
    });
});
