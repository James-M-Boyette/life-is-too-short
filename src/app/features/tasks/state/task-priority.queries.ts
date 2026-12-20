import type { SupabaseClient } from '@supabase/supabase-js';

import type { TaskPriority } from '@/features/tasks/models/task-priority.model';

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
        (row.icon_identifier !== null &&
            (typeof row.icon_identifier !== 'string' ||
                !/^[a-z][a-z0-9-]{0,31}$/.test(row.icon_identifier))) ||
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
    const activeNames = priorities.filter((priority) => priority.archived_at === null);
    const expectedNames = ['High', 'Low', 'Normal'];
    if (
        activeNames.length !== 3 ||
        expectedNames.some((name) => !activeNames.some((priority) => priority.name === name)) ||
        priorities.filter((priority) => priority.is_default && priority.archived_at === null)
            .length !== 1 ||
        !activeNames.some((priority) => priority.name === 'Normal' && priority.is_default)
    ) {
        throw new Error('The task-priority catalog is incomplete or has an invalid default.');
    }
    return priorities;
}
