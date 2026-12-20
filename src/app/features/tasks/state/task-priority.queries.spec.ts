import type { SupabaseClient } from '@supabase/supabase-js';

import { readTaskPriorities } from './task-priority.queries';

function rows(ownerId = 'owner') {
    return [
        ['high', 'High', 10, '#FFFFFF', '#AD3029', 'flag', false],
        ['normal', 'Normal', 20, '#FFFFFF', '#176C84', null, true],
        ['low', 'Low', 30, '#52666B', '#EAF2F1', null, false],
    ].map(([id, name, sort_order, text_color, background_color, icon_identifier, is_default]) => ({
        id,
        user_id: ownerId,
        name,
        sort_order,
        text_color,
        background_color,
        icon_identifier,
        is_default,
        archived_at: null,
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z',
    }));
}

function clientResponse(data: unknown, error: unknown = null) {
    const query = {
        eq: vi.fn(() => query),
        order: vi.fn(() => query),
        abortSignal: vi.fn(() => query),
        then: (resolve: (value: unknown) => unknown) => Promise.resolve(resolve({ data, error })),
    };
    const client = { from: vi.fn(() => ({ select: vi.fn(() => query) })) };
    return { client: client as unknown as SupabaseClient, query, from: client.from };
}

describe('readTaskPriorities', () => {
    it('reads the complete owner-scoped priority catalog in sort order', async () => {
        const { client, query, from } = clientResponse(rows());

        const result = await readTaskPriorities(client, 'owner');

        expect(from).toHaveBeenCalledExactlyOnceWith('task_priorities');
        expect(query.eq).toHaveBeenCalledExactlyOnceWith('user_id', 'owner');
        expect(query.order).toHaveBeenCalledTimes(2);
        expect(result.map((priority) => priority.name)).toEqual(['High', 'Normal', 'Low']);
        expect(result.find((priority) => priority.is_default)?.name).toBe('Normal');
    });

    it('rejects foreign-owner rows and malformed or incomplete catalogs', async () => {
        const foreign = clientResponse(rows('another-owner'));
        await expect(readTaskPriorities(foreign.client, 'owner')).rejects.toThrow(
            'malformed or foreign-owner',
        );

        const incomplete = clientResponse(rows().slice(0, 2));
        await expect(readTaskPriorities(incomplete.client, 'owner')).rejects.toThrow(
            'catalog is incomplete',
        );

        const malformed = rows();
        malformed[0].background_color = 'url(javascript:alert(1))';
        await expect(readTaskPriorities(clientResponse(malformed).client, 'owner')).rejects.toThrow(
            'malformed or foreign-owner',
        );
    });

    it('reports the additive-migration boundary without hiding other database errors', async () => {
        const missing = clientResponse(null, { code: '42P01', message: 'missing relation' });
        await expect(readTaskPriorities(missing.client, 'owner')).rejects.toThrow(
            'not available until their database migration is installed',
        );

        const denied = clientResponse(null, { code: '42501', message: 'permission denied' });
        await expect(readTaskPriorities(denied.client, 'owner')).rejects.toThrow(
            'Unable to read task priorities: permission denied',
        );
    });
});
