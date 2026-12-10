import { describe, expect, it } from 'vitest';

import { environment } from './environment';
import { environment as productionEnvironment } from './environment.prod';

describe('Angular unit-test environment', () => {
    it('uses a synthetic loopback Supabase client configuration', () => {
        expect(new URL(environment.supabaseUrl).hostname).toBe('127.0.0.1');
        expect(environment.supabaseAnonKey).toBe('test-anon-key');
        expect(environment.taskSyncMode).toBe('api-only');
        expect(environment.recurrenceReadEnabled).toBe(false);
        expect(environment.production).toBe(false);
    });

    it('keeps the production environment API-only with recurrence disabled', () => {
        expect(productionEnvironment.taskSyncMode).toBe('api-only');
        expect(productionEnvironment.recurrenceReadEnabled).toBe(false);
        expect(productionEnvironment.production).toBe(true);
    });
});
