import { describe, expect, it } from 'vitest';

import type { FixedRecurrenceDateRule } from './recurrence-date.model';
import {
    boundaryGoldenCases,
    completionGoldenCases,
    completionGoldenRule,
    fixedGoldenCases,
    fixedGoldenRule,
    timezoneGoldenCases,
} from './recurrence-date.golden';
import {
    enumerateFixedOccurrences,
    findNextFixedOccurrence,
    getCompletionSuccessor,
    getDateInTimeZone,
    getFixedOccurrence,
    MAX_RECURRENCE_DATE_PAGE_SIZE,
} from './recurrence-date.util';

describe('recurrence date golden cases', () => {
    it.each(fixedGoldenCases)('fixed: $name', ({ rule, index, date, expiry }) => {
        const slot = getFixedOccurrence(rule, index);
        expect(slot?.originalScheduledDate ?? null).toBe(date);
        expect(slot?.expiresOn?.date ?? null).toBe(expiry);
        if (slot) {
            expect(slot.dateField).toBe(rule.dateField);
            expect(slot.availableOn).toEqual({ date, timeZone: rule.timeZone });
        }
    });

    it.each(completionGoldenCases)('completion: $name', ({ rule, event, date, calendarAnchor }) => {
        const slot = getCompletionSuccessor(rule, event, 7);
        expect(slot?.originalScheduledDate ?? null).toBe(date);
        if (slot) {
            expect(slot.calendarAnchorDate).toBe(calendarAnchor);
            expect(slot.slotIndex).toBe(7);
            expect(slot.dateField).toBe(rule.dateField);
            expect(slot.expiresOn).toBeNull();
        }
    });

    it.each(timezoneGoldenCases)('instant $instant in $timeZone', ({ instant, timeZone, date }) => {
        expect(getDateInTimeZone(instant, timeZone)).toBe(date);
    });

    it.each(boundaryGoldenCases)('database boundary round-trip $date in $timeZone', (entry) => {
        expect(getDateInTimeZone(entry.instant, entry.timeZone)).toBe(entry.resolvedDate);
        // Inverse conversion is a PostgreSQL test; this assertion only verifies the forward date.
        if (entry.timeZone === 'Pacific/Apia') expect(entry.resolvedDate).not.toBe(entry.date);
    });
});

describe('fixed lookup, bounds and immutable provenance', () => {
    it('finds the strict next slot or includes an exact date when requested', () => {
        const rule: FixedRecurrenceDateRule = {
            ...fixedGoldenRule,
            frequency: 'week',
            anchorDate: '2026-11-02',
            weekdays: [1, 3],
            interval: 2,
            endDate: '2026-11-18',
        };
        expect(findNextFixedOccurrence(rule, '2026-11-01')?.slotIndex).toBe(0);
        expect(findNextFixedOccurrence(rule, '2026-11-02')?.originalScheduledDate).toBe(
            '2026-11-04',
        );
        expect(findNextFixedOccurrence(rule, '2026-11-02', true)?.slotIndex).toBe(0);
        expect(findNextFixedOccurrence(rule, '2026-11-05')?.originalScheduledDate).toBe(
            '2026-11-16',
        );
        expect(findNextFixedOccurrence(rule, '2026-11-18')).toBeNull();
        expect(findNextFixedOccurrence(rule, '2026-11-18', true)?.expiresOn).toBeNull();
    });

    it('bounds large schedules and seeks directly without traversing their history', () => {
        const rule = { ...fixedGoldenRule, anchorDate: '0001-01-01' };
        const page = enumerateFixedOccurrences(rule, {
            fromDate: '0001-01-01',
            throughDate: '9999-12-31',
            limit: MAX_RECURRENCE_DATE_PAGE_SIZE,
        });
        expect(page.slots).toHaveLength(1000);
        expect(page.hasMore).toBe(true);
        expect(page.nextIndex).toBe(1000);
        const final = enumerateFixedOccurrences(rule, {
            fromDate: '9999-12-30',
            throughDate: '9999-12-31',
            limit: 2,
        });
        expect(final.slots.map((slot) => slot.originalScheduledDate)).toEqual([
            '9999-12-30',
            '9999-12-31',
        ]);
        expect(final.hasMore).toBe(false);
        expect(final.nextIndex).toBeNull();
        expect(getFixedOccurrence(rule, Number.MAX_SAFE_INTEGER)).toBeNull();
    });

    it('returns complete small/empty windows without a misleading continuation', () => {
        expect(
            enumerateFixedOccurrences(fixedGoldenRule, {
                fromDate: '2026-01-01',
                throughDate: '2026-02-01',
                limit: 10,
            }),
        ).toEqual({ slots: [], hasMore: false, nextIndex: null });
        const page = enumerateFixedOccurrences(fixedGoldenRule, {
            fromDate: '2026-12-01',
            throughDate: '2026-12-02',
            limit: 2,
        });
        expect(page.slots.map((slot) => slot.originalScheduledDate)).toEqual([
            '2026-12-01',
            '2026-12-02',
        ]);
        expect(page.hasMore).toBe(false);
    });

    it('keeps a boundary frozen across rule edits and occurrence-only rescheduling', () => {
        const input = { ...fixedGoldenRule };
        const original = getFixedOccurrence(input, 0)!;
        const currentTask = { plannedDate: original.originalScheduledDate };
        currentTask.plannedDate = '2027-01-01';
        input.anchorDate = '2027-02-01';
        input.ruleVersionId = 'rule-2';
        input.timeZone = 'Asia/Tokyo';
        expect(original.originalScheduledDate).toBe('2026-12-01');
        expect(original.expiresOn).toEqual({ date: '2026-12-02', timeZone: 'America/New_York' });
        expect(original.slotKey).toBe(JSON.stringify(['series-a', 'rule-1', 0]));
        expect(getFixedOccurrence(input, 0)!.slotKey).not.toBe(original.slotKey);
        expect(Object.isFrozen(original)).toBe(true);
        expect(Object.isFrozen(original.expiresOn)).toBe(true);
    });

    it('normalizes weekday order without mutating the rule and never duplicates dates', () => {
        const weekdays = [5, 1, 3] as const;
        const rule = { ...fixedGoldenRule, frequency: 'week' as const, weekdays };
        const page = enumerateFixedOccurrences(rule, {
            fromDate: '2026-12-01',
            throughDate: '2027-12-31',
            limit: 500,
        });
        const dates = page.slots.map((slot) => slot.originalScheduledDate);
        expect(new Set(dates).size).toBe(dates.length);
        expect(dates).toEqual([...dates].sort());
        expect(weekdays).toEqual([5, 1, 3]);
        expect(Object.isFrozen(page.slots)).toBe(true);
    });

    it('matches sequential enumeration when seeking across each frequency', () => {
        for (const frequency of ['day', 'week', 'month', 'year'] as const) {
            const rule = { ...fixedGoldenRule, anchorDate: '2024-01-31', frequency, interval: 2 };
            const page = enumerateFixedOccurrences(rule, {
                fromDate: '2024-01-31',
                throughDate: '2040-12-31',
                limit: 50,
            });
            for (const slot of page.slots) {
                expect(findNextFixedOccurrence(rule, slot.originalScheduledDate, true)).toEqual(
                    slot,
                );
                expect(findNextFixedOccurrence(rule, slot.originalScheduledDate)?.slotIndex).toBe(
                    slot.slotIndex + 1,
                );
            }
        }
    });

    it('accepts very large positive intervals without overflowing calendar arithmetic', () => {
        for (const frequency of ['day', 'week', 'month', 'year'] as const) {
            const rule = { ...fixedGoldenRule, frequency, interval: Number.MAX_SAFE_INTEGER };
            expect(getFixedOccurrence(rule, 0)?.originalScheduledDate).toBe(rule.anchorDate);
            expect(getFixedOccurrence(rule, 1)).toBeNull();
        }
    });
});

describe('completion-based anchor context', () => {
    it('carries an actual completion anchor through successive skips without month-end drift', () => {
        const rule = { ...completionGoldenRule, anchorDate: '2025-01-31' };
        let slot = getCompletionSuccessor(
            rule,
            { kind: 'completed', completedAt: '2025-01-31T17:00:00Z' },
            1,
        )!;
        expect(slot.originalScheduledDate).toBe('2025-02-28');
        for (const date of ['2025-03-31', '2025-04-30', '2025-05-31']) {
            slot = getCompletionSuccessor(
                rule,
                {
                    kind: 'skipped',
                    expectedDate: slot.originalScheduledDate,
                    calendarAnchorDate: slot.calendarAnchorDate,
                },
                slot.slotIndex + 1,
            )!;
            expect(slot.originalScheduledDate).toBe(date);
            expect(slot.calendarAnchorDate).toBe('2025-01-31');
        }
    });

    it('allows early completion to move before the first nominal anchor and resets the calendar anchor', () => {
        const rule = { ...completionGoldenRule, frequency: 'day' as const };
        const next = getCompletionSuccessor(
            rule,
            { kind: 'completed', completedAt: '2026-12-01T17:00:00Z' },
            1,
        )!;
        expect(next.originalScheduledDate).toBe('2026-12-02');
        expect(next.calendarAnchorDate).toBe('2026-12-01');
        expect(
            getCompletionSuccessor(
                { ...rule, dateField: 'planned_date' },
                {
                    kind: 'completed',
                    completedAt: '2026-12-01T17:00:00Z',
                },
                1,
            )?.dateField,
        ).toBe('planned_date');
    });

    it('rejects a skip date inconsistent with the retained month/year anchor', () => {
        expect(() =>
            getCompletionSuccessor(
                completionGoldenRule,
                {
                    kind: 'skipped',
                    expectedDate: '2027-02-27',
                    calendarAnchorDate: '2026-12-31',
                },
                1,
            ),
        ).toThrow(/calendar anchor/);
    });
});

describe('invalid recurrence inputs', () => {
    it.each([
        { interval: 0 },
        { interval: -1 },
        { interval: 1.5 },
        { interval: NaN },
        { interval: Infinity },
        { interval: Number.MAX_SAFE_INTEGER + 1 },
        { frequency: 'hour' },
        { mode: 'unknown' },
        { dateField: 'due_at' },
        { seriesId: '' },
        { ruleVersionId: ' ' },
        { anchorDate: '2026-02-30' },
        { anchorDate: '1900-02-29' },
        { anchorDate: '0000-01-01' },
        { anchorDate: '2026-2-01' },
        { anchorDate: '2026-01-01T00:00:00Z' },
        { endDate: '2026-01-01' },
        { endDate: 'bad' },
        { timeZone: 'Mars/Olympus' },
        { timeZone: '+02:00' },
        { timeZone: 'EST' },
        { timeZone: '' },
        { unfinishedPolicy: 'unknown' },
        { weekdays: [1] },
        { frequency: 'week', weekdays: [] },
        { frequency: 'week', weekdays: [0] },
        { frequency: 'week', weekdays: [8] },
        { frequency: 'week', weekdays: [1, 1] },
        { frequency: 'week', weekdays: [1.5] },
        { frequency: 'week', weekdays: [1, , 3] },
        { frequency: 'week', anchorDate: '2026-12-01', endDate: '2026-12-01', weekdays: [1] },
    ])('rejects invalid rule %j', (change) => {
        expect(() =>
            getFixedOccurrence({ ...fixedGoldenRule, ...change } as FixedRecurrenceDateRule, 0),
        ).toThrow(RangeError);
    });

    it.each([-1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])(
        'rejects slot index %s',
        (index) => {
            expect(() => getFixedOccurrence(fixedGoldenRule, index)).toThrow(/index/);
        },
    );

    it.each([0, -1, 1.5, Infinity, 1001])('rejects enumeration limit %s', (limit) => {
        expect(() =>
            enumerateFixedOccurrences(fixedGoldenRule, {
                fromDate: '2026-12-01',
                throughDate: '2026-12-31',
                limit,
            }),
        ).toThrow(/limit/);
    });

    it.each([
        '2026-02-30T12:00:00Z',
        '2026-12-01T24:00:00Z',
        '2026-12-01T12:60:00Z',
        '2026-12-01T12:00:60Z',
        '2026-12-01T12:00:00+24:00',
        '2026-12-01T12:00:00',
        'bad',
    ])('rejects timestamp %s', (value) => {
        expect(() => getDateInTimeZone(value, 'UTC')).toThrow(RangeError);
    });

    it('rejects unsupported completion weekdays, invalid ranges and wrong entry points', () => {
        expect(() =>
            getCompletionSuccessor(
                { ...completionGoldenRule, weekdays: [1] } as never,
                { kind: 'completed', completedAt: '2026-12-01T00:00:00Z' },
                1,
            ),
        ).toThrow(/weekdays/);
        expect(() =>
            enumerateFixedOccurrences(fixedGoldenRule, {
                fromDate: '2026-12-02',
                throughDate: '2026-12-01',
                limit: 1,
            }),
        ).toThrow(/window/);
        expect(() => getFixedOccurrence(completionGoldenRule as never, 0)).toThrow(/fixed/);
    });
});
