import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideTablerIconConfig } from '@tabler/icons-angular';
import { vi } from 'vitest';

import { TopBarComponent } from './top-bar.component';

describe('TopBarComponent', () => {
    let component: TopBarComponent;
    let fixture: ComponentFixture<TopBarComponent>;

    beforeEach(async () => {
        await TestBed.configureTestingModule({
            imports: [TopBarComponent],
            providers: [provideTablerIconConfig({ size: 20, stroke: 1.75 })],
        }).compileComponents();

        fixture = TestBed.createComponent(TopBarComponent);
        component = fixture.componentInstance;
        await fixture.whenStable();
    });

    it('should create', () => {
        expect(component).toBeTruthy();
    });

    it('keeps named controls and hides their decorative SVGs without changing outputs', () => {
        const navigation = fixture.nativeElement.querySelector(
            '[aria-label="Show navigation"]',
        ) as HTMLButtonElement;
        const create = fixture.nativeElement.querySelector(
            '[aria-label="Add task"]',
        ) as HTMLButtonElement;
        const opened = vi.fn();
        const created = vi.fn();
        component.showNavigation.subscribe(opened);
        component.createTask.subscribe(created);
        expect(navigation).toBeTruthy();
        expect(create).toBeTruthy();
        const icons = Array.from(fixture.nativeElement.querySelectorAll('svg')) as SVGElement[];
        expect(icons).toHaveLength(2);
        for (const icon of icons) {
            expect(icon.getAttribute('aria-hidden')).toBe('true');
            expect(icon.getAttribute('focusable')).toBe('false');
            expect(icon.getAttribute('width')).toBe('20');
            expect(icon.getAttribute('stroke-width')).toBe('1.75');
            expect(icon.getAttribute('stroke')).toBe('currentColor');
        }
        navigation.click();
        create.click();
        expect(opened).toHaveBeenCalledOnce();
        expect(created).toHaveBeenCalledOnce();
        fixture.componentRef.setInput('navigationOpen', true);
        fixture.detectChanges();
        expect(navigation.getAttribute('aria-expanded')).toBe('true');
    });
});
