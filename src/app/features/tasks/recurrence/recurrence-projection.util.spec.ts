import type { Task } from '@/features/tasks/models/tasks.model';

import {
    getFixedOccurrence,
    getRecurrenceSlotKey,
} from './recurrence-date.util';
import type {
    MaterializedOccurrenceSlot,
    RecurrenceAwareWorkingSet,
    RecurringRuleVersion,
    RecurringSeries,
} from './recurrence-read.model';
import {
    evaluateFixedOccurrenceProjections,
    MAX_FIXED_PROJECTIONS_PER_EVALUATION,
} from './recurrence-projection.util';

const ownerId = 'owner-a';
const reference = '2026-02-28T12:00:00.000000Z';
const march = { fromDate: '2026-03-01', throughDate: '2026-03-31' };

function makeRule(seriesId = 'series-a', overrides: Partial<RecurringRuleVersion> = {}): RecurringRuleVersion {
    return {
        id: `rule-${seriesId}`,
        user_id: ownerId,
        series_id: seriesId,
        mode: 'fixed',
        version_no: 2,
        definition_version: 1,
        frequency: 'day',
        interval: 1,
        weekdays: null,
        anchor_date: '2026-03-01',
        end_date: null,
        date_field: 'planned_date',
        timezone: 'UTC',
        unfinished_policy: 'replace',
        calendar_policy: 'clamp',
        generation_from: '2026-01-01T00:00:00.000000Z',
        generation_until: null,
        created_at: '2026-01-01T00:00:00Z',
        ...overrides,
    };
}

function makeSeries(id: string, overrides: Partial<RecurringSeries> = {}): RecurringSeries {
    return {
        id,
        user_id: ownerId,
        state: 'active',
        mode: 'fixed',
        template_title: `Task ${id}`,
        template_description: null,
        template_project_id: null,
            template_priority_id: 'priority-high',
        current_rule_id: `rule-${id}`,
        generation_revision: 2,
        last_generated_rule_id: null,
        last_generated_index: null,
        reconciled_through: null,
        advancing_task_id: null,
        next_work_at: null,
        created_at: '2026-02-01T00:00:00Z',
        updated_at: '2026-02-01T00:00:00Z',
        ...overrides,
    };
}

function makeSnapshot(
    rules: readonly RecurringRuleVersion[] = [makeRule()],
    options: {
        series?: readonly RecurringSeries[];
        slots?: readonly MaterializedOccurrenceSlot[];
        tasks?: readonly Task[];
        projectionHorizon?: RecurrenceAwareWorkingSet['projectionHorizon'];
    } = {},
): RecurrenceAwareWorkingSet {
    const seriesById = new Map<string, RecurringSeries>();
    for (const currentRule of rules) {
        const previous = seriesById.get(currentRule.series_id);
        const currentVersion =
            previous &&
            (rules.find((candidate) => candidate.id === previous.current_rule_id)?.version_no ?? 0) >
                currentRule.version_no
                ? previous.current_rule_id
                : currentRule.id;
        seriesById.set(
            currentRule.series_id,
            makeSeries(currentRule.series_id, { ...previous, current_rule_id: currentVersion }),
        );
    }
    for (const override of options.series ?? []) seriesById.set(override.id, override);
    return {
        ownerId,
        tasks: options.tasks ?? [],
        series: [...seriesById.values()],
        rules,
        materializedSlots: options.slots ?? [],
        projectionHorizon: options.projectionHorizon ?? march,
        managementPage: {
            series: [],
            currentRuleVersions: [],
            pageSize: 50,
            hasMore: false,
            nextCursor: null,
        },
        resourceLimits: {
            maxProjectionHorizonDays: 90,
            managementPageSizeMax: 100,
            maxResponseBytes: 8_000_000,
            statementTimeoutMs: 25_000,
            workingSetTaskLimit: null,
        },
        contractVersion: 1,
        consistency: { status: 'consistent', reasons: [] },
    };
}

function materialized(
    recurringRule: RecurringRuleVersion,
    index: number,
    outcome: MaterializedOccurrenceSlot['outcome'],
    taskId = `task-${recurringRule.series_id}-${index}`,
    effectiveDate?: string,
): { slot: MaterializedOccurrenceSlot; task?: Task } {
    const fixedRule = {
        seriesId: recurringRule.series_id,
        ruleVersionId: recurringRule.id,
        mode: 'fixed' as const,
        frequency: recurringRule.frequency as 'day' | 'week' | 'month' | 'year',
        interval: recurringRule.interval,
        weekdays: recurringRule.weekdays ?? undefined,
        anchorDate: recurringRule.anchor_date,
        endDate: recurringRule.end_date,
        dateField: recurringRule.date_field,
        timeZone: recurringRule.timezone,
        unfinishedPolicy: recurringRule.unfinished_policy as 'replace' | 'keep',
    };
    const dateSlot = getFixedOccurrence(fixedRule, index)!;
    const slot = {
        seriesId: recurringRule.series_id,
        ruleVersionId: recurringRule.id,
        slotIndex: index,
        slotKey: getRecurrenceSlotKey(recurringRule.series_id, recurringRule.id, index),
        taskId,
        outcome,
        recurrenceAdvancedAt: null,
        originalScheduledDate: dateSlot.originalScheduledDate,
    };
    if (outcome === 'missed' || outcome === 'skipped') return { slot };
    const task = {
        id: taskId,
        user_id: ownerId,
        title: 'Persisted occurrence',
        description: null,
        project_id: null,
        status: outcome === 'completed' ? 'done' : 'todo',
        is_done: outcome === 'completed',
        completed_at: outcome === 'completed' ? '2026-03-01T12:00:00Z' : null,
        planned_date:
            recurringRule.date_field === 'planned_date'
                ? (effectiveDate ?? dateSlot.originalScheduledDate)
                : null,
        due_date:
            recurringRule.date_field === 'due_date'
                ? (effectiveDate ?? dateSlot.originalScheduledDate)
                : null,
        due_at: null,
        project_position: null,
        planned_position: null,
        created_at: '2026-02-01T00:00:00Z',
        updated_at: '2026-03-01T00:00:00Z',
        recurring_series_id: recurringRule.series_id,
        recurrence_rule_id: recurringRule.id,
        recurrence_index: index,
        original_scheduled_date: dateSlot.originalScheduledDate,
        recurrence_outcome: outcome,
    } as unknown as Task;
    return { slot, task };
}

function addSlots(
    snapshot: RecurrenceAwareWorkingSet,
    rows: readonly ReturnType<typeof materialized>[],
): RecurrenceAwareWorkingSet {
    return {
        ...snapshot,
        materializedSlots: [...snapshot.materializedSlots, ...rows.map((row) => row.slot)],
        tasks: [...snapshot.tasks, ...rows.flatMap((row) => (row.task ? [row.task] : []))],
    };
}

function addManagementSeries(
    snapshot: RecurrenceAwareWorkingSet,
    series: readonly RecurringSeries[],
    rules: readonly RecurringRuleVersion[],
): RecurrenceAwareWorkingSet {
    return {
        ...snapshot,
        rules: [
            ...snapshot.rules,
            ...rules.filter((rule) => !snapshot.rules.some((existing) => existing.id === rule.id)),
        ],
        managementPage: {
            ...snapshot.managementPage,
            series,
            currentRuleVersions: rules,
        },
    };
}

function projectedDates(snapshot: RecurrenceAwareWorkingSet, asOf = reference): string[] {
    const result = evaluateFixedOccurrenceProjections(snapshot, asOf);
    expect(result.status).toBe('complete');
    return result.status === 'complete'
        ? result.projections.map((projection) => projection.originalScheduledDate)
        : [];
}

describe('evaluateFixedOccurrenceProjections', () => {
    it('supports date fields, daily schedules, and immutable template data without task identity', () => {
        const snapshot = makeSnapshot([
            makeRule('series-a', { date_field: 'due_date', unfinished_policy: 'keep' }),
        ]);
        const result = evaluateFixedOccurrenceProjections(snapshot, reference);
        expect(result.status).toBe('complete');
        if (result.status !== 'complete') return;
        expect(result.projections[0]).toMatchObject({
            kind: 'projection',
            dateField: 'due_date',
            originalScheduledDate: '2026-03-01',
            expiresOn: null,
            title: 'Task series-a',
            priorityId: 'priority-high',
        });
        expect('id' in result.projections[0]).toBe(false);
        expect(result.projections[0].slotKey).toBe('["series-a","rule-series-a",0]');
    });

    it('enumerates alternating weeks when the retained anchor differs from the selected weekday', () => {
        const recurringRule = makeRule('series-a', {
            frequency: 'week',
            interval: 2,
            anchor_date: '2026-03-02',
            weekdays: [4],
            unfinished_policy: 'keep',
        });
        const snapshot = makeSnapshot([recurringRule], {
            projectionHorizon: { fromDate: '2026-03-05', throughDate: '2026-04-02' },
        });
        expect(projectedDates(snapshot, '2026-03-04T12:00:00Z')).toEqual([
            '2026-03-05',
            '2026-03-19',
            '2026-04-02',
        ]);
    });

    it('enumerates multiple selected weekdays within each active week', () => {
        const recurringRule = makeRule('series-a', {
            frequency: 'week',
            interval: 2,
            anchor_date: '2026-03-02',
            weekdays: [1, 3, 5],
            unfinished_policy: 'keep',
        });
        expect(projectedDates(makeSnapshot([recurringRule])).slice(0, 6)).toEqual([
            '2026-03-02',
            '2026-03-04',
            '2026-03-06',
            '2026-03-16',
            '2026-03-18',
            '2026-03-20',
        ]);
    });

    it('preserves month-end and leap-year recurrence semantics', () => {
        const monthly = makeRule('series-a', {
            frequency: 'month',
            anchor_date: '2026-01-31',
            unfinished_policy: 'keep',
        });
        expect(
            projectedDates(
                makeSnapshot([monthly], {
                    projectionHorizon: { fromDate: '2026-02-28', throughDate: '2026-04-29' },
                }),
                '2026-02-27T12:00:00Z',
            ),
        ).toEqual(['2026-02-28', '2026-03-31']);

        const yearly = makeRule('series-a', {
            frequency: 'year',
            anchor_date: '2024-02-29',
            unfinished_policy: 'keep',
        });
        expect(
            projectedDates(
                makeSnapshot([yearly], {
                    projectionHorizon: { fromDate: '2028-02-28', throughDate: '2028-03-01' },
                }),
                '2028-02-27T12:00:00Z',
            ),
        ).toEqual(['2028-02-29']);
    });

    it('includes both requested horizon and rule end date endpoints', () => {
        const recurringRule = makeRule('series-a', { end_date: '2026-03-03' });
        expect(
            projectedDates(
                makeSnapshot([recurringRule], {
                    projectionHorizon: { fromDate: '2026-03-02', throughDate: '2026-03-04' },
                }),
                '2026-03-01T12:00:00Z',
            ),
        ).toEqual(['2026-03-02', '2026-03-03']);
    });

    it('applies exact inclusive/exclusive generation instants across a DST transition', () => {
        const recurringRule = makeRule('series-a', {
            anchor_date: '2026-03-08',
            timezone: 'America/New_York',
            generation_from: '2026-03-08T05:00:00.000000Z',
            generation_until: '2026-03-09T04:00:00.000000Z',
            unfinished_policy: 'keep',
        });
        expect(
            projectedDates(
                makeSnapshot([recurringRule], {
                    projectionHorizon: { fromDate: '2026-03-08', throughDate: '2026-03-10' },
                }),
                '2026-03-07T12:00:00Z',
            ),
        ).toEqual(['2026-03-08']);
    });

    it('matches PostgreSQL offset selection for midnight gaps and folds', () => {
        const gap = makeRule('series-gap', {
            id: 'rule-gap',
            anchor_date: '2018-11-04',
            timezone: 'America/Sao_Paulo',
            generation_from: '2018-11-04T03:00:00.000000Z',
            generation_until: '2018-11-05T02:00:00.000000Z',
            unfinished_policy: 'keep',
        });
        expect(
            projectedDates(
                makeSnapshot([gap], {
                    projectionHorizon: { fromDate: '2018-11-04', throughDate: '2018-11-05' },
                }),
                '2018-11-03T12:00:00Z',
            ),
        ).toEqual(['2018-11-04']);

        const fold = makeRule('series-fold', {
            id: 'rule-fold',
            anchor_date: '2018-11-04',
            timezone: 'America/Havana',
            generation_from: '2018-11-04T05:00:00.000000Z',
            generation_until: '2018-11-05T05:00:00.000000Z',
            unfinished_policy: 'keep',
        });
        expect(
            projectedDates(
                makeSnapshot([fold], {
                    projectionHorizon: { fromDate: '2018-11-04', throughDate: '2018-11-05' },
                }),
                '2018-11-03T12:00:00Z',
            ),
        ).toEqual(['2018-11-04']);
    });

    it('returns unavailable for an entirely skipped civil date', () => {
        const recurringRule = makeRule('series-a', {
            anchor_date: '2011-12-29',
            timezone: 'Pacific/Apia',
            generation_from: '2011-12-29T10:00:00Z',
            unfinished_policy: 'keep',
        });
        expect(
            evaluateFixedOccurrenceProjections(
                makeSnapshot([recurringRule], {
                    projectionHorizon: { fromDate: '2011-12-29', throughDate: '2011-12-31' },
                }),
                '2011-12-29T12:00:00Z',
            ),
        ).toMatchObject({
            status: 'unavailable',
            reason: 'unresolvable-timezone-boundary',
            projections: [],
        });
    });

    it('skips a nonexistent civil date that falls before the generation window', () => {
        const recurringRule = makeRule('series-a', {
            anchor_date: '2011-12-29',
            timezone: 'Pacific/Apia',
            generation_from: '2011-12-30T10:00:00Z',
            unfinished_policy: 'keep',
        });

        expect(
            projectedDates(
                makeSnapshot([recurringRule], {
                    projectionHorizon: { fromDate: '2011-12-29', throughDate: '2011-12-31' },
                }),
                '2011-12-30T09:00:00Z',
            ),
        ).toEqual(['2011-12-31']);
    });

    it('returns no occurrence for a closed empty generation window', () => {
        const recurringRule = makeRule('series-a', {
            generation_from: '2026-03-04T00:00:00Z',
            generation_until: '2026-03-04T00:00:00Z',
        });
        expect(projectedDates(makeSnapshot([recurringRule]))).toEqual([]);
    });

    it('retains distinct slot identities for versions with the same nominal date', () => {
        const oldRule = makeRule('series-a', {
            id: 'rule-old',
            version_no: 1,
            anchor_date: '2026-03-01',
            timezone: 'Pacific/Kiritimati',
            generation_from: '2026-02-20T00:00:00Z',
            generation_until: '2026-03-03T00:00:00Z',
        });
        const newRule = makeRule('series-a', {
            id: 'rule-new',
            version_no: 2,
            anchor_date: '2026-03-03',
            timezone: 'Etc/GMT+12',
            generation_from: '2026-03-03T00:00:00Z',
        });
        const bootstrap = materialized(oldRule, 0, 'pending');
        const snapshot = makeSnapshot([oldRule, newRule], {
            series: [makeSeries('series-a', { current_rule_id: 'rule-new' })],
            slots: [bootstrap.slot],
            tasks: [bootstrap.task!],
            projectionHorizon: { fromDate: '2026-03-03', throughDate: '2026-03-03' },
        });
        const result = evaluateFixedOccurrenceProjections(snapshot, '2026-03-01T12:00:00Z');
        expect(result.status).toBe('complete');
        if (result.status !== 'complete') return;
        expect(result.projections.map((slot) => slot.slotKey).sort()).toEqual([
            '["series-a","rule-new",0]',
            '["series-a","rule-old",2]',
        ]);
    });

    it('excludes inactive series and completion-based series', () => {
        const paused = makeRule('paused', { id: 'rule-paused' });
        const ended = makeRule('ended', { id: 'rule-ended' });
        const completion = makeRule('completion', {
            id: 'rule-completion',
            mode: 'after_completion',
        });
        const snapshot = makeSnapshot([paused, ended, completion], {
            series: [
                makeSeries('paused', { state: 'paused', current_rule_id: 'rule-paused' }),
                makeSeries('ended', { state: 'ended', current_rule_id: 'rule-ended' }),
                makeSeries('completion', {
                    mode: 'after_completion',
                    current_rule_id: 'rule-completion',
                }),
            ],
        });
        expect(projectedDates(snapshot)).toEqual([]);
    });

    it('treats the first version-one slot as the existing conversion bootstrap', () => {
        const bootstrapRule = makeRule('series-a', {
            version_no: 1,
            anchor_date: '2026-03-01',
            generation_from: '2026-03-01T00:00:00Z',
        });
        const root = materialized(bootstrapRule, 0, 'pending');
        expect(projectedDates(addSlots(makeSnapshot([bootstrapRule]), [root]))).toEqual(
            Array.from({ length: 30 }, (_, index) =>
                new Date(Date.UTC(2026, 2, index + 2)).toISOString().slice(0, 10),
            ),
        );
        expect(
            evaluateFixedOccurrenceProjections(makeSnapshot([bootstrapRule]), reference),
        ).toMatchObject({ status: 'unavailable', reason: 'inconsistent-metadata' });
    });

    it('suppresses pending, completed, missed, skipped, and rescheduled original slots', () => {
        const recurringRule = makeRule();
        const rows = [
            materialized(recurringRule, 0, 'pending', 'pending-rescheduled', '2026-04-12'),
            materialized(recurringRule, 1, 'completed'),
            materialized(recurringRule, 2, 'missed'),
            materialized(recurringRule, 3, 'skipped'),
        ];
        const snapshot = addSlots(makeSnapshot([recurringRule]), rows);
        expect(projectedDates(snapshot).slice(0, 4)).toEqual([
            '2026-03-05',
            '2026-03-06',
            '2026-03-07',
            '2026-03-08',
        ]);
    });

    it('accepts verified paused and ended management-only series without projecting them', () => {
        const activeRule = makeRule('active');
        const endedSeries = ['ended-one', 'ended-two'].map((id) =>
            makeSeries(id, { state: 'ended' }),
        );
        const pausedSeries = makeSeries('paused', { state: 'paused' });
        const activeSeries = makeSeries('active');
        const managementSeries = [activeSeries, ...endedSeries, pausedSeries];
        const managementRules = managementSeries.map((series) => makeRule(series.id));
        const snapshot = addManagementSeries(
            makeSnapshot([activeRule]),
            managementSeries,
            managementRules,
        );

        const result = evaluateFixedOccurrenceProjections(snapshot, reference);

        expect(result, JSON.stringify(result)).toMatchObject({ status: 'complete' });
        expect(result.status === 'complete' ? result.projections : []).toHaveLength(31);
        expect(snapshot.managementPage.series.map((series) => series.id)).toEqual([
            'active',
            'ended-one',
            'ended-two',
            'paused',
        ]);
        expect(snapshot.managementPage.currentRuleVersions).toHaveLength(4);
    });

    it('rejects orphan rules and management metadata with mismatched ownership or identity', () => {
        const base = makeSnapshot();
        const orphanRule = makeRule('orphan');
        expect(
            evaluateFixedOccurrenceProjections(
                { ...base, rules: [...base.rules, orphanRule] },
                reference,
            ),
        ).toMatchObject({ status: 'unavailable', reason: 'inconsistent-metadata' });

        const ended = makeSeries('ended', { state: 'ended' });
        const endedRule = makeRule('ended');
        const validManagementSnapshot = addManagementSeries(base, [ended], [endedRule]);
        expect(
            evaluateFixedOccurrenceProjections(
                {
                    ...validManagementSnapshot,
                    managementPage: {
                        ...validManagementSnapshot.managementPage,
                        series: [{ ...ended, user_id: 'owner-b' }],
                    },
                },
                reference,
            ),
        ).toMatchObject({ status: 'unavailable', reason: 'inconsistent-metadata' });
        expect(
            evaluateFixedOccurrenceProjections(
                {
                    ...validManagementSnapshot,
                    managementPage: {
                        ...validManagementSnapshot.managementPage,
                        currentRuleVersions: [{ ...endedRule, user_id: 'owner-b' }],
                    },
                },
                reference,
            ),
        ).toMatchObject({ status: 'unavailable', reason: 'inconsistent-metadata' });
        expect(
            evaluateFixedOccurrenceProjections(
                {
                    ...validManagementSnapshot,
                    managementPage: {
                        ...validManagementSnapshot.managementPage,
                        currentRuleVersions: [{ ...endedRule, id: 'different-rule' }],
                    },
                },
                reference,
            ),
        ).toMatchObject({ status: 'unavailable', reason: 'inconsistent-metadata' });
    });

    it('keeps gaps between closed rule windows and resumed versions', () => {
        const oldRule = makeRule('series-a', {
            id: 'rule-old',
            version_no: 1,
            generation_from: '2026-02-20T00:00:00Z',
            generation_until: '2026-03-03T00:00:00Z',
        });
        const resumedRule = makeRule('series-a', {
            id: 'rule-resumed',
            version_no: 2,
            generation_from: '2026-03-05T00:00:00Z',
        });
        const root = materialized(oldRule, 0, 'pending');
        const snapshot = makeSnapshot([oldRule, resumedRule], {
            series: [makeSeries('series-a', { current_rule_id: 'rule-resumed' })],
            slots: [root.slot],
            tasks: [root.task!],
        });
        expect(projectedDates(snapshot).slice(0, 5)).toEqual([
            '2026-03-02',
            '2026-03-05',
            '2026-03-06',
            '2026-03-07',
            '2026-03-08',
        ]);
        expect(projectedDates(snapshot)).not.toContain('2026-03-03');
        expect(projectedDates(snapshot)).not.toContain('2026-03-04');
    });

    it('does not project an expired Replace occurrence', () => {
        const recurringRule = makeRule('series-a', { unfinished_policy: 'replace' });
        expect(
            projectedDates(
                makeSnapshot([recurringRule], {
                    projectionHorizon: { fromDate: '2026-03-01', throughDate: '2026-03-03' },
                }),
                '2026-03-02T00:00:00.000001Z',
            ),
        ).toEqual(['2026-03-02', '2026-03-03']);
    });

    it('returns unavailable instead of truncating past the 500-result safeguard', () => {
        const rules = Array.from({ length: 6 }, (_, index) =>
            makeRule(`series-${index}`, {
                id: `rule-${index}`,
                anchor_date: '2026-01-01',
                unfinished_policy: 'keep',
            }),
        );
        const result = evaluateFixedOccurrenceProjections(
            makeSnapshot(rules, {
                projectionHorizon: { fromDate: '2026-01-01', throughDate: '2026-03-31' },
            }),
            '2025-12-31T12:00:00Z',
        );
        expect(MAX_FIXED_PROJECTIONS_PER_EVALUATION).toBe(500);
        expect(result).toMatchObject({
            status: 'unavailable',
            reason: 'projection-limit-exceeded',
            projections: [],
        });
    });

    it('evaluates the UI-visible horizon for up to fifty daily series without exhausting its budget', () => {
        for (const seriesCount of [10, 20, 50]) {
            const rules = Array.from({ length: seriesCount }, (_, index) =>
                makeRule(`daily-${index}`, {
                    id: `daily-rule-${index}`,
                    anchor_date: '2026-03-01',
                    unfinished_policy: 'keep',
                }),
            );
            const result = evaluateFixedOccurrenceProjections(
                makeSnapshot(rules, {
                    projectionHorizon: { fromDate: '2026-03-01', throughDate: '2026-05-29' },
                }),
                reference,
                '2026-03-03',
            );

            expect(result.status).toBe('complete');
            if (result.status === 'complete') {
                expect(result.projections).toHaveLength(seriesCount * 3);
                expect(result.projections.every((slot) => slot.originalScheduledDate <= '2026-03-03')).toBe(true);
            }
        }
    });

    it('rejects an evaluation horizon outside the coherent server horizon', () => {
        expect(evaluateFixedOccurrenceProjections(makeSnapshot(), reference, '2026-04-01')).toMatchObject({
            status: 'unavailable',
            reason: 'invalid-horizon',
            projections: [],
        });
    });

    it('returns unavailable for absent or malformed horizon metadata without throwing', () => {
        expect(() =>
            evaluateFixedOccurrenceProjections({} as RecurrenceAwareWorkingSet, reference),
        ).not.toThrow();
        expect(evaluateFixedOccurrenceProjections({} as RecurrenceAwareWorkingSet, reference)).toMatchObject({
            status: 'unavailable',
            reason: 'unverified-snapshot',
            projections: [],
        });

        const snapshot = makeSnapshot();
        expect(
            evaluateFixedOccurrenceProjections(
                { ...snapshot, projectionHorizon: undefined } as unknown as RecurrenceAwareWorkingSet,
                reference,
            ),
        ).toMatchObject({ status: 'unavailable', reason: 'invalid-horizon', projections: [] });
        expect(
            evaluateFixedOccurrenceProjections(
                { ...snapshot, projectionHorizon: null } as unknown as RecurrenceAwareWorkingSet,
                reference,
            ),
        ).toMatchObject({ status: 'unavailable', reason: 'invalid-horizon', projections: [] });
    });

    it('rejects inconsistent snapshots, malformed horizons, and invalid reference instants', () => {
        const snapshot = makeSnapshot();
        expect(
            evaluateFixedOccurrenceProjections(
                { ...snapshot, consistency: { status: 'unverified', reasons: ['revision changed'] } },
                reference,
            ),
        ).toMatchObject({ status: 'unavailable', reason: 'unverified-snapshot' });
        expect(
            evaluateFixedOccurrenceProjections(
                {
                    ...snapshot,
                    projectionHorizon: { fromDate: '2026-01-01', throughDate: '2026-04-01' },
                },
                reference,
            ),
        ).toMatchObject({ status: 'unavailable', reason: 'invalid-horizon' });
        expect(evaluateFixedOccurrenceProjections(snapshot, '2026-02-28T12:00:00')).toMatchObject({
            status: 'unavailable',
            reason: 'invalid-reference-instant',
        });
    });

    it('rejects owner and slot identity inconsistencies', () => {
        const snapshot = makeSnapshot();
        expect(
            evaluateFixedOccurrenceProjections(
                {
                    ...snapshot,
                    series: [{ ...snapshot.series[0], user_id: 'owner-b' }],
                },
                reference,
            ),
        ).toMatchObject({ status: 'unavailable', reason: 'inconsistent-metadata' });

        const recurringRule = makeRule();
        const root = materialized(recurringRule, 0, 'pending');
        expect(
            evaluateFixedOccurrenceProjections(
                addSlots(makeSnapshot([recurringRule]), [{ ...root, slot: { ...root.slot, slotKey: 'wrong' } }]),
                reference,
            ),
        ).toMatchObject({ status: 'unavailable', reason: 'inconsistent-metadata' });
    });

    it('returns deterministic output without mutating its input snapshot', () => {
        const later = makeRule('series-z', { id: 'rule-z', anchor_date: '2026-03-02' });
        const earlier = makeRule('series-a', { id: 'rule-a', anchor_date: '2026-03-01' });
        const snapshot = makeSnapshot([later, earlier]);
        const before = structuredClone(snapshot);
        const first = evaluateFixedOccurrenceProjections(snapshot, reference);
        const second = evaluateFixedOccurrenceProjections(snapshot, reference);
        expect(first).toEqual(second);
        expect(snapshot).toEqual(before);
        expect(
            first.status === 'complete'
                ? first.projections.slice(0, 2).map((projection) => projection.slotKey)
                : [],
        ).toEqual(['["series-a","rule-a",0]', '["series-a","rule-a",1]']);
    });
});
