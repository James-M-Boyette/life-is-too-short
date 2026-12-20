import { ComponentFixture, TestBed } from '@angular/core/testing';
import { vi } from 'vitest';

import type { ProjectedOccurrence } from '@/features/tasks/recurrence/recurrence-read.model';
import type { TaskPriority } from '@/features/tasks/models/task-priority.model';
import { ProjectedOccurrenceRowComponent } from './projected-occurrence-row.component';

const projection: ProjectedOccurrence = {
    kind: 'projection',
    seriesId: 'series-1',
    ruleVersionId: 'rule-1',
    slotIndex: 2,
    slotKey: '["series-1","rule-1",2]',
    dateField: 'planned_date',
    originalScheduledDate: '2026-12-11',
    availableOn: { date: '2026-12-11', timeZone: 'UTC' },
    expiresOn: null,
    title: 'Water the garden',
    description: null,
    projectId: null,
};

describe('ProjectedOccurrenceRowComponent', () => {
    let fixture: ComponentFixture<ProjectedOccurrenceRowComponent>;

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
            imports: [ProjectedOccurrenceRowComponent],
        }).compileComponents();
        fixture = TestBed.createComponent(ProjectedOccurrenceRowComponent);
        fixture.componentRef.setInput('projection', projection);
        document.body.appendChild(fixture.nativeElement);
        fixture.detectChanges();
    });

    afterEach(() => {
        fixture.destroy();
        fixture.nativeElement.remove();
        vi.unstubAllGlobals();
    });

    it('uses a compact completion, schedule and menu presentation without drag behavior', () => {
        expect(fixture.nativeElement.querySelectorAll('.projected-row > button')).toHaveLength(1);
        expect(
            fixture.nativeElement.querySelectorAll('.projected-row__actions button'),
        ).toHaveLength(2);
        expect(
            fixture.nativeElement.querySelector('.complete-toggle').getAttribute('aria-label'),
        ).toBe('Mark Water the garden done');
        expect(fixture.nativeElement.querySelector('.title-btn').textContent).toContain(
            'Water the garden',
        );
        expect(fixture.nativeElement.querySelector('p-tieredmenu')).toBeTruthy();
        expect(fixture.nativeElement.textContent).toContain('Projected · Planned');
        expect(fixture.nativeElement.querySelector('[cdkDrag]')).toBeNull();
    });

    it('sends completion and schedule intentions without converting the projection into a task', () => {
        const actionRequested = vi.fn();
        fixture.componentInstance.actionRequested.subscribe(actionRequested);
        fixture.nativeElement.querySelector('.complete-toggle').click();
        fixture.nativeElement.querySelector('.schedule-task-btn').click();

        expect(actionRequested).toHaveBeenCalledTimes(2);
        expect(actionRequested.mock.calls.map(([request]) => request.action)).toEqual([
            'complete',
            'reschedule',
        ]);
        expect(actionRequested.mock.calls[0][0].projection).toBe(projection);
        expect('id' in actionRequested.mock.calls[0][0].projection).toBe(false);
    });

    it('renders projected priority foreground and background colors together', () => {
        const high: TaskPriority = {
            id: 'priority-high',
            user_id: 'user-1',
            name: 'High',
            sort_order: 10,
            text_color: '#FFFFFF',
            background_color: '#AD3029',
            icon_identifier: 'flag',
            is_default: false,
            archived_at: null,
            created_at: '2026-12-01T00:00:00Z',
            updated_at: '2026-12-01T00:00:00Z',
        };
        fixture.componentRef.setInput('projection', { ...projection, priorityId: high.id });
        fixture.componentRef.setInput('priorities', [high]);
        fixture.detectChanges();

        const indicator = fixture.nativeElement.querySelector('.priority-indicator') as HTMLElement;
        expect(indicator.textContent.trim()).toBe('High');
        expect(indicator.style.color).toBe('rgb(255, 255, 255)');
        expect(indicator.style.backgroundColor).toBe('rgb(173, 48, 41)');
    });

    it('opens the occurrence and repetition menu groups and restores focus on Escape', async () => {
        fixture.componentRef.setInput('canManageSeries', true);
        fixture.detectChanges();
        const trigger = fixture.nativeElement.querySelector(
            '.more-actions-btn',
        ) as HTMLButtonElement;
        trigger.focus();
        trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
        fixture.detectChanges();
        await fixture.whenStable();

        const menu = document.querySelector('[aria-label="Actions for Water the garden"]');
        expect(menu?.textContent).toContain('This occurrence');
        expect(menu?.textContent).toContain('Edit task');
        expect(menu?.textContent).toContain('Skip occurrence');
        expect(menu?.textContent).toContain('Repetition');
        expect(menu?.textContent).toContain('Pause repetition');
        expect(menu?.textContent).toContain('End repetition');
        expect(trigger.getAttribute('aria-expanded')).toBe('true');

        document
            .querySelector('[role="menu"]')!
            .dispatchEvent(
                new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }),
            );
        await vi.waitFor(() => expect(trigger.getAttribute('aria-expanded')).toBe('false'));
        expect(document.activeElement).toBe(trigger);
    });

    it('emits Pause directly from the repetition menu', async () => {
        fixture.componentRef.setInput('canManageSeries', true);
        fixture.detectChanges();
        const requested = vi.fn();
        fixture.componentInstance.seriesActionRequested.subscribe(requested);
        const trigger = fixture.nativeElement.querySelector(
            '.more-actions-btn',
        ) as HTMLButtonElement;
        trigger.click();
        fixture.detectChanges();
        await fixture.whenStable();
        const pause = Array.from(
            document.querySelectorAll<HTMLElement>('[role="menuitem"] a'),
        ).find((item) => item.textContent?.includes('Pause repetition'))!;
        pause.click();

        expect(requested).toHaveBeenCalledExactlyOnceWith({
            projection,
            action: 'pause',
            trigger,
        });
    });
});
