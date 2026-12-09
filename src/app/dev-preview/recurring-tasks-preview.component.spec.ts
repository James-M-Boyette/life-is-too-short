import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { RecurringTasksPreviewComponent } from './recurring-tasks-preview.component';

describe('RecurringTasksPreviewComponent', () => {
    let fixture: ComponentFixture<RecurringTasksPreviewComponent>;

    beforeEach(async () => {
        await TestBed.configureTestingModule({
            imports: [RecurringTasksPreviewComponent],
            providers: [provideRouter([])],
        }).compileComponents();
        fixture = TestBed.createComponent(RecurringTasksPreviewComponent);
        fixture.detectChanges();
    });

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
});
