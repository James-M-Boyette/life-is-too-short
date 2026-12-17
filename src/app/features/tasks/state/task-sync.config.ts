import { InjectionToken } from '@angular/core';
import { environment } from '@/environments/environment';

export type TaskSyncConfig = {
    mode: 'postgres-changes' | 'broadcast' | 'api-only';
    /** Opt in only for a verified recurrence schema; production additionally requires the explicit build opt-in. */
    recurrenceReadEnabled: boolean;
    /** Visible/online safety catch-up; 0 disables it explicitly. */
    safetyRefreshMs: number;
};

type SyncEnvironment = {
    taskSyncMode?: TaskSyncConfig['mode'];
    recurrenceReadEnabled?: boolean;
    recurrenceProductionOptIn?: boolean;
    production: boolean;
};

export function createTaskSyncConfig(environment: SyncEnvironment): TaskSyncConfig {
    const mode = environment.taskSyncMode ?? 'postgres-changes';
    return {
        mode,
        recurrenceReadEnabled:
            mode === 'api-only' &&
            environment.recurrenceReadEnabled === true &&
            (!environment.production || environment.recurrenceProductionOptIn === true),
        safetyRefreshMs: 120_000,
    };
}

// Rollout is a deliberate build configuration change, never join-status detection.
export const TASK_SYNC_CONFIG = new InjectionToken<TaskSyncConfig>('TASK_SYNC_CONFIG', {
    providedIn: 'root',
    factory: () => createTaskSyncConfig(environment),
});
