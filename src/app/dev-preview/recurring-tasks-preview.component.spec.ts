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
});
