import type {
    CompletionDateEvent,
    CompletionRecurrenceDateRule,
    FixedRecurrenceDateRule,
} from './recurrence-date.model';

export const fixedGoldenRule: FixedRecurrenceDateRule = {
    seriesId: 'series-a',
    ruleVersionId: 'rule-1',
    mode: 'fixed',
    frequency: 'day',
    interval: 1,
    anchorDate: '2026-12-01',
    timeZone: 'America/New_York',
    dateField: 'planned_date',
    unfinishedPolicy: 'replace',
};

interface FixedGoldenCase {
    name: string;
    rule: FixedRecurrenceDateRule;
    index: number;
    date: string | null;
    expiry: string | null;
}

export const fixedGoldenCases: readonly FixedGoldenCase[] = [
    {
        name: 'daily first',
        rule: fixedGoldenRule,
        index: 0,
        date: '2026-12-01',
        expiry: '2026-12-02',
    },
    {
        name: 'every three days',
        rule: { ...fixedGoldenRule, interval: 3 },
        index: 2,
        date: '2026-12-07',
        expiry: '2026-12-10',
    },
    {
        name: 'weekly default weekday',
        rule: { ...fixedGoldenRule, frequency: 'week', interval: 2 },
        index: 1,
        date: '2026-12-15',
        expiry: '2026-12-29',
    },
    {
        name: 'multiple weekdays',
        rule: {
            ...fixedGoldenRule,
            anchorDate: '2026-11-02',
            frequency: 'week',
            weekdays: [1, 3, 5],
        },
        index: 3,
        date: '2026-11-09',
        expiry: '2026-11-11',
    },
    {
        name: 'alternate weeks',
        rule: {
            ...fixedGoldenRule,
            anchorDate: '2026-11-02',
            frequency: 'week',
            interval: 2,
            weekdays: [1, 3],
        },
        index: 2,
        date: '2026-11-16',
        expiry: '2026-11-18',
    },
    {
        name: 'partial anchor week',
        rule: {
            ...fixedGoldenRule,
            anchorDate: '2026-11-04',
            frequency: 'week',
            weekdays: [1, 3, 5],
        },
        index: 2,
        date: '2026-11-09',
        expiry: '2026-11-11',
    },
    {
        name: 'anchor before next eligible week',
        rule: {
            ...fixedGoldenRule,
            anchorDate: '2026-11-07',
            frequency: 'week',
            interval: 2,
            weekdays: [1, 3],
        },
        index: 0,
        date: '2026-11-16',
        expiry: '2026-11-18',
    },
    {
        name: 'January 29 clamp',
        rule: { ...fixedGoldenRule, anchorDate: '2025-01-29', frequency: 'month' },
        index: 1,
        date: '2025-02-28',
        expiry: '2025-03-29',
    },
    {
        name: 'January 30 clamp',
        rule: { ...fixedGoldenRule, anchorDate: '2025-01-30', frequency: 'month' },
        index: 1,
        date: '2025-02-28',
        expiry: '2025-03-30',
    },
    {
        name: 'January 31 clamp',
        rule: { ...fixedGoldenRule, anchorDate: '2025-01-31', frequency: 'month' },
        index: 1,
        date: '2025-02-28',
        expiry: '2025-03-31',
    },
    {
        name: 'restore original month anchor',
        rule: { ...fixedGoldenRule, anchorDate: '2025-01-31', frequency: 'month' },
        index: 2,
        date: '2025-03-31',
        expiry: '2025-04-30',
    },
    {
        name: 'multi-month interval',
        rule: { ...fixedGoldenRule, anchorDate: '2026-08-31', frequency: 'month', interval: 6 },
        index: 1,
        date: '2027-02-28',
        expiry: '2027-08-31',
    },
    {
        name: 'leap day clamp',
        rule: { ...fixedGoldenRule, anchorDate: '2024-02-29', frequency: 'year' },
        index: 1,
        date: '2025-02-28',
        expiry: '2026-02-28',
    },
    {
        name: 'leap day restored',
        rule: { ...fixedGoldenRule, anchorDate: '2024-02-29', frequency: 'year' },
        index: 4,
        date: '2028-02-29',
        expiry: '2029-02-28',
    },
    {
        name: 'century is not leap',
        rule: { ...fixedGoldenRule, anchorDate: '2000-02-29', frequency: 'year', interval: 100 },
        index: 1,
        date: '2100-02-28',
        expiry: '2200-02-28',
    },
    {
        name: 'inclusive final date',
        rule: { ...fixedGoldenRule, endDate: '2026-12-02' },
        index: 1,
        date: '2026-12-02',
        expiry: null,
    },
    {
        name: 'after final date',
        rule: { ...fixedGoldenRule, endDate: '2026-12-02' },
        index: 2,
        date: null,
        expiry: null,
    },
    {
        name: 'Keep has no expiration',
        rule: { ...fixedGoldenRule, unfinishedPolicy: 'keep' },
        index: 0,
        date: '2026-12-01',
        expiry: null,
    },
    {
        name: 'spring DST calendar day',
        rule: { ...fixedGoldenRule, anchorDate: '2026-03-08' },
        index: 0,
        date: '2026-03-08',
        expiry: '2026-03-09',
    },
    {
        name: 'fall DST calendar day',
        rule: { ...fixedGoldenRule, anchorDate: '2026-11-01' },
        index: 0,
        date: '2026-11-01',
        expiry: '2026-11-02',
    },
    {
        name: 'years below 100',
        rule: { ...fixedGoldenRule, anchorDate: '0042-01-01', timeZone: 'UTC' },
        index: 1,
        date: '0042-01-02',
        expiry: '0042-01-03',
    },
    {
        name: 'supported final date',
        rule: { ...fixedGoldenRule, anchorDate: '9999-12-31' },
        index: 0,
        date: '9999-12-31',
        expiry: null,
    },
];

export const completionGoldenRule: CompletionRecurrenceDateRule = {
    seriesId: 'series-a',
    ruleVersionId: 'rule-completion',
    mode: 'after_completion',
    frequency: 'month',
    interval: 1,
    anchorDate: '2026-12-20',
    timeZone: 'America/New_York',
    dateField: 'due_date',
};

interface CompletionGoldenCase {
    name: string;
    rule: CompletionRecurrenceDateRule;
    event: CompletionDateEvent;
    date: string | null;
    calendarAnchor: string;
}

export const completionGoldenCases: readonly CompletionGoldenCase[] = [
    {
        name: 'early completion',
        rule: completionGoldenRule,
        event: { kind: 'completed', completedAt: '2026-12-10T17:00:00Z' },
        date: '2027-01-10',
        calendarAnchor: '2026-12-10',
    },
    {
        name: 'late completion',
        rule: completionGoldenRule,
        event: { kind: 'completed', completedAt: '2026-12-27T17:00:00Z' },
        date: '2027-01-27',
        calendarAnchor: '2026-12-27',
    },
    {
        name: 'completion near UTC midnight',
        rule: { ...completionGoldenRule, frequency: 'day' },
        event: { kind: 'completed', completedAt: '2026-12-11T02:00:00Z' },
        date: '2026-12-11',
        calendarAnchor: '2026-12-10',
    },
    {
        name: 'every two weeks after completion',
        rule: { ...completionGoldenRule, frequency: 'week', interval: 2 },
        event: { kind: 'completed', completedAt: '2026-12-10T17:00:00Z' },
        date: '2026-12-24',
        calendarAnchor: '2026-12-10',
    },
    {
        name: 'skip uses expected date',
        rule: { ...completionGoldenRule, anchorDate: '2026-12-01' },
        event: { kind: 'skipped', expectedDate: '2026-12-01', calendarAnchorDate: '2026-12-01' },
        date: '2027-01-01',
        calendarAnchor: '2026-12-01',
    },
    {
        name: 'skip retains month anchor',
        rule: { ...completionGoldenRule, anchorDate: '2025-01-31' },
        event: { kind: 'skipped', expectedDate: '2025-02-28', calendarAnchorDate: '2025-01-31' },
        date: '2025-03-31',
        calendarAnchor: '2025-01-31',
    },
    {
        name: 'skip retains leap anchor',
        rule: { ...completionGoldenRule, anchorDate: '2024-02-29', frequency: 'year' },
        event: { kind: 'skipped', expectedDate: '2027-02-28', calendarAnchorDate: '2024-02-29' },
        date: '2028-02-29',
        calendarAnchor: '2024-02-29',
    },
    {
        name: 'overdue skipped successor retained',
        rule: { ...completionGoldenRule, anchorDate: '2020-01-01', frequency: 'day' },
        event: { kind: 'skipped', expectedDate: '2020-01-02', calendarAnchorDate: '2020-01-01' },
        date: '2020-01-03',
        calendarAnchor: '2020-01-01',
    },
    {
        name: 'completion at DST transition',
        rule: { ...completionGoldenRule, frequency: 'day' },
        event: { kind: 'completed', completedAt: '2026-03-09T03:30:00Z' },
        date: '2026-03-09',
        calendarAnchor: '2026-03-08',
    },
    {
        name: 'completion reaches inclusive end',
        rule: { ...completionGoldenRule, endDate: '2027-01-10' },
        event: { kind: 'completed', completedAt: '2026-12-10T17:00:00Z' },
        date: '2027-01-10',
        calendarAnchor: '2026-12-10',
    },
    {
        name: 'completion beyond end',
        rule: { ...completionGoldenRule, endDate: '2027-01-09' },
        event: { kind: 'completed', completedAt: '2026-12-10T17:00:00Z' },
        date: null,
        calendarAnchor: '2026-12-10',
    },
];

export const timezoneGoldenCases = [
    { instant: '2026-12-03T02:00:00Z', timeZone: 'America/New_York', date: '2026-12-02' },
    { instant: '2026-12-03T18:20:00Z', timeZone: 'Asia/Kathmandu', date: '2026-12-04' },
    { instant: '2026-12-03T10:20:00Z', timeZone: 'Pacific/Chatham', date: '2026-12-04' },
    { instant: '2026-11-01T01:30:00-04:00', timeZone: 'America/New_York', date: '2026-11-01' },
    { instant: '2026-11-01T01:30:00-05:00', timeZone: 'America/New_York', date: '2026-11-01' },
    { instant: '2026-12-03T10:00:00Z', timeZone: 'Etc/GMT+12', date: '2026-12-02' },
] as const;

// PostgreSQL-only inverse conversion contract, not a JS local-midnight algorithm.
export const boundaryGoldenCases = [
    {
        date: '2026-03-08',
        timeZone: 'America/New_York',
        instant: '2026-03-08T05:00:00.000Z',
        resolvedDate: '2026-03-08',
    },
    {
        date: '2026-03-09',
        timeZone: 'America/New_York',
        instant: '2026-03-09T04:00:00.000Z',
        resolvedDate: '2026-03-09',
    },
    {
        date: '2026-11-01',
        timeZone: 'America/New_York',
        instant: '2026-11-01T04:00:00.000Z',
        resolvedDate: '2026-11-01',
    },
    {
        date: '2026-11-02',
        timeZone: 'America/New_York',
        instant: '2026-11-02T05:00:00.000Z',
        resolvedDate: '2026-11-02',
    },
    {
        date: '2018-11-04',
        timeZone: 'America/Sao_Paulo',
        instant: '2018-11-04T03:00:00.000Z',
        resolvedDate: '2018-11-04',
    },
    {
        date: '2026-11-01',
        timeZone: 'America/Havana',
        instant: '2026-11-01T05:00:00.000Z',
        resolvedDate: '2026-11-01',
    },
    {
        date: '2011-12-30',
        timeZone: 'Pacific/Apia',
        instant: '2011-12-30T10:00:00.000Z',
        resolvedDate: '2011-12-31',
    },
] as const;
