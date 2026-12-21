import type { SupabaseClient } from '@supabase/supabase-js';

import {
    readTaskPriorities,
    readTaskPriorityPreference,
    readTaskPrioritySettings,
    saveTaskPrioritySettings,
} from './task-priority.queries';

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
        maybeSingle: vi.fn(() => Promise.resolve({ data, error })),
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

        const incomplete = clientResponse([]);
        await expect(readTaskPriorities(incomplete.client, 'owner')).rejects.toThrow(
            'catalog is incomplete',
        );

        const malformed = rows();
        malformed[0].background_color = 'url(javascript:alert(1))';
        await expect(readTaskPriorities(clientResponse(malformed).client, 'owner')).rejects.toThrow(
            'malformed or foreign-owner',
        );
    });

    it('accepts well-formed low-contrast colors while rejecting malformed hexadecimal colors', async () => {
        const lowContrast = rows();
        lowContrast[0].text_color = '#777777';
        lowContrast[0].background_color = '#777777';
        const result = await readTaskPriorities(clientResponse(lowContrast).client, 'owner');
        expect(result[0]).toMatchObject({ text_color: '#777777', background_color: '#777777' });

        const malformed = rows();
        malformed[0].text_color = '#77GG77';
        await expect(
            readTaskPriorities(clientResponse(malformed).client, 'owner'),
        ).rejects.toThrow('malformed or foreign-owner');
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

    it('accepts owner-defined names and a selected default without relying on seed labels', async () => {
        const customizable = rows();
        customizable[0].name = 'Urgent';
        customizable[0].is_default = true;
        customizable[1].name = 'Everyday';
        customizable[1].is_default = false;
        const result = await readTaskPriorities(clientResponse(customizable).client, 'owner');
        expect(result.find((priority) => priority.is_default)?.name).toBe('Urgent');
    });
});

describe('task-priority settings queries', () => {
    it('loads catalog, automatic-assignment preference and revision from one owner snapshot', async () => {
        const rpc = vi.fn().mockResolvedValue({
            data: {
                user_id: 'owner',
                priorities: rows(),
                auto_assign_default_priority: false,
                revision: 9,
            },
            error: null,
        });
        const from = vi.fn();
        const snapshot = await readTaskPrioritySettings(
            { rpc, from } as unknown as SupabaseClient,
            'owner',
        );

        expect(rpc).toHaveBeenCalledExactlyOnceWith('read_task_priority_settings');
        expect(from).not.toHaveBeenCalled();
        expect(snapshot).toMatchObject({
            priorities: rows(),
            autoAssignDefaultPriority: false,
            revision: 9,
            customizationAvailable: true,
        });
    });

    it('accepts a well-formed low-contrast catalog in coherent reads and save receipts', async () => {
        const lowContrast = rows();
        lowContrast[0].text_color = '#777777';
        lowContrast[0].background_color = '#777777';
        const readRpc = vi.fn().mockResolvedValue({
            data: {
                user_id: 'owner',
                priorities: lowContrast,
                auto_assign_default_priority: true,
                revision: 4,
            },
            error: null,
        });
        const snapshot = await readTaskPrioritySettings(
            { rpc: readRpc } as unknown as SupabaseClient,
            'owner',
        );
        expect(snapshot.priorities[0]).toMatchObject({
            text_color: '#777777',
            background_color: '#777777',
        });

        const saveRpc = vi.fn().mockResolvedValue({
            data: {
                priorities: lowContrast,
                auto_assign_default_priority: true,
                revision: 5,
            },
            error: null,
        });
        const receipt = await saveTaskPrioritySettings(
            { rpc: saveRpc } as unknown as SupabaseClient,
            'owner',
            lowContrast as never,
            true,
            4,
        );
        expect(receipt.priorities[0]).toMatchObject({
            text_color: '#777777',
            background_color: '#777777',
        });
    });

    it('rejects an incomplete or foreign-owner coherent snapshot', async () => {
        const rpc = vi.fn().mockResolvedValue({
            data: {
                user_id: 'other',
                priorities: rows('other'),
                auto_assign_default_priority: true,
                revision: 2,
            },
            error: null,
        });
        await expect(
            readTaskPrioritySettings({ rpc } as unknown as SupabaseClient, 'owner'),
        ).rejects.toThrow('incomplete or foreign-owned');
    });

    it('uses the legacy default-on behavior only when the preference table is absent', async () => {
        const missing = clientResponse(null, { code: '42P01', message: 'missing relation' });
        const legacy = await readTaskPriorityPreference(missing.client, 'owner');
        expect(legacy).toEqual({
            autoAssignDefaultPriority: true,
            revision: null,
            customizationAvailable: false,
        });
    });

    it('rejects foreign preference rows and saves through the revision-checked RPC', async () => {
        const foreignClient = {
            from: () => ({
                select: () => ({
                    eq: () => ({ maybeSingle: async () => ({ data: {
                        user_id: 'other', auto_assign_default_priority: true, revision: 3,
                    }, error: null }) }),
                }),
            }),
        } as unknown as SupabaseClient;
        await expect(readTaskPriorityPreference(foreignClient, 'owner')).rejects.toThrow(
            'incomplete or foreign-owned',
        );

        const configured = rows();
        configured[0].name = 'Urgent';
        configured[0].is_default = true;
        configured[1].name = 'Everyday';
        configured[1].is_default = false;
        const expected = {
            priorities: configured,
            auto_assign_default_priority: false,
            revision: 4,
        };
        const rpc = vi.fn().mockResolvedValue({ data: expected, error: null });
        const client = { rpc } as unknown as SupabaseClient;
        const receipt = await saveTaskPrioritySettings(
            client,
            'owner',
            configured as never,
            false,
            3,
        );
        expect(rpc).toHaveBeenCalledExactlyOnceWith('save_task_priority_settings', {
            p_priorities: configured,
            p_auto_assign_default_priority: false,
            p_expected_revision: 3,
        });
        expect(receipt.priorities.find((priority) => priority.is_default)?.name).toBe('Urgent');
        expect(receipt.autoAssignDefaultPriority).toBe(false);
        expect(receipt.revision).toBe(4);
    });

    it('gives actionable reload feedback when the database rejects a stale revision', async () => {
        const rpc = vi.fn().mockResolvedValue({
            data: null,
            error: { code: 'PT409', message: 'revision changed' },
        });
        await expect(
            saveTaskPrioritySettings(
                { rpc } as unknown as SupabaseClient,
                'owner',
                rows() as never,
                true,
                3,
            ),
        ).rejects.toThrow('Reload the latest settings before saving again');
    });

    it('does not classify a genuine PostgreSQL serialization failure as a stale editor revision', async () => {
        const rpc = vi.fn().mockResolvedValue({
            data: null,
            error: { code: '40001', message: 'could not serialize access due to concurrent update' },
        });
        await expect(
            saveTaskPrioritySettings(
                { rpc } as unknown as SupabaseClient,
                'owner',
                rows() as never,
                true,
                3,
            ),
        ).rejects.toThrow('Unable to save task-priority settings: could not serialize access');
    });
});
