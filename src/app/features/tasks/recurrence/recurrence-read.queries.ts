import type { SupabaseClient } from '@supabase/supabase-js';
import type { Task } from '@/features/tasks/models/tasks.model';
import { getRecurrenceSlotKey } from './recurrence-date.util';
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

const TASK_COLUMNS = '*';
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

function validInstant(value: unknown): value is string {
    return typeof value === 'string' && Number.isFinite(Date.parse(value));
}

function validateHorizon(horizon: RecurrenceProjectionHorizon): void {
    if (
        !validDate(horizon.fromDate) ||
        !validDate(horizon.throughDate) ||
        horizon.fromDate > horizon.throughDate
    ) {
        throw new Error('Projection horizon must be an ordered inclusive date range');
    }
    const days =
        (Date.parse(`${horizon.throughDate}T00:00:00.000Z`) -
            Date.parse(`${horizon.fromDate}T00:00:00.000Z`)) /
            86_400_000 +
        1;
    if (days > 90) throw new Error('Projection horizon cannot exceed 90 days');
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
        const originalScheduledDate = requiredString(row, 'original_scheduled_date');
        const originalAvailableAt = requiredString(row, 'original_available_at');
        const recurrenceAnchorDate = requiredString(row, 'recurrence_calendar_anchor_date');
        if (
            !validDate(originalScheduledDate) ||
            !validInstant(originalAvailableAt) ||
            !validDate(recurrenceAnchorDate)
        ) {
            throw new Error('Malformed task row: invalid original recurrence date or instant');
        }
        safeInteger(row, 'recurrence_index');
        safeInteger(row, 'recurrence_revision', 1);
        const expiryDate = nullableString(row, 'original_expires_on');
        const expiryInstant = nullableString(row, 'original_expires_at');
        if (
            (expiryDate !== null && !validDate(expiryDate)) ||
            (expiryInstant !== null && !validInstant(expiryInstant))
        ) {
            throw new Error('Malformed task row: invalid recurrence expiry date or instant');
        }
        nullableString(row, 'outcome_effective_at');
        nullableString(row, 'outcome_recorded_at');
        nullableString(row, 'generated_from_task_id');
        const recurrenceAdvancedAt = nullableString(row, 'recurrence_advanced_at');
        if (recurrenceAdvancedAt !== null && !validInstant(recurrenceAdvancedAt)) {
            throw new Error('Malformed task row: invalid recurrence advancement instant');
        }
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
                typeof row.outcome_recorded_at !== 'string' ||
                !validInstant(row.outcome_effective_at) ||
                !validInstant(row.outcome_recorded_at))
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
    requiredString(row, 'template_title');
    nullableString(row, 'template_description');
    nullableString(row, 'template_project_id');
    if ('template_priority_id' in row) nullableString(row, 'template_priority_id');
    if (!['active', 'paused', 'ended'].includes(String(row.state)))
        throw new Error('Invalid series state');
    if (!['fixed', 'after_completion'].includes(String(row.mode)))
        throw new Error('Invalid series mode');
    safeInteger(row, 'generation_revision');
    requiredString(row, 'current_rule_id');
    nullableString(row, 'last_generated_rule_id');
    if (row['last_generated_index'] !== null) safeInteger(row, 'last_generated_index');
    if ((row['last_generated_rule_id'] === null) !== (row['last_generated_index'] === null)) {
        throw new Error('Malformed recurring series cursor');
    }
    nullableString(row, 'reconciled_through');
    nullableString(row, 'advancing_task_id');
    nullableString(row, 'next_work_at');
    requiredString(row, 'created_at');
    requiredString(row, 'updated_at');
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
    safeInteger(row, 'definition_version', 1);
    safeInteger(row, 'interval', 1);
    const anchorDate = requiredString(row, 'anchor_date');
    if (!validDate(anchorDate)) throw new Error('Invalid rule anchor date');
    const endDate = nullableString(row, 'end_date');
    if (endDate !== null && (!validDate(endDate) || endDate < anchorDate)) {
        throw new Error('Invalid rule end date');
    }
    if (!['planned_date', 'due_date'].includes(String(row['date_field']))) {
        throw new Error('Invalid rule date field');
    }
    requiredString(row, 'timezone');
    const policy = nullableString(row, 'unfinished_policy');
    if (
        (row.mode === 'fixed' && policy !== 'replace' && policy !== 'keep') ||
        (row.mode === 'after_completion' && policy !== null)
    ) {
        throw new Error('Invalid rule unfinished policy');
    }
    if (row['calendar_policy'] !== 'clamp') throw new Error('Invalid rule calendar policy');
    if (
        row.weekdays !== null &&
        (!Array.isArray(row.weekdays) ||
            row.weekdays.some((day) => !Number.isInteger(day) || day < 1 || day > 7) ||
            new Set(row.weekdays).size !== row.weekdays.length)
    ) {
        throw new Error('Invalid rule weekdays');
    }
    if (row.weekdays !== null && (row.frequency !== 'week' || row.mode !== 'fixed')) {
        throw new Error('Rule weekdays do not match the rule mode');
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

export interface RecurrenceSnapshotReadOptions {
    readonly projectionHorizon: RecurrenceProjectionHorizon;
    readonly managementPageSize?: number;
    readonly managementAfter?: string | null;
    readonly signal?: AbortSignal;
}

interface RpcWorkingSetResponse extends Row {
    readonly contract_version?: unknown;
    readonly owner_id?: unknown;
    readonly complete?: unknown;
    readonly tasks?: unknown;
    readonly task_count?: unknown;
    readonly series?: unknown;
    readonly series_count?: unknown;
    readonly rule_versions?: unknown;
    readonly rule_version_count?: unknown;
    readonly materialized_slots?: unknown;
    readonly materialized_slot_count?: unknown;
    readonly projection_horizon?: unknown;
    readonly management_page?: unknown;
    readonly resource_limits?: unknown;
}

function requiredArray(value: unknown, label: string): Row[] {
    return asRows(value, label);
}

function requiredObject(value: unknown, label: string): Row {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
        throw new Error(`Malformed recurrence snapshot: ${label}`);
    }
    return value as Row;
}

function validateCount(response: Row, field: string, actual: number): void {
    if (safeInteger(response, field) !== actual) {
        throw new Error(`Incomplete recurrence snapshot: ${field} does not match its array`);
    }
}

function validateUniqueIds(rows: readonly { id: string }[], label: string): void {
    if (new Set(rows.map(({ id }) => id)).size !== rows.length) {
        throw new Error(`Malformed recurrence snapshot: duplicate ${label} ID`);
    }
}

function mapRpcSlot(row: Row): MaterializedOccurrenceSlot {
    const outcome = row['outcome'];
    if (!['pending', 'completed', 'missed', 'skipped'].includes(String(outcome))) {
        throw new Error('Malformed recurrence snapshot: invalid materialized slot outcome');
    }
    const seriesId = requiredString(row, 'series_id');
    const ruleVersionId = requiredString(row, 'rule_id');
    const slotIndex = safeInteger(row, 'recurrence_index');
    const originalScheduledDate = requiredString(row, 'original_scheduled_date');
    if (!validDate(originalScheduledDate)) {
        throw new Error('Malformed recurrence snapshot: invalid materialized slot date');
    }
    return {
        seriesId,
        ruleVersionId,
        slotIndex,
        slotKey: getRecurrenceSlotKey(seriesId, ruleVersionId, slotIndex),
        taskId: requiredString(row, 'task_id'),
        outcome: outcome as RecurrenceOutcome,
        recurrenceAdvancedAt: nullableString(row, 'recurrence_advanced_at'),
        originalScheduledDate,
    };
}

function validateWorkingSetResponse(
    value: unknown,
    ownerId: string,
    options: Required<
        Pick<
            RecurrenceSnapshotReadOptions,
            'projectionHorizon' | 'managementPageSize' | 'managementAfter'
        >
    >,
): RecurrenceAwareWorkingSet {
    const response = requiredObject(value, 'root') as RpcWorkingSetResponse;
    if (response.contract_version !== 1) {
        throw new Error('Unsupported recurrence working-set contract version');
    }
    if (response.owner_id !== ownerId) {
        throw new Error('Recurrence working-set owner did not match the authenticated session');
    }
    if (response.complete !== true) {
        throw new Error('Incomplete recurrence working-set response');
    }

    const taskRows = requiredArray(response.tasks, 'tasks');
    const tasks = taskRows.map(validateTask);
    for (const task of tasks) {
        if (task.user_id !== ownerId) throw new Error('Recurrence task belongs to another owner');
        if (task.id.length === 0) throw new Error('Recurrence task is missing its ID');
        const outcome = (task as Partial<RecurringTask>).recurrence_outcome;
        if (outcome === 'missed' || outcome === 'skipped') {
            throw new Error('Archived recurrence task body was included in the working set');
        }
    }
    validateUniqueIds(tasks, 'task');
    validateCount(response, 'task_count', tasks.length);

    const seriesRows = requiredArray(response.series, 'series');
    const series = seriesRows.map(validateSeries);
    if (series.some((item) => item.user_id !== ownerId)) {
        throw new Error('Recurrence series belongs to another owner');
    }
    validateUniqueIds(series, 'series');
    validateCount(response, 'series_count', series.length);

    const ruleRows = requiredArray(response.rule_versions, 'rule_versions');
    const rules = ruleRows.map(validateRule);
    if (rules.some((item) => item.user_id !== ownerId)) {
        throw new Error('Recurrence rule belongs to another owner');
    }
    validateUniqueIds(rules, 'rule');
    validateCount(response, 'rule_version_count', rules.length);

    const seriesById = new Map(series.map((item) => [item.id, item]));
    const rulesById = new Map(rules.map((item) => [item.id, item]));
    const tasksById = new Map(tasks.map((item) => [item.id, item]));
    for (const item of series) {
        const currentRule = rulesById.get(item.current_rule_id);
        if (!currentRule || currentRule.series_id !== item.id || currentRule.mode !== item.mode) {
            throw new Error(`Inconsistent recurrence snapshot: series ${item.id} current rule`);
        }
        if (item.advancing_task_id) {
            const head = tasksById.get(item.advancing_task_id) as
                | Partial<RecurringTask>
                | undefined;
            if (
                item.mode !== 'after_completion' ||
                !head ||
                head.recurring_series_id !== item.id ||
                head.recurrence_outcome !== 'pending'
            ) {
                throw new Error(
                    `Inconsistent recurrence snapshot: series ${item.id} advancing task`,
                );
            }
        }
    }
    for (const task of tasks) {
        const recurring = task as Partial<RecurringTask>;
        if (!recurring.recurring_series_id) continue;
        const item = seriesById.get(recurring.recurring_series_id);
        const rule = recurring.recurrence_rule_id
            ? rulesById.get(recurring.recurrence_rule_id)
            : undefined;
        if (!item || !rule || rule.series_id !== item.id || rule.mode !== item.mode) {
            throw new Error(
                `Inconsistent recurrence snapshot: task ${task.id} series/rule relationship`,
            );
        }
        if (item.mode === 'fixed' && recurring.recurrence_advanced_at !== null) {
            throw new Error(
                `Inconsistent recurrence snapshot: fixed task ${task.id} has advancement metadata`,
            );
        }
    }

    const slotRows = requiredArray(response.materialized_slots, 'materialized_slots');
    const materializedSlots = slotRows.map(mapRpcSlot);
    validateCount(response, 'materialized_slot_count', materializedSlots.length);
    if (
        new Set(materializedSlots.map(({ slotKey }) => slotKey)).size !== materializedSlots.length
    ) {
        throw new Error('Inconsistent recurrence snapshot: duplicate materialized slot identity');
    }
    if (new Set(materializedSlots.map(({ taskId }) => taskId)).size !== materializedSlots.length) {
        throw new Error('Inconsistent recurrence snapshot: duplicate materialized task identity');
    }
    const slotsByTaskId = new Map(materializedSlots.map((slot) => [slot.taskId, slot]));
    for (const slot of materializedSlots) {
        const item = seriesById.get(slot.seriesId);
        const rule = rulesById.get(slot.ruleVersionId);
        if (!item || !rule || rule.series_id !== item.id || rule.mode !== item.mode) {
            throw new Error(
                'Inconsistent recurrence snapshot: materialized slot series/rule relationship',
            );
        }
        const task = tasksById.get(slot.taskId) as Partial<RecurringTask> | undefined;
        if (task) {
            if (
                task.recurring_series_id !== slot.seriesId ||
                task.recurrence_rule_id !== slot.ruleVersionId ||
                task.recurrence_index !== slot.slotIndex ||
                task.recurrence_outcome !== slot.outcome ||
                task.original_scheduled_date !== slot.originalScheduledDate ||
                task.recurrence_advanced_at !== slot.recurrenceAdvancedAt
            ) {
                throw new Error(
                    `Inconsistent recurrence snapshot: slot ${slot.slotKey} differs from its task`,
                );
            }
        } else if (
            (slot.outcome !== 'missed' && slot.outcome !== 'skipped') ||
            !options.projectionHorizon.fromDate ||
            slot.originalScheduledDate < options.projectionHorizon.fromDate ||
            slot.originalScheduledDate > options.projectionHorizon.throughDate
        ) {
            throw new Error(
                `Inconsistent recurrence snapshot: slot ${slot.slotKey} has no eligible task`,
            );
        }
    }
    for (const task of tasks) {
        const recurring = task as Partial<RecurringTask>;
        if (recurring.recurring_series_id && !slotsByTaskId.has(task.id)) {
            throw new Error(
                `Incomplete recurrence snapshot: task ${task.id} has no materialized slot`,
            );
        }
    }

    const horizon = requiredObject(response.projection_horizon, 'projection_horizon');
    if (
        horizon['from_date'] !== options.projectionHorizon.fromDate ||
        horizon['through_date'] !== options.projectionHorizon.throughDate ||
        horizon['inclusive'] !== true
    ) {
        throw new Error('Recurrence working-set projection horizon did not match the request');
    }

    const management = requiredObject(response.management_page, 'management_page');
    const managementSeries = requiredArray(management['series'], 'management_page.series').map(
        validateSeries,
    );
    const managementRules = requiredArray(
        management['current_rule_versions'],
        'management_page.current_rule_versions',
    ).map(validateRule);
    if (
        managementSeries.some((item) => item.user_id !== ownerId) ||
        managementRules.some((item) => item.user_id !== ownerId)
    ) {
        throw new Error('Recurrence management page belongs to another owner');
    }
    validateUniqueIds(managementSeries, 'management series');
    validateUniqueIds(managementRules, 'management rule');
    const pageSize = safeInteger(management, 'page_size', 1);
    if (
        pageSize !== options.managementPageSize ||
        pageSize > 100 ||
        managementSeries.length > pageSize ||
        (options.managementAfter !== null &&
            managementSeries.some((item) => item.id <= options.managementAfter!))
    ) {
        throw new Error('Invalid recurrence management page size');
    }
    if (typeof management['has_more'] !== 'boolean')
        throw new Error('Invalid recurrence management has_more value');
    const nextCursor = nullableString(management, 'next_cursor');
    if (management['has_more']) {
        if (managementSeries.length !== pageSize || nextCursor !== managementSeries.at(-1)?.id) {
            throw new Error('Incomplete recurrence management cursor');
        }
    } else if (nextCursor !== null) {
        throw new Error('Unexpected recurrence management cursor');
    }
    for (const item of managementSeries) {
        const currentRule = managementRules.find((rule) => rule.id === item.current_rule_id);
        if (!currentRule || currentRule.series_id !== item.id || currentRule.mode !== item.mode) {
            throw new Error(`Inconsistent recurrence management metadata for series ${item.id}`);
        }
    }
    if (managementRules.length !== managementSeries.length) {
        throw new Error('Incomplete recurrence management current-rule metadata');
    }
    for (let index = 1; index < managementSeries.length; index++) {
        if (managementSeries[index - 1].id >= managementSeries[index].id) {
            throw new Error('Recurrence management page is not keyset ordered');
        }
    }

    const limits = requiredObject(response.resource_limits, 'resource_limits');
    const resourceLimits = {
        maxProjectionHorizonDays: safeInteger(limits, 'max_projection_horizon_days', 1),
        managementPageSizeMax: safeInteger(limits, 'management_page_size_max', 1),
        maxResponseBytes: safeInteger(limits, 'max_response_bytes', 1),
        statementTimeoutMs: safeInteger(limits, 'statement_timeout_ms', 1),
        workingSetTaskLimit: null,
    };
    if (
        resourceLimits.maxProjectionHorizonDays !== 90 ||
        resourceLimits.managementPageSizeMax !== 100 ||
        resourceLimits.maxResponseBytes !== 33_554_432 ||
        resourceLimits.statementTimeoutMs !== 25_000 ||
        limits['working_set_task_limit'] !== null
    ) {
        throw new Error('Unsupported recurrence working-set resource limits');
    }

    return {
        ownerId,
        tasks,
        series,
        rules,
        materializedSlots,
        projectionHorizon: options.projectionHorizon,
        managementPage: {
            series: managementSeries,
            currentRuleVersions: managementRules,
            pageSize,
            hasMore: management['has_more'],
            nextCursor,
        },
        resourceLimits,
        contractVersion: 1,
        consistency: { status: 'consistent', reasons: [] },
    };
}

/**
 * Reads the versioned, coherent database snapshot. The RPC returns one complete response or
 * an error; the caller owns cancellation and the existing whole-snapshot deadline.
 */
export async function readRecurrenceAwareSnapshot(
    client: SupabaseClient,
    ownerId: string,
    options: RecurrenceSnapshotReadOptions,
): Promise<RecurrenceAwareWorkingSet> {
    if (!ownerId) throw new Error('An authenticated owner ID is required');
    validateHorizon(options.projectionHorizon);
    const managementPageSize = options.managementPageSize ?? 50;
    const managementAfter = options.managementAfter ?? null;
    if (
        !Number.isSafeInteger(managementPageSize) ||
        managementPageSize < 1 ||
        managementPageSize > 100
    ) {
        throw new Error('Management page size must be between 1 and 100');
    }
    const fromTime = Date.parse(`${options.projectionHorizon.fromDate}T00:00:00.000Z`);
    const throughTime = Date.parse(`${options.projectionHorizon.throughDate}T00:00:00.000Z`);
    if ((throughTime - fromTime) / 86_400_000 + 1 > 90) {
        throw new Error('Projection horizon cannot exceed 90 days');
    }
    let request = client.rpc('read_recurring_task_working_set', {
        p_projection_from: options.projectionHorizon.fromDate,
        p_projection_through: options.projectionHorizon.throughDate,
        p_management_after: managementAfter,
        p_management_limit: managementPageSize,
    });
    if (options.signal) request = request.abortSignal(options.signal);
    const { data, error } = await request;
    if (error) throw new Error(`Unable to read recurring working set: ${error.message}`);
    return validateWorkingSetResponse(data, ownerId, {
        projectionHorizon: options.projectionHorizon,
        managementPageSize,
        managementAfter,
    });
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
