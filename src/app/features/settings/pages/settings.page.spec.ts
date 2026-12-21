import { ComponentFixture, TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { afterEach, beforeEach, vi } from 'vitest';

import type { TaskPriority } from '@/features/tasks/models/task-priority.model';
import type { TaskPriorityDefinitionUpdate } from '@/features/tasks/state/task-priority.queries';
import { TasksStore } from '@/features/tasks/state/tasks.store';
import { SettingsPage } from './settings.page';

function priorities(): TaskPriority[] {
    return [
        {
            id: 'high', user_id: 'owner', name: 'High', sort_order: 10,
            text_color: '#FFFFFF', background_color: '#AD3029', icon_identifier: 'flag',
            is_default: false, archived_at: null, created_at: '2026-01-01T00:00:00Z',
            updated_at: '2026-01-01T00:00:00Z',
        },
        {
            id: 'normal', user_id: 'owner', name: 'Normal', sort_order: 20,
            text_color: '#FFFFFF', background_color: '#176C84', icon_identifier: null,
            is_default: true, archived_at: null, created_at: '2026-01-01T00:00:00Z',
            updated_at: '2026-01-01T00:00:00Z',
        },
        {
            id: 'low', user_id: 'owner', name: 'Low', sort_order: 30,
            text_color: '#52666B', background_color: '#EAF2F1', icon_identifier: null,
            is_default: false, archived_at: null, created_at: '2026-01-01T00:00:00Z',
            updated_at: '2026-01-01T00:00:00Z',
        },
    ];
}

describe('SettingsPage', () => {
    let fixture: ComponentFixture<SettingsPage>;
    let store: ReturnType<typeof createStore>;

    function createStore() {
        const priorityRows = signal(priorities());
        const automatic = signal(true);
        const revision = signal<number | null>(1);
        const saving = signal(false);
        const error = signal<string | null>(null);
        const savePrioritySettings = vi.fn(
            async (
                updates: TaskPriorityDefinitionUpdate[],
                autoAssignDefaultPriority: boolean,
                _expectedRevision?: number | null,
            ) => {
            priorityRows.set(updates.map((update) => ({
                ...update,
                user_id: 'owner',
                archived_at: null,
                created_at: '2026-01-01T00:00:00Z',
                updated_at: '2026-01-02T00:00:00Z',
            })));
            automatic.set(autoAssignDefaultPriority);
            revision.update((value) => (value ?? 0) + 1);
            },
        );
        return {
            priorities: priorityRows,
            prioritiesLoading: signal(false),
            prioritiesAvailable: signal(true),
            prioritiesError: signal<string | null>(null),
            autoAssignDefaultPriority: automatic,
            prioritySettingsRevision: revision,
            prioritySettingsSaving: saving,
            prioritySettingsError: error,
            savePrioritySettings,
            retryTaskPriorities: vi.fn(),
        };
    }

    beforeEach(async () => {
        vi.stubGlobal('matchMedia', vi.fn().mockImplementation((query: string) => ({
            matches: false,
            media: query,
            onchange: null,
            addListener: vi.fn(),
            removeListener: vi.fn(),
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
            dispatchEvent: vi.fn(),
        })));
        store = createStore();
        await TestBed.configureTestingModule({
            imports: [SettingsPage],
            providers: [{ provide: TasksStore, useValue: store }],
        }).compileComponents();
        fixture = TestBed.createComponent(SettingsPage);
        fixture.detectChanges();
        await fixture.whenStable();
    });

    afterEach(() => vi.unstubAllGlobals());

    it('shows configured priorities in order, marks the default and provides accessible reorder controls', () => {
        const labels = Array.from(
            fixture.nativeElement.querySelectorAll(
                '.priority-list__preview span:last-child',
            ) as NodeListOf<HTMLElement>,
        ).map((node) => node.textContent?.trim());
        expect(labels).toEqual(['High', 'Normal', 'Low']);
        expect(fixture.nativeElement.querySelector('.default-label')?.textContent.trim()).toBe('Default');
        expect(fixture.nativeElement.querySelector('[aria-label="Move High down"]')).toBeTruthy();
    });

    it('saves a customized definition and transfers the single default atomically', async () => {
        (fixture.nativeElement.querySelector('[aria-label="Edit High priority"]') as HTMLButtonElement).click();
        fixture.detectChanges();
        await fixture.whenStable();
        const name = document.body.querySelector('[name="priorityName"]') as HTMLInputElement;
        name.value = 'Urgent';
        name.dispatchEvent(new Event('input', { bubbles: true }));
        const defaultChoice = document.body.querySelector(
            'input[name="priorityDefault"]',
        ) as HTMLInputElement;
        defaultChoice.click();
        fixture.detectChanges();
        await fixture.whenStable();
        const save = Array.from<HTMLButtonElement>(document.body.querySelectorAll('button'))
            .find((button) => button.textContent?.trim() === 'Save') as HTMLButtonElement;
        expect(save.disabled).toBe(false);
        save.click();
        fixture.detectChanges();
        await fixture.whenStable();

        expect(store.savePrioritySettings).toHaveBeenCalledOnce();
        const [saved, automatic] = store.savePrioritySettings.mock.calls[0];
        expect(saved.find((priority) => priority.id === 'high')).toMatchObject({
            name: 'Urgent',
            is_default: true,
            sort_order: 0,
        });
        expect(saved.filter((priority) => priority.is_default)).toHaveLength(1);
        expect(automatic).toBe(true);
        expect(store.savePrioritySettings.mock.calls[0][2]).toBe(1);
        expect(fixture.nativeElement.querySelector('.settings-page').textContent).toContain('Urgent');
    });

    it('restores the checkbox to the last confirmed value after a failed preference save', async () => {
        store.savePrioritySettings.mockRejectedValueOnce(new Error('network failure'));
        const checkbox = fixture.nativeElement.querySelector('.automatic-assignment input') as HTMLInputElement;
        checkbox.click();
        fixture.detectChanges();
        await fixture.whenStable();
        expect(store.savePrioritySettings).toHaveBeenCalledOnce();
        expect(store.savePrioritySettings.mock.calls[0][1]).toBe(false);
        expect(store.autoAssignDefaultPriority()).toBe(true);
        expect(checkbox.checked).toBe(true);
    });

    it('keeps an editor draft bound to its opening revision and offers an explicit reload after conflict', async () => {
        (fixture.nativeElement.querySelector('[aria-label="Edit High priority"]') as HTMLButtonElement).click();
        fixture.detectChanges();
        await fixture.whenStable();

        store.prioritySettingsRevision.set(2);
        fixture.detectChanges();
        const save = Array.from<HTMLButtonElement>(document.body.querySelectorAll('button'))
            .find((button) => button.textContent?.trim() === 'Save') as HTMLButtonElement;
        save.click();
        fixture.detectChanges();

        expect(store.savePrioritySettings).not.toHaveBeenCalled();
        expect(document.body.textContent).toContain('changed while you were editing');
        const reload = Array.from(document.body.querySelectorAll('button')).find(
            (button) => button.textContent?.trim() === 'Reload settings',
        );
        expect(reload).toBeTruthy();
        reload?.click();
        await fixture.whenStable();
        expect(store.retryTaskPriorities).toHaveBeenCalledOnce();
    });

    it('persists accessible button-based reordering without changing priority identities', async () => {
        (fixture.nativeElement.querySelector('[aria-label="Move High down"]') as HTMLButtonElement).click();
        fixture.detectChanges();
        await fixture.whenStable();

        expect(store.savePrioritySettings).toHaveBeenCalledOnce();
        expect(store.savePrioritySettings.mock.calls[0][0].map((priority) => priority.id)).toEqual([
            'normal', 'high', 'low',
        ]);
        expect(Array.from(
            fixture.nativeElement.querySelectorAll('.priority-list__preview span:last-child') as NodeListOf<HTMLElement>,
        ).map((node) => node.textContent?.trim())).toEqual(['Normal', 'High', 'Low']);
    });

    it('offers accessible visual icon buttons and updates selection and preview immediately', async () => {
        (fixture.nativeElement.querySelector('[aria-label="Edit High priority"]') as HTMLButtonElement).click();
        fixture.detectChanges();
        await fixture.whenStable();

        const bolt = document.body.querySelector(
            '.priority-icon-grid__option[aria-label="Bolt"]',
        ) as HTMLButtonElement;
        expect(bolt.type).toBe('button');
        expect(bolt.getAttribute('aria-pressed')).toBe('false');
        bolt.focus();
        bolt.click();
        fixture.detectChanges();
        await fixture.whenStable();
        expect(document.activeElement).toBe(bolt);
        expect(bolt.getAttribute('aria-pressed')).toBe('true');
        expect(document.body.querySelector('.priority-editor__preview tabler-icon svg')).toBeTruthy();

        const noIcon = document.body.querySelector(
            '.priority-icon-grid__option[aria-label="No icon"]',
        ) as HTMLButtonElement;
        expect(noIcon.getAttribute('aria-pressed')).toBe('false');
        noIcon.click();
        fixture.detectChanges();
        await fixture.whenStable();
        expect(noIcon.getAttribute('aria-pressed')).toBe('true');
        expect(document.body.querySelector('.priority-editor__preview tabler-icon svg')).toBeNull();
    });

    it('keeps insufficient contrast advisory while allowing valid colors to save', async () => {
        (fixture.nativeElement.querySelector('[aria-label="Edit High priority"]') as HTMLButtonElement).click();
        fixture.detectChanges();
        await fixture.whenStable();
        const textColor = document.body.querySelector('[name="priorityTextColor"]') as HTMLInputElement;
        textColor.value = '#777777';
        textColor.dispatchEvent(new Event('input', { bubbles: true }));
        const backgroundColor = document.body.querySelector(
            '[name="priorityBackgroundColor"]',
        ) as HTMLInputElement;
        backgroundColor.value = '#777777';
        backgroundColor.dispatchEvent(new Event('input', { bubbles: true }));
        fixture.detectChanges();

        const save = Array.from<HTMLButtonElement>(document.body.querySelectorAll('button'))
            .find((button: HTMLButtonElement) => button.textContent?.trim() === 'Save') as HTMLButtonElement;
        expect(save.disabled).toBe(false);
        expect(document.body.querySelector('.priority-editor .settings-help')?.textContent).toContain(
            'may be difficult to read',
        );
        save.click();
        fixture.detectChanges();
        await fixture.whenStable();
        expect(store.savePrioritySettings).toHaveBeenCalledOnce();
        expect(store.savePrioritySettings.mock.calls[0][0].find((priority) => priority.id === 'high'))
            .toMatchObject({ text_color: '#777777', background_color: '#777777' });
    });

    it('continues to reject duplicate priority names', async () => {
        (fixture.nativeElement.querySelector('[aria-label="Edit High priority"]') as HTMLButtonElement).click();
        fixture.detectChanges();
        await fixture.whenStable();
        const name = document.body.querySelector('[name="priorityName"]') as HTMLInputElement;
        name.value = 'Normal';
        name.dispatchEvent(new Event('input', { bubbles: true }));
        fixture.detectChanges();

        const save = Array.from<HTMLButtonElement>(document.body.querySelectorAll('button'))
            .find((button: HTMLButtonElement) => button.textContent?.trim() === 'Save') as HTMLButtonElement;
        expect(save.disabled).toBe(true);
        expect(document.body.querySelectorAll('.field-error').length).toBeGreaterThan(0);
        expect(store.savePrioritySettings).not.toHaveBeenCalled();
    });
});
