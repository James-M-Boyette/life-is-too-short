import type { SupabaseClient } from '@supabase/supabase-js';

import type { TaskPriority } from '@/features/tasks/models/task-priority.model';
import {
    hasWcagAaContrast,
    TASK_PRIORITY_ICON_OPTIONS,
} from '@/features/tasks/utils/task-priority.util';

interface PriorityRow extends Record<string, unknown> {
    readonly id?: unknown;
    readonly user_id?: unknown;
    readonly name?: unknown;
    readonly sort_order?: unknown;
    readonly text_color?: unknown;
    readonly background_color?: unknown;
    readonly icon_identifier?: unknown;
    readonly is_default?: unknown;
    readonly archived_at?: unknown;
    readonly created_at?: unknown;
    readonly updated_at?: unknown;
}

export interface TaskPriorityPreference {
    readonly autoAssignDefaultPriority: boolean;
    readonly revision: number | null;
    readonly customizationAvailable: boolean;
}

export interface TaskPriorityDefinitionUpdate {
    readonly id: string;
    readonly name: string;
    readonly sort_order: number;
    readonly text_color: string;
    readonly background_color: string;
    readonly icon_identifier: string | null;
    readonly is_default: boolean;
}

export interface TaskPrioritySettingsReceipt {
    readonly priorities: readonly TaskPriority[];
    readonly autoAssignDefaultPriority: boolean;
    readonly revision: number;
}

export interface TaskPrioritySettingsSnapshot extends TaskPriorityPreference {
    readonly priorities: readonly TaskPriority[];
}

function validateCatalog(priorities: readonly TaskPriority[]): void {
    const active = priorities.filter((priority) => priority.archived_at === null);
    const defaultCount = active.filter((priority) => priority.is_default).length;
    if (
        active.length < 1 ||
        defaultCount !== 1 ||
        new Set(active.map((priority) => priority.id)).size !== active.length ||
        new Set(active.map((priority) => priority.name.toLocaleLowerCase())).size !==
            active.length ||
        new Set(active.map((priority) => priority.sort_order)).size !== active.length
    ) {
        throw new Error('The task-priority catalog is incomplete or has an invalid default.');
    }
}

function validatePriority(row: PriorityRow, ownerId: string): TaskPriority {
    if (
        typeof row.id !== 'string' ||
        row.user_id !== ownerId ||
        typeof row.name !== 'string' ||
        row.name.trim().length === 0 ||
        !Number.isSafeInteger(row.sort_order) ||
        (row.sort_order as number) < 0 ||
        typeof row.text_color !== 'string' ||
        !/^#[0-9a-f]{6}$/i.test(row.text_color) ||
        typeof row.background_color !== 'string' ||
        !/^#[0-9a-f]{6}$/i.test(row.background_color) ||
        !hasWcagAaContrast(row.text_color, row.background_color) ||
        (row.icon_identifier !== null &&
            (typeof row.icon_identifier !== 'string' ||
                !TASK_PRIORITY_ICON_OPTIONS.some((option) => option.id === row.icon_identifier))) ||
        typeof row.is_default !== 'boolean' ||
        (row.archived_at !== null && typeof row.archived_at !== 'string') ||
        typeof row.created_at !== 'string' ||
        !Number.isFinite(Date.parse(row.created_at)) ||
        typeof row.updated_at !== 'string' ||
        !Number.isFinite(Date.parse(row.updated_at))
    ) {
        throw new Error(
            'The task-priority response contained malformed or foreign-owner metadata.',
        );
    }

    return row as TaskPriority;
}

export async function readTaskPriorities(
    client: SupabaseClient,
    ownerId: string,
    signal?: AbortSignal,
): Promise<readonly TaskPriority[]> {
    if (!ownerId) throw new Error('A task-priority read requires an authenticated owner.');

    let query: any = client
        .from('task_priorities')
        .select('*')
        .eq('user_id', ownerId)
        .order('sort_order', { ascending: true })
        .order('id', { ascending: true });
    if (signal) query = query.abortSignal(signal);

    const { data, error } = await query;
    if (error) {
        if (error.code === '42P01' || error.code === 'PGRST205') {
            throw new Error(
                'Task priorities are not available until their database migration is installed.',
            );
        }
        throw new Error(`Unable to read task priorities: ${error.message}`);
    }
    if (!Array.isArray(data))
        throw new Error('The task-priority response was not a complete list.');

    const priorities = data.map((row: unknown) => {
        if (!row || typeof row !== 'object' || Array.isArray(row)) {
            throw new Error('The task-priority response contained a malformed row.');
        }
        return validatePriority(row as PriorityRow, ownerId);
    });
    validateCatalog(priorities);
    return priorities;
}

export async function readTaskPriorityPreference(
    client: SupabaseClient,
    ownerId: string,
    signal?: AbortSignal,
): Promise<TaskPriorityPreference> {
    if (!ownerId)
        throw new Error('A task-priority preference read requires an authenticated owner.');

    let query: any = client
        .from('task_priority_preferences')
        .select('user_id,auto_assign_default_priority,revision')
        .eq('user_id', ownerId)
        .maybeSingle();
    if (signal) query = query.abortSignal(signal);

    const { data, error } = await query;
    if (error) {
        if (error.code === '42P01' || error.code === 'PGRST205') {
            // The original Phase 1 migration had the same enabled-by-default behavior.
            return {
                autoAssignDefaultPriority: true,
                revision: null,
                customizationAvailable: false,
            };
        }
        throw new Error(`Unable to read task-priority settings: ${error.message}`);
    }
    if (
        !data ||
        data.user_id !== ownerId ||
        typeof data.auto_assign_default_priority !== 'boolean' ||
        !Number.isSafeInteger(data.revision) ||
        data.revision < 1
    ) {
        throw new Error('The task-priority settings response was incomplete or foreign-owned.');
    }
    return {
        autoAssignDefaultPriority: data.auto_assign_default_priority,
        revision: data.revision,
        customizationAvailable: true,
    };
}

export async function readTaskPrioritySettings(
    client: SupabaseClient,
    ownerId: string,
    signal?: AbortSignal,
): Promise<TaskPrioritySettingsSnapshot> {
    if (!ownerId) throw new Error('A task-priority read requires an authenticated owner.');

    let query: any = client.rpc('read_task_priority_settings');
    if (signal) query = query.abortSignal(signal);
    const { data, error } = await query;
    if (error) {
        const missingRpc = error.code === '42883' || error.code === 'PGRST202';
        if (!missingRpc) {
            throw new Error(`Unable to read task-priority settings: ${error.message}`);
        }

        // Before the customization migration, the catalog is immutable to API
        // clients and the only preference is the fixed default-on behavior.
        const [priorities, preference] = await Promise.all([
            readTaskPriorities(client, ownerId, signal),
            readTaskPriorityPreference(client, ownerId, signal),
        ]);
        if (preference.customizationAvailable) {
            throw new Error(
                'Priority settings are installed but their coherent read operation is unavailable. Reload after the database API is refreshed.',
            );
        }
        return { ...preference, priorities };
    }

    if (!data || typeof data !== 'object' || Array.isArray(data)) {
        throw new Error('The task-priority settings snapshot was malformed.');
    }
    const row = data as Record<string, unknown>;
    if (
        row['user_id'] !== ownerId ||
        typeof row['auto_assign_default_priority'] !== 'boolean' ||
        !Number.isSafeInteger(row['revision']) ||
        (row['revision'] as number) < 1 ||
        !Array.isArray(row['priorities'])
    ) {
        throw new Error('The task-priority settings snapshot was incomplete or foreign-owned.');
    }
    const priorities = (row['priorities'] as unknown[]).map((item: unknown) => {
        if (!item || typeof item !== 'object' || Array.isArray(item)) {
            throw new Error('The task-priority settings snapshot contained a malformed row.');
        }
        return validatePriority(item as PriorityRow, ownerId);
    });
    validateCatalog(priorities);
    return {
        priorities,
        autoAssignDefaultPriority: row['auto_assign_default_priority'],
        revision: row['revision'] as number,
        customizationAvailable: true,
    };
}

export async function saveTaskPrioritySettings(
    client: SupabaseClient,
    ownerId: string,
    priorities: readonly TaskPriorityDefinitionUpdate[],
    autoAssignDefaultPriority: boolean,
    expectedRevision: number,
): Promise<TaskPrioritySettingsReceipt> {
    if (!ownerId) throw new Error('A task-priority update requires an authenticated owner.');
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1) {
        throw new Error('Task-priority settings cannot be saved without a current revision.');
    }

    const { data, error } = await client.rpc('save_task_priority_settings', {
        p_priorities: priorities,
        p_auto_assign_default_priority: autoAssignDefaultPriority,
        p_expected_revision: expectedRevision,
    });
    if (error) {
        if (error.code === '40001') {
            throw new Error(
                'Priority settings changed in another session. Reload the latest settings before saving again.',
            );
        }
        throw new Error(`Unable to save task-priority settings: ${error.message}`);
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
        throw new Error('The task-priority update returned an invalid receipt.');
    }
    const row = data as Record<string, unknown>;
    if (
        !Array.isArray(row['priorities']) ||
        typeof row['auto_assign_default_priority'] !== 'boolean' ||
        !Number.isSafeInteger(row['revision']) ||
        (row['revision'] as number) <= expectedRevision
    ) {
        throw new Error('The task-priority update returned incomplete or stale settings.');
    }
    const saved = (row['priorities'] as unknown[]).map((item: unknown) => {
        if (!item || typeof item !== 'object' || Array.isArray(item)) {
            throw new Error('The task-priority update returned a malformed definition.');
        }
        return validatePriority(item as PriorityRow, ownerId);
    });
    validateCatalog(saved);
    return {
        priorities: saved,
        autoAssignDefaultPriority: row['auto_assign_default_priority'],
        revision: row['revision'] as number,
    };
}
