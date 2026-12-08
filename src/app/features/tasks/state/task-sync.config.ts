import { InjectionToken } from '@angular/core';
import { environment } from '@/environments/environment';

export type TaskSyncConfig = {
    mode: 'postgres-changes' | 'broadcast' | 'api-only';
    /** Opt in only for a disposable/local schema that grants the read RPC. */
    recurrenceReadEnabled: boolean;
    /** Visible/online safety catch-up; 0 disables it explicitly. */
    safetyRefreshMs: number;
};

// Rollout is a deliberate build configuration change, never join-status detection.
export const TASK_SYNC_CONFIG = new InjectionToken<TaskSyncConfig>('TASK_SYNC_CONFIG', {
    providedIn: 'root',
    factory: () => {
        const mode =
            (environment as { taskSyncMode?: TaskSyncConfig['mode'] }).taskSyncMode ??
            'postgres-changes';
        return {
            mode,
            recurrenceReadEnabled:
                !environment.production &&
                mode === 'api-only' &&
                (environment as { recurrenceReadEnabled?: boolean }).recurrenceReadEnabled === true,
            safetyRefreshMs: 120_000,
        };
    },
});
