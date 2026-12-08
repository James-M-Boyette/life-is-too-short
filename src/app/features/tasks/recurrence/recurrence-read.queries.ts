import type { SupabaseClient } from '@supabase/supabase-js';
import type { Task } from '@/features/tasks/models/tasks.model';
import type {
    ArchivedHistoryPage,
    MaterializedOccurrenceSlot,
    RecurrenceAwareWorkingSet,
    RecurrenceOutcome,
    RecurrenceProjectionHorizon,
    RecurringRuleVersion,
    RecurringSeries,
    RecurringTask,
} from './recurrence-read.model';

const DEFAULT_PAGE_SIZE = 500;
const ID_BATCH_SIZE = 100;
const TASK_COLUMNS = '*';
const SLOT_COLUMNS =
    'id,user_id,recurring_series_id,recurrence_rule_id,recurrence_index,recurrence_outcome,recurrence_advanced_at,original_scheduled_date';
const RECURRENCE_TASK_FIELDS = [
    'recurring_series_id',
    'recurrence_rule_id',
    'recurrence_index',
    'original_scheduled_date',
    'original_available_at',
    'original_expires_on',
    'original_expires_at',
    'recurrence_policy',
    'keep_outstanding_override',
    'recurrence_outcome',
    'outcome_effective_at',
    'outcome_recorded_at',
    'recurrence_revision',
    'recurrence_advanced_at',
    'recurrence_calendar_anchor_date',
    'generated_from_task_id',
] as const;

interface Row extends Record<string, unknown> {
    readonly id?: unknown;
    readonly user_id?: unknown;
    readonly series_id?: unknown;
    readonly state?: unknown;
    readonly mode?: unknown;
    readonly current_rule_id?: unknown;
    readonly advancing_task_id?: unknown;
    readonly generation_revision?: unknown;
    readonly generation_from?: unknown;
    readonly generation_until?: unknown;
    readonly frequency?: unknown;
    readonly weekdays?: unknown;
    readonly interval?: unknown;
    readonly version_no?: unknown;
    readonly is_done?: unknown;
    readonly completed_at?: unknown;
    readonly status?: unknown;
    readonly original_available_at?: unknown;
    readonly original_expires_on?: unknown;
    readonly original_expires_at?: unknown;
    readonly recurrence_policy?: unknown;
    readonly keep_outstanding_override?: unknown;
    readonly recurrence_outcome?: unknown;
    readonly outcome_effective_at?: unknown;
    readonly outcome_recorded_at?: unknown;
    readonly recurrence_revision?: unknown;
    readonly recurrence_advanced_at?: unknown;
    readonly recurrence_calendar_anchor_date?: unknown;
    readonly generated_from_task_id?: unknown;
    readonly recurring_series_id?: unknown;
    readonly recurrence_rule_id?: unknown;
    readonly recurrence_index?: unknown;
    readonly original_scheduled_date?: unknown;
}

interface ReadOptions {
    readonly pageSize?: number;
    readonly projectionHorizon?: RecurrenceProjectionHorizon;
    readonly signal?: AbortSignal;
}

function validatePageSize(pageSize: number): void {
    if (!Number.isSafeInteger(pageSize) || pageSize < 1) {
        throw new Error('Page size must be a positive safe integer');
    }
}

function validDate(value: unknown): value is string {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const parsed = new Date(`${value}T00:00:00.000Z`);
    return Number.isFinite(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === value;
}

function validateHorizon(horizon: RecurrenceProjectionHorizon): void {
    if (
        !validDate(horizon.fromDate) ||
        !validDate(horizon.throughDate) ||
        horizon.fromDate > horizon.throughDate
    ) {
        throw new Error('Projection horizon must be an ordered inclusive date range');
    }
}

function generationEnvelope(horizon: RecurrenceProjectionHorizon): {
    from: string;
    through: string;
} {
    const from = new Date(`${horizon.fromDate}T00:00:00.000Z`);
    from.setUTCDate(from.getUTCDate() - 1);
    const through = new Date(`${horizon.throughDate}T00:00:00.000Z`);
    through.setUTCDate(through.getUTCDate() + 2);
    return { from: from.toISOString(), through: through.toISOString() };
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

function nullableString(row: Row, field: string): string | null {
    const value = row[field];
    if (value !== null && typeof value !== 'string') throw new Error(`Invalid ${field}`);
    return value as string | null;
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
    signal?: AbortSignal,
    configure?: (query: any) => any,
): Promise<Row[]> {
    let query: any = client.from(table).select(select).eq('user_id', ownerId);
    if (configure) query = configure(query);
    query = query.order('id', { ascending: true }).limit(pageSize);
    if (cursor !== null) query = query.gt('id', cursor);
    if (signal) query = query.abortSignal(signal);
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
    signal?: AbortSignal,
    configure?: (query: any) => any,
): Promise<Row[]> {
    const rows: Row[] = [];
    let cursor: string | null = null;
    while (true) {
        const page = await getPage(
            client,
            table,
            select,
            ownerId,
            cursor,
            pageSize,
            signal,
            configure,
        );
        if (page.length === 0) return rows;
        rows.push(...page);
        const next = requiredString(page[page.length - 1], 'id');
        if (next === cursor) throw new Error(`${table} pagination did not advance`);
        cursor = next;
    }
}

async function collectRowsByIds(
    client: SupabaseClient,
    table: string,
    ownerId: string,
    ids: readonly string[],
    pageSize: number,
    signal?: AbortSignal,
): Promise<Row[]> {
    const rows: Row[] = [];
    const uniqueIds = [...new Set(ids)];
    for (let index = 0; index < uniqueIds.length; index += ID_BATCH_SIZE) {
        const batch = uniqueIds.slice(index, index + ID_BATCH_SIZE);
        rows.push(
            ...(await collectPages(client, table, '*', ownerId, pageSize, signal, (query) =>
                query.in('id', batch),
            )),
        );
    }
    return rows;
}

function validateTask(row: Row): Task {
    for (const field of ['id', 'user_id', 'title', 'status', 'created_at', 'updated_at']) {
        requiredString(row, field);
    }
    if (typeof row.is_done !== 'boolean') throw new Error('Malformed task row: is_done');
    nullableString(row, 'completed_at');
    if (RECURRENCE_TASK_FIELDS.some((field) => !Object.hasOwn(row, field))) {
        throw new Error('Malformed task row: incomplete recurrence columns');
    }
    const recurrenceFields = [
        row.recurrence_rule_id,
        row.recurrence_index,
        row.original_scheduled_date,
        row.original_available_at,
        row.original_expires_on,
        row.original_expires_at,
        row.recurrence_policy,
        row.keep_outstanding_override,
        row.recurrence_outcome,
        row.outcome_effective_at,
        row.outcome_recorded_at,
        row.recurrence_revision,
        row.recurrence_advanced_at,
        row.recurrence_calendar_anchor_date,
        row.generated_from_task_id,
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
        requiredString(row, 'recurrence_calendar_anchor_date');
        safeInteger(row, 'recurrence_index');
        safeInteger(row, 'recurrence_revision', 1);
        const expiryDate = nullableString(row, 'original_expires_on');
        const expiryInstant = nullableString(row, 'original_expires_at');
        nullableString(row, 'outcome_effective_at');
        nullableString(row, 'outcome_recorded_at');
        nullableString(row, 'generated_from_task_id');
        nullableString(row, 'recurrence_advanced_at');
        if ((expiryDate === null) !== (expiryInstant === null)) {
            throw new Error('Malformed task row: partial recurrence expiry');
        }
        if (typeof row.keep_outstanding_override !== 'boolean') {
            throw new Error('Malformed task row: keep_outstanding_override');
        }
        if (
            row.recurrence_policy !== null &&
            row.recurrence_policy !== 'replace' &&
            row.recurrence_policy !== 'keep'
        ) {
            throw new Error('Malformed task row: recurrence_policy');
        }
        if (
            !['pending', 'completed', 'missed', 'skipped'].includes(String(row.recurrence_outcome))
        ) {
            throw new Error('Malformed task row: recurrence_outcome');
        }
        if (
            row.recurrence_outcome === 'pending' &&
            (row.outcome_effective_at !== null || row.outcome_recorded_at !== null)
        ) {
            throw new Error('Malformed pending task has outcome timestamps');
        }
        if (
            row.recurrence_outcome !== 'pending' &&
            (typeof row.outcome_effective_at !== 'string' ||
                typeof row.outcome_recorded_at !== 'string')
        ) {
            throw new Error('Malformed terminal recurrence outcome timestamps');
        }
        if (
            row.recurrence_outcome === 'completed' &&
            (!row.is_done || typeof row.completed_at !== 'string')
        ) {
            throw new Error('Malformed completed recurrence task state');
        }
        if (row.recurrence_outcome !== 'completed' && (row.is_done || row.completed_at !== null)) {
            throw new Error('Malformed incomplete recurrence task state');
        }
        if (
            (row.recurrence_outcome === 'missed' || row.recurrence_outcome === 'skipped') &&
            row.status !== 'cancelled'
        ) {
            throw new Error('Malformed archived recurrence task state');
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
    nullableString(row, 'advancing_task_id');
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
    if (
        row.weekdays !== null &&
        (!Array.isArray(row.weekdays) ||
            row.weekdays.some((day) => !Number.isInteger(day) || day < 1 || day > 7) ||
            new Set(row.weekdays).size !== row.weekdays.length)
    ) {
        throw new Error('Invalid rule weekdays');
    }
    const generationFrom = requiredString(row, 'generation_from');
    const generationUntil = nullableString(row, 'generation_until');
    if (
        !Number.isFinite(Date.parse(generationFrom)) ||
        (generationUntil &&
            (!Number.isFinite(Date.parse(generationUntil)) ||
                Date.parse(generationUntil) < Date.parse(generationFrom)))
    ) {
        throw new Error('Invalid rule generation window');
    }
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
    const recurrenceAdvancedAt = nullableString(row, 'recurrence_advanced_at');
    return {
        seriesId,
        ruleVersionId,
        slotIndex,
        slotKey: `${seriesId}:${ruleVersionId}:${slotIndex}`,
        taskId: requiredString(row, 'id'),
        outcome: outcome as RecurrenceOutcome,
        recurrenceAdvancedAt,
        originalScheduledDate: requiredString(row, 'original_scheduled_date'),
    };
}

function assertUniqueIds(rows: readonly { id: string }[], label: string): void {
    if (new Set(rows.map((row) => row.id)).size !== rows.length)
        throw new Error(`${label} contained duplicate identities`);
}

function slotFromTask(task: Task): MaterializedOccurrenceSlot | null {
    const recurring = task as Partial<RecurringTask>;
    if (
        !recurring.recurring_series_id ||
        !recurring.recurrence_rule_id ||
        recurring.recurrence_index === undefined
    ) {
        return null;
    }
    return {
        seriesId: recurring.recurring_series_id,
        ruleVersionId: recurring.recurrence_rule_id,
        slotIndex: recurring.recurrence_index,
        slotKey: `${recurring.recurring_series_id}:${recurring.recurrence_rule_id}:${recurring.recurrence_index}`,
        taskId: task.id,
        outcome: recurring.recurrence_outcome!,
        recurrenceAdvancedAt: recurring.recurrence_advanced_at ?? null,
        originalScheduledDate: recurring.original_scheduled_date!,
    };
}

/**
 * Read primitives only. Callers should pass their refresh AbortSignal and apply the existing
 * 30-second snapshot deadline around the complete operation; this function adds no new timer.
 */
export async function readRecurrenceAwareWorkingSet(
    client: SupabaseClient,
    ownerId: string,
    options: ReadOptions = {},
): Promise<RecurrenceAwareWorkingSet> {
    if (!ownerId) throw new Error('An authenticated owner ID is required');
    const pageSize = options.pageSize ?? DEFAULT_PAGE_SIZE;
    validatePageSize(pageSize);
    const horizon = options.projectionHorizon ?? null;
    if (horizon) validateHorizon(horizon);
    const signal = options.signal;

    const taskRows = await collectPages(
        client,
        'tasks',
        TASK_COLUMNS,
        ownerId,
        pageSize,
        signal,
        (query) =>
            query.or('recurrence_outcome.is.null,recurrence_outcome.not.in.(missed,skipped)'),
    );
    const tasks = taskRows.map(validateTask);
    const archivedSlotRows = horizon
        ? await collectPages(client, 'tasks', SLOT_COLUMNS, ownerId, pageSize, signal, (query) =>
              query
                  .in('recurrence_outcome', ['missed', 'skipped'])
                  .gte('original_scheduled_date', horizon.fromDate)
                  .lte('original_scheduled_date', horizon.throughDate),
          )
        : [];

    const activeFixedSeriesRows = horizon
        ? await collectPages(client, 'recurring_series', '*', ownerId, pageSize, signal, (query) =>
              query.eq('state', 'active').eq('mode', 'fixed'),
          )
        : [];
    const activeFixedSeries = activeFixedSeriesRows.map(validateSeries);
    const linkedSeriesIds = tasks
        .map((task) => (task as Partial<RecurringTask>).recurring_series_id)
        .filter((id): id is string => typeof id === 'string');
    const archivedSeriesIds = archivedSlotRows.map((row) =>
        requiredString(row, 'recurring_series_id'),
    );
    const seriesRows = await collectRowsByIds(
        client,
        'recurring_series',
        ownerId,
        [...linkedSeriesIds, ...archivedSeriesIds, ...activeFixedSeries.map(({ id }) => id)],
        pageSize,
        signal,
    );
    const seriesById = new Map<string, RecurringSeries>();
    for (const row of seriesRows) {
        const item = validateSeries(row);
        seriesById.set(item.id, item);
    }
    for (const item of activeFixedSeries) seriesById.set(item.id, item);

    const linkedRuleIds = tasks
        .map((task) => (task as Partial<RecurringTask>).recurrence_rule_id)
        .filter((id): id is string => typeof id === 'string');
    const archivedRuleIds = archivedSlotRows.map((row) =>
        requiredString(row, 'recurrence_rule_id'),
    );
    const currentRuleIds = [...seriesById.values()].map(({ current_rule_id }) => current_rule_id);
    const rulesById = new Map<string, RecurringRuleVersion>();
    const exactRuleRows = await collectRowsByIds(
        client,
        'recurring_rule_versions',
        ownerId,
        [...linkedRuleIds, ...archivedRuleIds, ...currentRuleIds],
        pageSize,
        signal,
    );
    for (const row of exactRuleRows) {
        const rule = validateRule(row);
        rulesById.set(rule.id, rule);
    }
    const projectionRules = new Map<string, RecurringRuleVersion>();
    if (horizon && activeFixedSeries.length > 0) {
        const envelope = generationEnvelope(horizon);
        const candidateSeriesIds = activeFixedSeries.map(({ id }) => id);
        for (let index = 0; index < candidateSeriesIds.length; index += ID_BATCH_SIZE) {
            const batch = candidateSeriesIds.slice(index, index + ID_BATCH_SIZE);
            const windowRuleRows = await collectPages(
                client,
                'recurring_rule_versions',
                '*',
                ownerId,
                pageSize,
                signal,
                (query) =>
                    query
                        .in('series_id', batch)
                        .lte('generation_from', envelope.through)
                        .or(`generation_until.is.null,generation_until.gte.${envelope.from}`),
            );
            for (const row of windowRuleRows) {
                const rule = validateRule(row);
                if (
                    rule.mode === 'fixed' &&
                    (rule.end_date === null || rule.end_date >= horizon.fromDate) &&
                    rule.anchor_date <= horizon.throughDate
                ) {
                    projectionRules.set(rule.id, rule);
                    rulesById.set(rule.id, rule);
                }
            }
        }
    }

    const baseSeriesIds = new Set([...linkedSeriesIds, ...archivedSeriesIds]);
    const projectionSeriesIds = new Set(
        [...projectionRules.values()].map(({ series_id }) => series_id),
    );
    const relevantSeriesIds = new Set([...baseSeriesIds, ...projectionSeriesIds]);
    const series = [...seriesById.values()].filter(({ id }) => relevantSeriesIds.has(id));
    const referencedRuleIds = new Set([
        ...linkedRuleIds,
        ...archivedRuleIds,
        ...series.map(({ current_rule_id }) => current_rule_id),
        ...projectionRules.keys(),
    ]);
    const rules = [...rulesById.values()].filter(({ id }) => referencedRuleIds.has(id));

    assertUniqueIds(series, 'Series');
    assertUniqueIds(rules, 'Rules');
    const ruleById = new Map(rules.map((rule) => [rule.id, rule]));
    const reasons: string[] = [];
    for (const task of tasks) {
        const recurring = task as Partial<RecurringTask>;
        if (!recurring.recurring_series_id) continue;
        const item = series.find(({ id }) => id === recurring.recurring_series_id);
        const rule = recurring.recurrence_rule_id
            ? ruleById.get(recurring.recurrence_rule_id)
            : undefined;
        if (!item) reasons.push(`Task ${task.id} references a missing series`);
        if (!rule) reasons.push(`Task ${task.id} references a missing rule`);
        if (item && rule && (rule.series_id !== item.id || rule.mode !== item.mode)) {
            reasons.push(`Task ${task.id} has mismatched series/rule metadata`);
        }
        if (item?.mode === 'fixed' && recurring.recurrence_advanced_at !== null) {
            reasons.push(`Fixed occurrence ${task.id} has completion advancement metadata`);
        }
    }
    for (const item of series) {
        const currentRule = ruleById.get(item.current_rule_id);
        if (!currentRule) reasons.push(`Series ${item.id} current rule is missing`);
        else if (currentRule.series_id !== item.id || currentRule.mode !== item.mode) {
            reasons.push(`Series ${item.id} current rule does not match`);
        }
        if (item.advancing_task_id) {
            if (item.mode !== 'after_completion') {
                reasons.push(`Fixed series ${item.id} has an advancing task`);
            }
            const head = tasks.find(({ id }) => id === item.advancing_task_id) as
                | Partial<RecurringTask>
                | undefined;
            if (
                !head ||
                head.recurring_series_id !== item.id ||
                head.recurrence_outcome !== 'pending'
            ) {
                reasons.push(`Series ${item.id} advancing task is missing or inconsistent`);
            }
        }
    }

    const materializedSlots = [
        ...tasks
            .map(slotFromTask)
            .filter((slot): slot is MaterializedOccurrenceSlot => slot !== null),
        ...archivedSlotRows.map((row) => validateSlot(row, ownerId)),
    ];
    if (
        new Set(materializedSlots.map(({ slotKey }) => slotKey)).size !== materializedSlots.length
    ) {
        reasons.push('Duplicate materialized slot key');
    }
    if (
        materializedSlots.some((slot) => {
            const series = seriesById.get(slot.seriesId);
            const rule = ruleById.get(slot.ruleVersionId);
            return (
                !series ||
                !rule ||
                rule.series_id !== series.id ||
                rule.mode !== series.mode ||
                (series.mode === 'fixed' && slot.recurrenceAdvancedAt !== null)
            );
        })
    ) {
        reasons.push('Materialized slot references missing or mismatched recurrence metadata');
    }
    if (
        tasks.some((task) => {
            const outcome = (task as Partial<RecurringTask>).recurrence_outcome;
            return outcome === 'missed' || outcome === 'skipped';
        })
    ) {
        throw new Error('Ordinary task query included an archived outcome');
    }

    return {
        ownerId,
        tasks,
        series,
        rules,
        materializedSlots,
        projectionHorizon: horizon,
        consistency: {
            status: reasons.length ? 'inconsistent' : 'unverified',
            reasons: [
                ...reasons,
                'REST page reads do not share a database snapshot; generation revisions do not version all task materialization changes',
            ],
        },
    };
}

/** A short nonempty response means more history may exist; continue until an empty page. */
export async function readArchivedRecurrenceHistoryPage(
    client: SupabaseClient,
    ownerId: string,
    cursor: string | null,
    pageSize = 100,
    signal?: AbortSignal,
): Promise<ArchivedHistoryPage> {
    if (!ownerId) throw new Error('An authenticated owner ID is required');
    validatePageSize(pageSize);
    const rows = await getPage(
        client,
        'tasks',
        TASK_COLUMNS,
        ownerId,
        cursor,
        pageSize,
        signal,
        (query) => query.in('recurrence_outcome', ['missed', 'skipped']),
    );
    const tasks = rows.map((row) => validateTask(row) as RecurringTask);
    for (const task of tasks) {
        const outcome = (task as Partial<RecurringTask>).recurrence_outcome;
        if (outcome !== 'missed' && outcome !== 'skipped')
            throw new Error('Archive query returned an ineligible outcome');
    }
    const nextCursor = rows.length ? requiredString(rows[rows.length - 1], 'id') : null;
    return { tasks, nextCursor, hasMore: rows.length > 0 };
}
