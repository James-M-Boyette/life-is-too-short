import { DestroyRef, Injectable, computed, inject, signal } from '@angular/core';
import type { Session } from '@supabase/supabase-js';
import { SUPABASE_CLIENT } from './supabase.client';

@Injectable({ providedIn: 'root' })
export class AuthStore {
    private readonly auth = inject(SUPABASE_CLIENT).auth;
    private readonly pendingInitialSession = signal(true);
    readonly initializing = this.pendingInitialSession.asReadonly();
    readonly session = signal<Session | null>(null);
    /** Changes when the authenticated session identity changes, not on routine SDK notifications. */
    readonly sessionGeneration = signal(0);
    private authSessionIdentity: string | null = null;

    readonly user = computed(() => this.session()?.user ?? null);
    readonly userId = computed(() => this.user()?.id ?? null);
    readonly isAuthed = computed(() => !!this.userId());

    constructor() {
        const { data: { subscription } } = this.auth.onAuthStateChange((event, session) => {
            // INITIAL_SESSION follows SDK restoration and URL handling. A
            // live event may already have provided a newer session decision.
            if (event === 'INITIAL_SESSION' && !this.initializing()) return;
            const nextIdentity = this.identityForSession(session);
            if (
                (event === 'SIGNED_OUT' && this.authSessionIdentity !== null) ||
                (session !== null &&
                    nextIdentity !== null &&
                    ((this.authSessionIdentity === null && event === 'SIGNED_IN') ||
                        (this.authSessionIdentity !== null &&
                            nextIdentity !== this.authSessionIdentity)))
            )
                this.sessionGeneration.update((generation) => generation + 1);
            this.authSessionIdentity = nextIdentity;
            this.session.set(session);
            this.pendingInitialSession.set(false);
        });
        inject(DestroyRef).onDestroy(() => subscription.unsubscribe());
    }

    private identityForSession(session: Session | null): string | null {
        if (!session) return null;
        let sessionId: string | null = null;
        try {
            const payload = session.access_token.split('.')[1];
            if (payload) {
                const normalized = payload.replace(/-/g, '+').replace(/_/g, '/');
                const claims = JSON.parse(atob(normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '='))) as {
                    session_id?: unknown;
                };
                if (typeof claims.session_id === 'string' && claims.session_id)
                    sessionId = claims.session_id;
            }
        } catch {
            // Tests, custom auth providers, and pre-session JWTs may omit a readable session claim.
        }
        return `${session.user.id}:${sessionId ?? session.refresh_token}`;
    }

    async signUp(email: string, password: string) {
        const emailRedirectTo = new URL('auth/callback', document.baseURI).toString();

        const { error } = await this.auth.signUp({
            email,
            password,
            options: { emailRedirectTo },
        });

        if (error) throw error;
    }

    async signIn(email: string, password: string) {
        const { error } = await this.auth.signInWithPassword({ email, password });
        if (error) throw error;
    }

    async signOut() {
        const { error } = await this.auth.signOut();
        if (error) throw error;
    }
}
