import type { SupabaseClient } from '@supabase/supabase-js';
import type { Task } from '@/features/tasks/models/tasks.model';
import type {
    ArchivedHistoryPage,
    MaterializedOccurrenceSlot,
    RecurrenceAwareWorkingSet,
    RecurrenceOutcome,
    RecurringRuleVersion,
    RecurringSeries,
    RecurringTask,
} from './recurrence-read.model';

const DEFAULT_PAGE_SIZE = 500;
const MAX_PAGE_SIZE = 1000;
const TASK_COLUMNS = '*';
const SLOT_COLUMNS =
    'id,user_id,recurring_series_id,recurrence_rule_id,recurrence_index,recurrence_outcome,original_scheduled_date';

interface Row extends Record<string, unknown> {
    readonly id?: unknown;
    readonly user_id?: unknown;
    readonly series_id?: unknown;
    readonly state?: unknown;
    readonly mode?: unknown;
    readonly frequency?: unknown;
    readonly is_done?: unknown;
    readonly original_available_at?: unknown;
    readonly recurrence_outcome?: unknown;
    readonly recurrence_revision?: unknown;
    readonly recurring_series_id?: unknown;
    readonly recurrence_rule_id?: unknown;
    readonly recurrence_index?: unknown;
    readonly original_scheduled_date?: unknown;
}

function validatePageSize(pageSize: number): void {
    if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > MAX_PAGE_SIZE) {
        throw new Error(`Page size must be between 1 and ${MAX_PAGE_SIZE}`);
    }
}

function asRows(data: unknown, label: string): Row[] {
    if (
        !Array.isArray(data) ||
        data.some((row) => row === null || typeof row !== 'object' || Array.isArray(row))
    ) {
        throw new Error(`${label} returned a malformed page`);
    }
    return data as Row[];
}

function requiredString(row: Row, field: string): string {
    const value = row[field];
    if (typeof value !== 'string' || value.length === 0) throw new Error(`Invalid ${field}`);
    return value;
}

function safeInteger(row: Row, field: string, minimum = 0): number {
    const value = row[field];
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum) {
        throw new Error(`Invalid ${field}`);
    }
    return value;
}

function checkedRows(
    data: unknown,
    label: string,
    ownerId: string,
    pageSize: number,
    cursor: string | null,
): Row[] {
    const rows = asRows(data, label);
    if (rows.length > pageSize) throw new Error(`${label} exceeded its requested page size`);
    let previous = cursor;
    for (const row of rows) {
        const id = requiredString(row, 'id');
        if (row.user_id !== ownerId)
            throw new Error(`${label} returned a row outside the requested owner`);
        if (previous !== null && id <= previous)
            throw new Error(`${label} page was not strictly keyset ordered`);
        previous = id;
    }
    return rows;
}

async function getPage(
    client: SupabaseClient,
    table: string,
    select: string,
    ownerId: string,
    cursor: string | null,
    pageSize: number,
    configure?: (query: any) => any,
): Promise<Row[]> {
    let query: any = client.from(table).select(select).eq('user_id', ownerId);
    if (configure) query = configure(query);
    query = query.order('id', { ascending: true }).limit(pageSize);
    if (cursor !== null) query = query.gt('id', cursor);
    const { data, error } = await query;
    if (error) throw new Error(`Unable to read ${table}: ${error.message}`);
    return checkedRows(data, table, ownerId, pageSize, cursor);
}

async function collectPages(
    client: SupabaseClient,
    table: string,
    select: string,
    ownerId: string,
    pageSize: number,
    configure?: (query: any) => any,
): Promise<Row[]> {
    const rows: Row[] = [];
    let cursor: string | null = null;
    while (true) {
        const page = await getPage(client, table, select, ownerId, cursor, pageSize, configure);
        rows.push(...page);
        if (page.length < pageSize) return rows;
        const next = requiredString(page[page.length - 1], 'id');
        if (next === cursor) throw new Error(`${table} pagination did not advance`);
        cursor = next;
    }
}

function validateTask(row: Row): Task {
    for (const field of ['id', 'user_id', 'title', 'status', 'created_at', 'updated_at'])
        requiredString(row, field);
    if (typeof row.is_done !== 'boolean') throw new Error('Malformed task row: is_done');
    const recurrenceFields = [
        row.recurrence_rule_id,
        row.recurrence_index,
        row.original_scheduled_date,
        row.original_available_at,
        row.recurrence_outcome,
        row.recurrence_revision,
    ];
    if (
        row.recurring_series_id === null &&
        recurrenceFields.some((value) => value !== null && value !== undefined)
    ) {
        throw new Error('Malformed task row: partial recurrence metadata');
    }
    if (typeof row.recurring_series_id === 'string') {
        requiredString(row, 'recurrence_rule_id');
        requiredString(row, 'original_scheduled_date');
        requiredString(row, 'original_available_at');
        safeInteger(row, 'recurrence_index');
        safeInteger(row, 'recurrence_revision', 1);
        if (
            !['pending', 'completed', 'missed', 'skipped'].includes(String(row.recurrence_outcome))
        ) {
            throw new Error('Malformed task row: recurrence_outcome');
        }
    }
    return row as unknown as Task;
}

function validateSeries(row: Row): RecurringSeries {
    requiredString(row, 'id');
    requiredString(row, 'user_id');
    if (!['active', 'paused', 'ended'].includes(String(row.state)))
        throw new Error('Invalid series state');
    if (!['fixed', 'after_completion'].includes(String(row.mode)))
        throw new Error('Invalid series mode');
    safeInteger(row, 'generation_revision');
    requiredString(row, 'current_rule_id');
    return row as unknown as RecurringSeries;
}

function validateRule(row: Row): RecurringRuleVersion {
    requiredString(row, 'id');
    requiredString(row, 'user_id');
    requiredString(row, 'series_id');
    if (!['fixed', 'after_completion'].includes(String(row.mode)))
        throw new Error('Invalid rule mode');
    if (!['day', 'week', 'month', 'year'].includes(String(row.frequency)))
        throw new Error('Invalid rule frequency');
    safeInteger(row, 'version_no', 1);
    safeInteger(row, 'interval', 1);
    requiredString(row, 'anchor_date');
    requiredString(row, 'timezone');
    return row as unknown as RecurringRuleVersion;
}

function validateSlot(row: Row, ownerId: string): MaterializedOccurrenceSlot {
    if (row.user_id !== ownerId)
        throw new Error('Slot query returned a row outside the requested owner');
    const seriesId = requiredString(row, 'recurring_series_id');
    const ruleVersionId = requiredString(row, 'recurrence_rule_id');
    const slotIndex = safeInteger(row, 'recurrence_index');
    const outcome = row.recurrence_outcome;
    if (!['pending', 'completed', 'missed', 'skipped'].includes(String(outcome)))
        throw new Error('Invalid slot outcome');
    return {
        seriesId,
        ruleVersionId,
        slotIndex,
        slotKey: `${seriesId}:${ruleVersionId}:${slotIndex}`,
        taskId: requiredString(row, 'id'),
        outcome: outcome as RecurrenceOutcome,
        originalScheduledDate: requiredString(row, 'original_scheduled_date'),
    };
}

function assertUniqueIds(rows: readonly { id: string }[], label: string): void {
    if (new Set(rows.map((row) => row.id)).size !== rows.length)
        throw new Error(`${label} contained duplicate identities`);
}

/** Reads a complete owner working set. Multiple REST requests are not a database snapshot. */
export async function readRecurrenceAwareWorkingSet(
    client: SupabaseClient,
    ownerId: string,
    pageSize = DEFAULT_PAGE_SIZE,
): Promise<RecurrenceAwareWorkingSet> {
    if (!ownerId) throw new Error('An authenticated owner ID is required');
    validatePageSize(pageSize);

    const taskRows = await collectPages(client, 'tasks', TASK_COLUMNS, ownerId, pageSize, (query) =>
        query.or('recurrence_outcome.is.null,recurrence_outcome.not.in.(missed,skipped)'),
    );
    const seriesRows = await collectPages(client, 'recurring_series', '*', ownerId, pageSize);
    const series = seriesRows.map(validateSeries);
    const allOwnerRuleRows = await collectPages(
        client,
        'recurring_rule_versions',
        '*',
        ownerId,
        pageSize,
    );
    const seriesIdsForRead = new Set(series.map(({ id }) => id));
    const ruleRows = allOwnerRuleRows.filter((row) => seriesIdsForRead.has(String(row.series_id)));
    const rules = ruleRows.map((row) => {
        if (row.user_id !== ownerId)
            throw new Error('Rule query returned a row outside the requested owner');
        return validateRule(row);
    });
    const slotsRows =
        series.length === 0
            ? []
            : await collectPages(client, 'tasks', SLOT_COLUMNS, ownerId, pageSize, (query) =>
                  query.not('recurring_series_id', 'is', null).in(
                      'recurring_series_id',
                      series.map(({ id }) => id),
                  ),
              );

    assertUniqueIds(series, 'Series');
    assertUniqueIds(rules, 'Rules');
    const seriesIds = new Set(series.map(({ id }) => id));
    const ruleIds = new Set(rules.map(({ id }) => id));
    const reasons: string[] = [];
    if (rules.some((rule) => !seriesIds.has(rule.series_id)))
        reasons.push('Rule references a missing or foreign series');
    if (series.some((item) => !ruleIds.has(item.current_rule_id)))
        reasons.push('Series current rule is missing');
    if (
        rules.some(
            (rule) => !series.some((item) => item.id === rule.series_id && item.mode === rule.mode),
        )
    ) {
        reasons.push('Rule mode does not match its series');
    }
    const materializedSlots = slotsRows.map((row) => validateSlot(row, ownerId));
    if (
        new Set(materializedSlots.map(({ slotKey }) => slotKey)).size !== materializedSlots.length
    ) {
        reasons.push('Duplicate materialized slot key');
    }
    if (
        materializedSlots.some(
            (slot) => !seriesIds.has(slot.seriesId) || !ruleIds.has(slot.ruleVersionId),
        )
    ) {
        reasons.push('Materialized slot references missing recurrence metadata');
    }
    const tasks = taskRows.map(validateTask);
    if (tasks.some((task) => task.user_id !== ownerId))
        throw new Error('Task query returned a row outside the requested owner');
    if (
        tasks.some(
            (task) =>
                (task as Partial<RecurringTask>).recurrence_outcome === 'missed' ||
                (task as Partial<RecurringTask>).recurrence_outcome === 'skipped',
        )
    ) {
        throw new Error('Ordinary task query included an archived outcome');
    }

    return {
        ownerId,
        tasks,
        series,
        rules,
        materializedSlots,
        consistency: {
            status: reasons.length ? 'inconsistent' : 'unverified',
            reasons: [
                ...reasons,
                'REST page reads do not share a database snapshot; generation revisions do not version all task materialization changes',
            ],
        },
    };
}

/** Deliberate bounded archive read. `hasMore` makes the limit visible to callers. */
export async function readArchivedRecurrenceHistoryPage(
    client: SupabaseClient,
    ownerId: string,
    cursor: string | null,
    pageSize = 100,
): Promise<ArchivedHistoryPage> {
    if (!ownerId) throw new Error('An authenticated owner ID is required');
    validatePageSize(pageSize);
    const rows = await getPage(client, 'tasks', TASK_COLUMNS, ownerId, cursor, pageSize, (query) =>
        query.in('recurrence_outcome', ['missed', 'skipped']),
    );
    const tasks = rows.map((row) => validateTask(row) as RecurringTask);
    for (const task of tasks) {
        const outcome = (task as Partial<RecurringTask>).recurrence_outcome;
        if (outcome !== 'missed' && outcome !== 'skipped')
            throw new Error('Archive query returned an ineligible outcome');
    }
    return {
        tasks,
        nextCursor: rows.length === pageSize ? requiredString(rows[rows.length - 1], 'id') : null,
        hasMore: rows.length === pageSize,
    };
}
