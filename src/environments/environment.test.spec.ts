import { describe, expect, it } from 'vitest';

import { environment } from './environment';
import { environment as productionEnvironment } from './environment.prod';
import { environment as recurringProductionEnvironment } from './environment.prod-recurring';
import { createTaskSyncConfig } from '@/features/tasks/state/task-sync.config';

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
        expect(productionEnvironment).not.toHaveProperty('recurrenceProductionOptIn', true);
        expect(createTaskSyncConfig(productionEnvironment).recurrenceReadEnabled).toBe(false);
    });

    it('enables recurrence only in the explicit production opt-in and only with API-only sync', () => {
        expect(recurringProductionEnvironment.production).toBe(true);
        expect(recurringProductionEnvironment.taskSyncMode).toBe('api-only');
        expect(recurringProductionEnvironment.recurrenceProductionOptIn).toBe(true);
        expect(createTaskSyncConfig(recurringProductionEnvironment).recurrenceReadEnabled).toBe(true);
        expect(
            createTaskSyncConfig({
                ...recurringProductionEnvironment,
                taskSyncMode: 'postgres-changes',
            }).recurrenceReadEnabled,
        ).toBe(false);
    });
});
