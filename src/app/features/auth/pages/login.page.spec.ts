import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { AuthStore } from '@/shared/supabase/auth.store';
import { LoginPage } from './login.page';

describe('LoginPage accessible labels', () => {
    it('associates visible labels with the native email and PrimeNG password inputs', async () => {
        await TestBed.configureTestingModule({
            imports: [LoginPage],
            providers: [
                provideRouter([]),
                { provide: AuthStore, useValue: { isAuthed: () => false } },
            ],
        }).compileComponents();
        const fixture = TestBed.createComponent(LoginPage);
        await fixture.whenStable();

        for (const [id, name, type] of [
            ['login-email', 'Email', 'email'],
            ['login-password', 'Password', 'password'],
        ]) {
            const input = fixture.nativeElement.querySelector('input#' + id) as HTMLInputElement;
            expect(input).toBeTruthy();
            expect(input.type).toBe(type);
            expect(input.labels).toHaveLength(1);
            expect(input.labels![0].textContent?.trim()).toBe(name);
            expect(input.labels![0].control).toBe(input);
        }
        expect(fixture.nativeElement.querySelector('p-password input').autocomplete).toBe('current-password');
        fixture.destroy();
    });
});
