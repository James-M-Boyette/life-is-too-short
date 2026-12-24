import type { Task } from '@/features/tasks/models/tasks.model';

import {
    enumerateFixedOccurrences,
    getFixedOccurrence,
    getDateInTimeZone,
    getRecurrenceSlotKey,
    MAX_RECURRENCE_DATE_PAGE_SIZE,
} from './recurrence-date.util';
import type {
    FixedRecurrenceDateRule,
    RecurrenceDatePage,
    RecurrenceDateSlot,
} from './recurrence-date.model';
import type {
    MaterializedOccurrenceSlot,
    ProjectedOccurrence,
    RecurrenceAwareWorkingSet,
    RecurringRuleVersion,
    RecurringSeries,
} from './recurrence-read.model';

export const MAX_FIXED_PROJECTIONS_PER_EVALUATION = 500;
const MAX_PROJECTION_HORIZON_DAYS = 90;
const MICROS_PER_SECOND = 1_000_000n;

export type FixedProjectionUnavailableReason =
    | 'unverified-snapshot'
    | 'invalid-horizon'
    | 'invalid-reference-instant'
    | 'inconsistent-metadata'
    | 'unresolvable-timezone-boundary'
    | 'projection-limit-exceeded'
    | 'invalid-fixed-rule';

export type FixedProjectionEvaluation =
    | {
          readonly status: 'complete';
          readonly projections: readonly ProjectedOccurrence[];
      }
    | {
          readonly status: 'unavailable';
          readonly reason: FixedProjectionUnavailableReason;
          readonly projections: readonly [];
      };

interface ProjectionMaps {
    readonly rulesById: ReadonlyMap<string, RecurringRuleVersion>;
    readonly rulesBySeriesId: ReadonlyMap<string, readonly RecurringRuleVersion[]>;
    readonly slotsByKey: ReadonlyMap<string, MaterializedOccurrenceSlot>;
}

interface ZonedWallTime {
    readonly date: string;
    readonly secondsSinceMidnight: number;
}

/**
 * Evaluate fixed future slots against one complete owner-scoped server snapshot.
 * The reference instant is explicit; the evaluator never reads the browser clock.
 */
export function evaluateFixedOccurrenceProjections(
    snapshot: RecurrenceAwareWorkingSet,
    asOfInstant: string,
    requestedEvaluationThroughDate?: string,
): FixedProjectionEvaluation {
    if (!isConsistentSnapshot(snapshot)) return unavailable('unverified-snapshot');
    if (!isValidHorizon(snapshot)) return unavailable('invalid-horizon');
    const evaluationThroughDate =
        requestedEvaluationThroughDate ?? snapshot.projectionHorizon.throughDate;
    if (
        !isIsoDate(evaluationThroughDate) ||
        evaluationThroughDate < snapshot.projectionHorizon.fromDate ||
        evaluationThroughDate > snapshot.projectionHorizon.throughDate
    ) {
        return unavailable('invalid-horizon');
    }

    let asOfMicros: bigint;
    try {
        asOfMicros = parseInstantMicros(asOfInstant);
    } catch {
        return unavailable('invalid-reference-instant');
    }

    let maps: ProjectionMaps | null;
    try {
        maps = validateSnapshotRelationships(snapshot);
    } catch {
        maps = null;
    }
    if (!maps) return unavailable('inconsistent-metadata');

    const boundaryCache = new Map<string, bigint | null>();
    const formatterCache = new Map<string, Intl.DateTimeFormat>();
    const projections: ProjectedOccurrence[] = [];

    try {
        for (const series of snapshot.series) {
            if (series.state !== 'active' || series.mode !== 'fixed') continue;

            const seriesRules = maps.rulesBySeriesId.get(series.id) ?? [];
            for (const rule of seriesRules) {
                if (rule.mode !== 'fixed') continue;

                const dateRule = toDateRule(series, rule);
                if (!dateRule) return unavailable('invalid-fixed-rule');

                let localToday: string;
                try {
                    localToday = getDateInTimeZone(asOfInstant, rule.timezone);
                } catch {
                    return unavailable('invalid-fixed-rule');
                }
                const fromDate = laterDate(snapshot.projectionHorizon.fromDate, localToday);
                const throughDate = evaluationThroughDate;
                if (fromDate > throughDate) continue;

                let generationFrom: bigint;
                let generationUntil: bigint | null;
                try {
                    generationFrom = parseInstantMicros(rule.generation_from);
                    generationUntil = rule.generation_until
                        ? parseInstantMicros(rule.generation_until)
                        : null;
                } catch {
                    return unavailable('inconsistent-metadata');
                }
                if (generationUntil !== null && generationUntil < generationFrom) {
                    return unavailable('inconsistent-metadata');
                }
                if (generationUntil !== null && generationUntil === generationFrom) continue;
                if (generationUntil !== null && generationUntil <= asOfMicros) continue;

                let generationFromDate: string;
                let generationUntilDate: string | null;
                try {
                    generationFromDate = getDateInTimeZone(rule.generation_from, rule.timezone);
                    generationUntilDate = rule.generation_until
                        ? getDateInTimeZone(rule.generation_until, rule.timezone)
                        : null;
                } catch {
                    return unavailable('invalid-fixed-rule');
                }

                let page: RecurrenceDatePage;
                try {
                    page = enumerateFixedOccurrences(dateRule, {
                        fromDate,
                        throughDate,
                        limit: MAX_RECURRENCE_DATE_PAGE_SIZE,
                    });
                } catch {
                    return unavailable('invalid-fixed-rule');
                }
                if (page.hasMore) return unavailable('invalid-horizon');

                for (const slot of page.slots) {
                    if (
                        slot.originalScheduledDate < generationFromDate ||
                        (generationUntilDate !== null &&
                            slot.originalScheduledDate > generationUntilDate)
                    ) {
                        continue;
                    }
                    const materialized = maps.slotsByKey.get(slot.slotKey);
                    if (materialized) continue;

                    // Conversion v1 reserves its first slot for the preexisting task.
                    // A missing seed inside the read horizon is an incomplete snapshot.
                    if (rule.version_no === 1 && slot.slotIndex === 0) {
                        return unavailable('inconsistent-metadata');
                    }

                    const availableAt = resolveBoundaryCached(
                        slot.originalScheduledDate,
                        rule.timezone,
                        boundaryCache,
                        formatterCache,
                    );
                    if (availableAt === null) {
                        return unavailable('unresolvable-timezone-boundary');
                    }
                    if (
                        availableAt < generationFrom ||
                        (rule.version_no === 1 && availableAt === generationFrom) ||
                        (generationUntil !== null && availableAt >= generationUntil)
                    ) {
                        continue;
                    }

                    if (slot.expiresOn) {
                        const expiresAt = resolveBoundaryCached(
                            slot.expiresOn.date,
                            rule.timezone,
                            boundaryCache,
                            formatterCache,
                        );
                        if (expiresAt === null) {
                            return unavailable('unresolvable-timezone-boundary');
                        }
                        if (expiresAt <= asOfMicros) continue;
                    }

                    projections.push(
                        Object.freeze({
                            ...slot,
                            kind: 'projection' as const,
                            title: series.template_title,
                            description: series.template_description,
                            projectId: series.template_project_id,
                            priorityId: series.template_priority_id ?? null,
                        }),
                    );
                    if (projections.length > MAX_FIXED_PROJECTIONS_PER_EVALUATION) {
                        return unavailable('projection-limit-exceeded');
                    }
                }
            }
        }
    } catch {
        return unavailable('unresolvable-timezone-boundary');
    }

    projections.sort(compareProjections);
    return Object.freeze({
        status: 'complete',
        projections: Object.freeze(projections),
    });
}

function unavailable(reason: FixedProjectionUnavailableReason): FixedProjectionEvaluation {
    return Object.freeze({
        status: 'unavailable',
        reason,
        projections: Object.freeze([]) as readonly [],
    });
}

function isConsistentSnapshot(snapshot: RecurrenceAwareWorkingSet): boolean {
    return (
        !!snapshot &&
        typeof snapshot === 'object' &&
        snapshot.contractVersion === 1 &&
        typeof snapshot.ownerId === 'string' &&
        snapshot.ownerId.length > 0 &&
        snapshot.consistency?.status === 'consistent' &&
        Array.isArray(snapshot.tasks) &&
        Array.isArray(snapshot.series) &&
        Array.isArray(snapshot.rules) &&
        Array.isArray(snapshot.materializedSlots) &&
        Array.isArray(snapshot.managementPage?.series) &&
        Array.isArray(snapshot.managementPage?.currentRuleVersions)
    );
}

function isValidHorizon(snapshot: RecurrenceAwareWorkingSet): boolean {
    const horizon = snapshot.projectionHorizon;
    const configuredLimit = snapshot.resourceLimits?.maxProjectionHorizonDays;
    if (
        !horizon ||
        !isIsoDate(horizon.fromDate) ||
        !isIsoDate(horizon.throughDate) ||
        horizon.fromDate > horizon.throughDate ||
        !Number.isSafeInteger(configuredLimit) ||
        configuredLimit < 1
    ) {
        return false;
    }
    const days = civilOrdinal(horizon.throughDate) - civilOrdinal(horizon.fromDate) + 1;
    return days <= Math.min(MAX_PROJECTION_HORIZON_DAYS, configuredLimit);
}

function validateSnapshotRelationships(snapshot: RecurrenceAwareWorkingSet): ProjectionMaps | null {
    const seriesById = new Map<string, RecurringSeries>();
    for (const series of snapshot.series) {
        if (
            !series ||
            series.user_id !== snapshot.ownerId ||
            !series.id ||
            seriesById.has(series.id)
        ) {
            return null;
        }
        seriesById.set(series.id, series);
    }

    const managementSeriesById = new Map<string, RecurringSeries>();
    for (const series of snapshot.managementPage.series) {
        if (
            !series ||
            series.user_id !== snapshot.ownerId ||
            !series.id ||
            managementSeriesById.has(series.id)
        ) {
            return null;
        }
        const projectionSeries = seriesById.get(series.id);
        if (projectionSeries && !sameSeriesSnapshot(projectionSeries, series)) return null;
        managementSeriesById.set(series.id, series);
    }

    const managementRulesById = new Map<string, RecurringRuleVersion>();
    for (const rule of snapshot.managementPage.currentRuleVersions) {
        const series = rule ? managementSeriesById.get(rule.series_id) : undefined;
        if (
            !rule ||
            rule.user_id !== snapshot.ownerId ||
            !rule.id ||
            managementRulesById.has(rule.id) ||
            !series ||
            series.current_rule_id !== rule.id ||
            series.mode !== rule.mode
        ) {
            return null;
        }
        managementRulesById.set(rule.id, rule);
    }
    if (managementRulesById.size !== managementSeriesById.size) return null;
    for (const series of managementSeriesById.values()) {
        if (!managementRulesById.has(series.current_rule_id)) return null;
    }

    const rulesById = new Map<string, RecurringRuleVersion>();
    const rulesBySeriesId = new Map<string, RecurringRuleVersion[]>();
    const projectionRuleIds = new Set<string>();
    for (const rule of snapshot.rules) {
        if (!rule || !rule.id || projectionRuleIds.has(rule.id)) return null;
        projectionRuleIds.add(rule.id);
    }
    for (const rule of [...snapshot.rules, ...snapshot.managementPage.currentRuleVersions]) {
        if (!rule || rule.user_id !== snapshot.ownerId || !rule.id) return null;
        const previous = rulesById.get(rule.id);
        if (previous && !sameRuleSnapshot(previous, rule)) return null;

        const projectionSeries = seriesById.get(rule.series_id);
        const managementSeries = managementSeriesById.get(rule.series_id);
        const isVerifiedManagementRule =
            !!managementSeries &&
            managementSeries.current_rule_id === rule.id &&
            managementRulesById.has(rule.id);
        if (
            (!projectionSeries && !isVerifiedManagementRule) ||
            (projectionSeries && projectionSeries.mode !== rule.mode) ||
            (managementSeries && managementSeries.mode !== rule.mode)
        ) {
            return null;
        }
        if (previous) continue;

        rulesById.set(rule.id, rule);
        const rules = rulesBySeriesId.get(rule.series_id) ?? [];
        rules.push(rule);
        rulesBySeriesId.set(rule.series_id, rules);
    }

    for (const series of snapshot.series) {
        const currentRule = rulesById.get(series.current_rule_id);
        if (!currentRule || currentRule.series_id !== series.id) return null;
    }

    const slotsByKey = new Map<string, MaterializedOccurrenceSlot>();
    const taskIds = new Set<string>();
    for (const task of snapshot.tasks) {
        if (!task || typeof task.id !== 'string' || !task.id || taskIds.has(task.id)) return null;
        taskIds.add(task.id);
    }
    const materializedTaskIds = new Set<string>();
    for (const slot of snapshot.materializedSlots) {
        if (
            !slot ||
            !Number.isSafeInteger(slot.slotIndex) ||
            slot.slotIndex < 0 ||
            typeof slot.taskId !== 'string' ||
            !slot.taskId ||
            !isIsoDate(slot.originalScheduledDate) ||
            !['pending', 'completed', 'missed', 'skipped'].includes(slot.outcome)
        ) {
            return null;
        }
        const rule = rulesById.get(slot.ruleVersionId);
        if (
            !rule ||
            rule.series_id !== slot.seriesId ||
            seriesById.get(slot.seriesId)?.mode !== rule.mode ||
            !seriesById.has(slot.seriesId) ||
            typeof slot.seriesId !== 'string' ||
            typeof slot.ruleVersionId !== 'string' ||
            typeof slot.slotKey !== 'string' ||
            getRecurrenceSlotKey(slot.seriesId, slot.ruleVersionId, slot.slotIndex) !==
                slot.slotKey ||
            slotsByKey.has(slot.slotKey) ||
            materializedTaskIds.has(slot.taskId)
        ) {
            return null;
        }
        if (slot.outcome !== 'missed' && slot.outcome !== 'skipped' && !taskIds.has(slot.taskId)) {
            return null;
        }
        if ((slot.outcome === 'missed' || slot.outcome === 'skipped') && taskIds.has(slot.taskId)) {
            return null;
        }
        slotsByKey.set(slot.slotKey, slot);
        materializedTaskIds.add(slot.taskId);
        if (rule.mode === 'fixed') {
            const fixedRule = toDateRule(seriesById.get(slot.seriesId)!, rule);
            const expectedSlot = fixedRule ? getFixedOccurrence(fixedRule, slot.slotIndex) : null;
            if (
                !expectedSlot ||
                expectedSlot.originalScheduledDate !== slot.originalScheduledDate
            ) {
                return null;
            }
        }
    }

    for (const task of snapshot.tasks) {
        const recurringTask = task as Task & {
            readonly recurring_series_id?: string | null;
            readonly recurrence_rule_id?: string | null;
            readonly recurrence_index?: number | null;
            readonly original_scheduled_date?: string | null;
            readonly recurrence_outcome?: string | null;
        };
        if (recurringTask.recurring_series_id == null) {
            if (
                recurringTask.recurrence_rule_id != null ||
                recurringTask.recurrence_index != null ||
                recurringTask.original_scheduled_date != null
            ) {
                return null;
            }
            continue;
        }
        const rule = recurringTask.recurrence_rule_id
            ? rulesById.get(recurringTask.recurrence_rule_id)
            : undefined;
        const index = recurringTask.recurrence_index;
        if (
            !rule ||
            rule.series_id !== recurringTask.recurring_series_id ||
            seriesById.get(recurringTask.recurring_series_id)?.mode !== rule.mode ||
            !Number.isSafeInteger(index) ||
            index! < 0 ||
            !materializedTaskIds.has(task.id)
        ) {
            return null;
        }
        const key = getRecurrenceSlotKey(rule.series_id, rule.id, index!);
        const slot = slotsByKey.get(key);
        if (
            !slot ||
            slot.taskId !== task.id ||
            slot.outcome !== recurringTask.recurrence_outcome ||
            slot.originalScheduledDate !== recurringTask.original_scheduled_date
        ) {
            return null;
        }
    }

    return { rulesById, rulesBySeriesId, slotsByKey };
}

function sameSeriesSnapshot(left: RecurringSeries, right: RecurringSeries): boolean {
    return (
        left.id === right.id &&
        left.user_id === right.user_id &&
        left.state === right.state &&
        left.mode === right.mode &&
        left.template_title === right.template_title &&
        left.template_description === right.template_description &&
        left.template_project_id === right.template_project_id &&
        left.template_priority_id === right.template_priority_id &&
        left.current_rule_id === right.current_rule_id &&
        left.generation_revision === right.generation_revision &&
        left.last_generated_rule_id === right.last_generated_rule_id &&
        left.last_generated_index === right.last_generated_index &&
        left.reconciled_through === right.reconciled_through &&
        left.advancing_task_id === right.advancing_task_id &&
        left.next_work_at === right.next_work_at &&
        left.created_at === right.created_at &&
        left.updated_at === right.updated_at
    );
}

function sameRuleSnapshot(left: RecurringRuleVersion, right: RecurringRuleVersion): boolean {
    return (
        left.id === right.id &&
        left.user_id === right.user_id &&
        left.series_id === right.series_id &&
        left.mode === right.mode &&
        left.version_no === right.version_no &&
        left.definition_version === right.definition_version &&
        left.frequency === right.frequency &&
        left.interval === right.interval &&
        JSON.stringify(left.weekdays) === JSON.stringify(right.weekdays) &&
        left.anchor_date === right.anchor_date &&
        left.end_date === right.end_date &&
        left.date_field === right.date_field &&
        left.timezone === right.timezone &&
        left.unfinished_policy === right.unfinished_policy &&
        left.calendar_policy === right.calendar_policy &&
        left.generation_from === right.generation_from &&
        left.generation_until === right.generation_until &&
        left.created_at === right.created_at
    );
}

function toDateRule(
    series: RecurringSeries,
    rule: RecurringRuleVersion,
): FixedRecurrenceDateRule | null {
    const unfinishedPolicy = rule.unfinished_policy;
    if (
        rule.mode !== 'fixed' ||
        !isIsoDate(rule.anchor_date) ||
        (rule.end_date !== null && !isIsoDate(rule.end_date)) ||
        !Number.isSafeInteger(rule.interval) ||
        rule.interval < 1 ||
        !['day', 'week', 'month', 'year'].includes(rule.frequency) ||
        (rule.date_field !== 'planned_date' && rule.date_field !== 'due_date') ||
        (unfinishedPolicy !== 'replace' && unfinishedPolicy !== 'keep') ||
        (rule.weekdays !== null && !Array.isArray(rule.weekdays))
    ) {
        return null;
    }
    return {
        seriesId: series.id,
        ruleVersionId: rule.id,
        mode: 'fixed',
        frequency: rule.frequency,
        interval: rule.interval,
        weekdays: rule.weekdays ?? undefined,
        anchorDate: rule.anchor_date,
        endDate: rule.end_date,
        dateField: rule.date_field,
        timeZone: rule.timezone,
        unfinishedPolicy,
    };
}

function resolveBoundaryCached(
    date: string,
    timeZone: string,
    cache: Map<string, bigint | null>,
    formatterCache: Map<string, Intl.DateTimeFormat>,
): bigint | null {
    const key = `${timeZone}\u0000${date}`;
    if (cache.has(key)) return cache.get(key) ?? null;
    const result = resolveZonedMidnight(date, timeZone, formatterCache);
    cache.set(key, result);
    return result;
}

/** PostgreSQL date AT TIME ZONE policy: pre-transition offset for gaps, post for folds. */
function resolveZonedMidnight(
    date: string,
    timeZone: string,
    formatterCache: Map<string, Intl.DateTimeFormat>,
): bigint | null {
    const naiveSeconds = civilMidnightUtcSeconds(date);
    const offsets = new Set<number>();
    for (const hours of [-48, -24, -6, 6, 24, 48]) {
        offsets.add(zoneOffsetSeconds(naiveSeconds + hours * 3600, timeZone, formatterCache));
    }

    const exact: number[] = [];
    const shiftedForward: Array<{ readonly instant: number; readonly localSeconds: number }> = [];
    for (const offset of offsets) {
        const instant = naiveSeconds - offset;
        const wall = getZonedWallTime(instant, timeZone, formatterCache);
        if (wall.date !== date) continue;
        if (wall.secondsSinceMidnight === 0) exact.push(instant);
        else if (wall.secondsSinceMidnight > 0) {
            shiftedForward.push({ instant, localSeconds: wall.secondsSinceMidnight });
        }
    }

    if (exact.length) {
        // A fold has two midnight instants; PostgreSQL chooses the later, post-transition one.
        return BigInt(Math.max(...exact)) * MICROS_PER_SECOND;
    }
    if (shiftedForward.length) {
        // A midnight gap uses the pre-transition offset and may round forward within the same date.
        shiftedForward.sort((left, right) => left.localSeconds - right.localSeconds);
        return BigInt(shiftedForward[0].instant) * MICROS_PER_SECOND;
    }
    // A whole skipped civil date cannot round-trip in PostgreSQL either.
    return null;
}

function zoneOffsetSeconds(
    epochSeconds: number,
    timeZone: string,
    formatterCache: Map<string, Intl.DateTimeFormat>,
): number {
    const wall = getZonedWallTime(epochSeconds, timeZone, formatterCache);
    return civilMidnightUtcSeconds(wall.date) + wall.secondsSinceMidnight - epochSeconds;
}

function getZonedWallTime(
    epochSeconds: number,
    timeZone: string,
    formatterCache: Map<string, Intl.DateTimeFormat>,
): ZonedWallTime {
    let formatter = formatterCache.get(timeZone);
    if (!formatter) {
        formatter = new Intl.DateTimeFormat('en-US-u-ca-gregory-nu-latn', {
            timeZone,
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
            hourCycle: 'h23',
            era: 'short',
        });
        formatterCache.set(timeZone, formatter);
    }
    const parts = formatter.formatToParts(new Date(epochSeconds * 1000));
    const value = (name: Intl.DateTimeFormatPartTypes) =>
        parts.find((part) => part.type === name)?.value;
    if (value('era') !== 'AD') throw new RangeError('Time zone date outside supported range');
    const date = `${String(value('year')).padStart(4, '0')}-${value('month')}-${value('day')}`;
    const hour = Number(value('hour')) % 24;
    return {
        date,
        secondsSinceMidnight: hour * 3600 + Number(value('minute')) * 60 + Number(value('second')),
    };
}

function parseInstantMicros(value: string): bigint {
    const match =
        /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,6}))?(Z|[+-]\d{2}:\d{2})$/.exec(
            value,
        );
    if (
        !match ||
        !isIsoDate(match[1]) ||
        Number(match[2]) > 23 ||
        Number(match[3]) > 59 ||
        Number(match[4]) > 59
    ) {
        throw new RangeError('Expected a finite RFC3339 instant with PostgreSQL precision');
    }
    const wholeSecond = Date.parse(`${match[1]}T${match[2]}:${match[3]}:${match[4]}${match[6]}`);
    if (!Number.isFinite(wholeSecond)) throw new RangeError('Invalid RFC3339 instant');
    const micros = BigInt((match[5] ?? '').padEnd(6, '0') || '0');
    return BigInt(wholeSecond) * 1000n + micros;
}

function isIsoDate(value: string): boolean {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
    if (!match) return false;
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    if (year < 1 || month < 1 || month > 12 || day < 1 || day > 31) return false;
    const date = new Date(0);
    date.setUTCFullYear(year, month - 1, day);
    date.setUTCHours(0, 0, 0, 0);
    return (
        date.getUTCFullYear() === year &&
        date.getUTCMonth() === month - 1 &&
        date.getUTCDate() === day
    );
}

function civilOrdinal(date: string): number {
    const [year, month, day] = date.split('-').map(Number);
    const utc = new Date(0);
    utc.setUTCFullYear(year, month - 1, day);
    utc.setUTCHours(0, 0, 0, 0);
    return utc.getTime() / 86_400_000;
}

function civilMidnightUtcSeconds(date: string): number {
    const [year, month, day] = date.split('-').map(Number);
    const utc = new Date(0);
    utc.setUTCFullYear(year, month - 1, day);
    utc.setUTCHours(0, 0, 0, 0);
    return utc.getTime() / 1000;
}

function laterDate(left: string, right: string): string {
    return left > right ? left : right;
}

function compareProjections(left: ProjectedOccurrence, right: ProjectedOccurrence): number {
    return (
        compareText(left.originalScheduledDate, right.originalScheduledDate) ||
        compareText(left.dateField, right.dateField) ||
        compareText(left.seriesId, right.seriesId) ||
        compareText(left.ruleVersionId, right.ruleVersionId) ||
        left.slotIndex - right.slotIndex
    );
}

function compareText(left: string, right: string): number {
    return left < right ? -1 : left > right ? 1 : 0;
}
