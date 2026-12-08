import type {
    CompletionDateEvent,
    CompletionDateSlot,
    CompletionRecurrenceDateRule,
    FixedRecurrenceDateRule,
    IsoWeekday,
    RecurrenceDatePage,
    RecurrenceDateRule,
    RecurrenceDateSlot,
    RecurrenceDateWindow,
} from './recurrence-date.model';

interface CivilDate {
    readonly year: number;
    readonly month: number;
    readonly day: number;
    readonly ordinal: number;
}

interface PreparedRule {
    readonly rule: RecurrenceDateRule;
    readonly anchor: CivilDate;
    readonly weekdays: readonly IsoWeekday[];
}

// These milliseconds encode Gregorian date ordinals in UTC, not elapsed zoned days.
const DAY = 86_400_000;
const MIN_ORDINAL = civilOrdinal(1, 1, 1);
const MAX_ORDINAL = civilOrdinal(9999, 12, 31);
const MAX_SLOT_COUNT = MAX_ORDINAL - MIN_ORDINAL + 1;
export const MAX_RECURRENCE_DATE_PAGE_SIZE = 1000;

/** Canonical natural identity shared by persisted slots and virtual projections. */
export function getRecurrenceSlotKey(
    seriesId: string,
    ruleVersionId: string,
    slotIndex: number,
): string {
    for (const id of [seriesId, ruleVersionId]) {
        if (typeof id !== 'string' || !id.trim()) {
            throw new RangeError('Invalid recurrence identity');
        }
    }
    requireIndex(slotIndex);
    return JSON.stringify([seriesId, ruleVersionId, slotIndex]);
}

export function getFixedOccurrence(
    rule: FixedRecurrenceDateRule,
    slotIndex: number,
): RecurrenceDateSlot | null {
    const prepared = prepare(rule);
    requireFixed(prepared);
    requireIndex(slotIndex);
    return fixedSlot(prepared, slotIndex);
}

/** Find by binary search; a far-future lookup does not enumerate preceding slots. */
export function findNextFixedOccurrence(
    rule: FixedRecurrenceDateRule,
    date: string,
    inclusive = false,
): RecurrenceDateSlot | null {
    const prepared = prepare(rule);
    requireFixed(prepared);
    parseDate(date);
    if (typeof inclusive !== 'boolean') throw new RangeError('Invalid inclusive flag');

    return fixedSlot(prepared, firstIndex(prepared, date, inclusive));
}

export function enumerateFixedOccurrences(
    rule: FixedRecurrenceDateRule,
    window: RecurrenceDateWindow,
): RecurrenceDatePage {
    const prepared = prepare(rule);
    requireFixed(prepared);
    parseDate(window.fromDate);
    parseDate(window.throughDate);
    if (window.fromDate > window.throughDate) throw new RangeError('Invalid date window');
    if (
        !Number.isSafeInteger(window.limit) ||
        window.limit < 1 ||
        window.limit > MAX_RECURRENCE_DATE_PAGE_SIZE
    ) {
        throw new RangeError('Invalid enumeration limit: expected 1–1000');
    }

    let index = firstIndex(prepared, window.fromDate, true);
    const slots: RecurrenceDateSlot[] = [];

    while (slots.length < window.limit) {
        const slot = fixedSlot(prepared, index);
        if (!slot || slot.originalScheduledDate > window.throughDate) break;
        slots.push(slot);
        index++;
    }

    const next = fixedDate(prepared, index);
    const hasMore = next !== null && next <= window.throughDate;
    return Object.freeze({
        slots: Object.freeze(slots),
        nextIndex: hasMore ? index : null,
        hasMore,
    });
}

export function getCompletionSuccessor(
    rule: CompletionRecurrenceDateRule,
    event: CompletionDateEvent,
    successorIndex: number,
): CompletionDateSlot | null {
    prepare(rule);
    if (rule.mode !== 'after_completion') throw new RangeError('Expected completion-based rule');
    requireIndex(successorIndex);

    let base: CivilDate;
    let calendarAnchor: CivilDate;
    if (!event || typeof event !== 'object') throw new RangeError('Invalid completion event');
    if (event.kind === 'completed') {
        base = parseDate(getDateInTimeZone(event.completedAt, rule.timeZone));
        calendarAnchor = base;
    } else if (event.kind === 'skipped') {
        base = parseDate(event.expectedDate);
        calendarAnchor = parseDate(event.calendarAnchorDate);
        if (
            base.ordinal < calendarAnchor.ordinal ||
            (rule.frequency === 'month' &&
                base.day !== Math.min(calendarAnchor.day, daysInMonth(base.year, base.month))) ||
            (rule.frequency === 'year' &&
                (base.month !== calendarAnchor.month ||
                    base.day !== Math.min(calendarAnchor.day, daysInMonth(base.year, base.month))))
        ) {
            throw new RangeError('Expected date does not match its retained calendar anchor');
        }
    } else {
        throw new RangeError('Invalid completion event');
    }

    const date = addPeriods(base, rule, 1, calendarAnchor);
    if (!date || (rule.endDate && date > rule.endDate)) return null;

    // No "today" filter: an overdue skipped successor is still a real obligation.
    return Object.freeze({
        ...makeSlot(rule, successorIndex, date, null),
        calendarAnchorDate: formatDate(
            calendarAnchor.year,
            calendarAnchor.month,
            calendarAnchor.day,
        ),
    });
}

/** Convert an explicit RFC3339 instant to a Gregorian date in the rule's zone. */
export function getDateInTimeZone(instant: string, timeZone: string): string {
    validateTimeZone(timeZone);
    const match =
        /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(Z|[+-](\d{2}):(\d{2}))$/.exec(
            instant,
        );
    if (
        !match ||
        Number(match[2]) > 23 ||
        Number(match[3]) > 59 ||
        Number(match[4]) > 59 ||
        Number(match[6] ?? 0) > 23 ||
        Number(match[7] ?? 0) > 59
    ) {
        throw new RangeError('Invalid completion timestamp: explicit RFC3339 offset required');
    }
    parseDate(match[1]);
    const date = new Date(instant);
    if (!Number.isFinite(date.getTime())) throw new RangeError('Invalid completion timestamp');

    const parts = new Intl.DateTimeFormat('en-US-u-ca-gregory-nu-latn', {
        timeZone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        era: 'short',
    }).formatToParts(date);
    const part = (name: Intl.DateTimeFormatPartTypes) =>
        parts.find((value) => value.type === name)?.value;
    if (part('era') !== 'AD') throw new RangeError('Completion date outside supported years');
    const result = formatDate(Number(part('year')), Number(part('month')), Number(part('day')));
    parseDate(result);
    return result;
}

function prepare(rule: RecurrenceDateRule): PreparedRule {
    if (!rule || typeof rule !== 'object') throw new RangeError('Invalid recurrence rule');
    for (const id of [rule.seriesId, rule.ruleVersionId]) {
        if (typeof id !== 'string' || !id.trim())
            throw new RangeError('Invalid recurrence identity');
    }
    if (rule.dateField !== 'planned_date' && rule.dateField !== 'due_date') {
        throw new RangeError('Invalid recurrence date field');
    }
    if (!['day', 'week', 'month', 'year'].includes(rule.frequency)) {
        throw new RangeError('Invalid recurrence frequency');
    }
    if (!Number.isSafeInteger(rule.interval) || rule.interval <= 0) {
        throw new RangeError('Invalid recurrence interval: positive safe integer required');
    }
    const anchor = parseDate(rule.anchorDate);
    if (rule.endDate !== undefined && rule.endDate !== null) {
        parseDate(rule.endDate);
        if (rule.endDate < rule.anchorDate) throw new RangeError('End date precedes anchor date');
    }
    validateTimeZone(rule.timeZone);

    if (rule.mode === 'after_completion') {
        if (rule.weekdays !== undefined || rule.unfinishedPolicy !== undefined) {
            throw new RangeError(
                'Completion-based rules do not accept weekdays or rollover policy',
            );
        }
        return { rule, anchor, weekdays: [] };
    }
    if (rule.mode !== 'fixed' || !['replace', 'keep'].includes(rule.unfinishedPolicy)) {
        throw new RangeError('Invalid recurrence mode or unfinished policy');
    }
    if (rule.weekdays !== undefined && rule.frequency !== 'week') {
        throw new RangeError('Selected weekdays require fixed weekly recurrence');
    }
    const weekdays = rule.weekdays ?? [isoWeekday(anchor.ordinal)];
    if (
        !Array.isArray(weekdays) ||
        !weekdays.length ||
        Array.from(weekdays).some((day) => !Number.isInteger(day) || day < 1 || day > 7) ||
        new Set(weekdays).size !== weekdays.length
    ) {
        throw new RangeError('Invalid weekdays: unique ISO weekdays 1–7 required');
    }
    const prepared = { rule, anchor, weekdays: [...weekdays].sort((a, b) => a - b) };
    if (fixedDate(prepared, 0) === null)
        throw new RangeError('Schedule contains no supported date');
    return prepared;
}

function fixedDate(prepared: PreparedRule, index: number): string | null {
    const { rule, anchor, weekdays } = prepared;
    if (index >= MAX_SLOT_COUNT) return null;
    let date: string | null;

    if (rule.frequency === 'week') {
        const monday = anchor.ordinal - isoWeekday(anchor.ordinal) + 1;
        const firstWeek = weekdays.filter((day) => monday + day - 1 >= anchor.ordinal);
        if (index < firstWeek.length) {
            date = dateFromOrdinal(monday + firstWeek[index] - 1);
        } else {
            const remaining = index - firstWeek.length;
            const cycle = Math.floor(remaining / weekdays.length) + 1;
            const day = weekdays[remaining % weekdays.length];
            if (rule.interval > (MAX_ORDINAL - monday - day + 1) / 7 / cycle) return null;
            date = dateFromOrdinal(monday + cycle * rule.interval * 7 + day - 1);
        }
    } else {
        date = addPeriods(anchor, rule, index, anchor);
    }
    return date && (!rule.endDate || date <= rule.endDate) ? date : null;
}

function fixedSlot(prepared: PreparedRule, index: number): RecurrenceDateSlot | null {
    const date = fixedDate(prepared, index);
    if (!date) return null;
    const expiry =
        prepared.rule.mode === 'fixed' && prepared.rule.unfinishedPolicy === 'replace'
            ? fixedDate(prepared, index + 1)
            : null;
    return makeSlot(prepared.rule, index, date, expiry);
}

function makeSlot(
    rule: RecurrenceDateRule,
    slotIndex: number,
    date: string,
    expiry: string | null,
): RecurrenceDateSlot {
    const boundary = (value: string) => Object.freeze({ date: value, timeZone: rule.timeZone });
    return Object.freeze({
        seriesId: rule.seriesId,
        ruleVersionId: rule.ruleVersionId,
        slotIndex,
        slotKey: getRecurrenceSlotKey(rule.seriesId, rule.ruleVersionId, slotIndex),
        dateField: rule.dateField,
        originalScheduledDate: date,
        availableOn: boundary(date),
        expiresOn: expiry ? boundary(expiry) : null,
    });
}

function firstIndex(prepared: PreparedRule, date: string, inclusive: boolean): number {
    let low = 0;
    let high = MAX_SLOT_COUNT;
    while (low < high) {
        const middle = Math.floor((low + high) / 2);
        const candidate = fixedDate(prepared, middle);
        if (candidate === null || candidate > date || (inclusive && candidate === date)) {
            high = middle;
        } else {
            low = middle + 1;
        }
    }
    return low;
}

function addPeriods(
    base: CivilDate,
    rule: RecurrenceDateRule,
    count: number,
    calendarAnchor: CivilDate,
): string | null {
    if (rule.frequency === 'day' || rule.frequency === 'week') {
        const days = rule.frequency === 'week' ? 7 : 1;
        if (count && rule.interval > (MAX_ORDINAL - base.ordinal) / days / count) return null;
        return dateFromOrdinal(base.ordinal + count * rule.interval * days);
    }

    const remaining =
        rule.frequency === 'month' ? (9999 - base.year) * 12 + 12 - base.month : 9999 - base.year;
    if (count && rule.interval > remaining / count) return null;
    const offset = count * rule.interval;
    const monthIndex = base.year * 12 + base.month - 1 + offset;
    const year = rule.frequency === 'month' ? Math.floor(monthIndex / 12) : base.year + offset;
    const month = rule.frequency === 'month' ? (monthIndex % 12) + 1 : calendarAnchor.month;
    return formatDate(year, month, Math.min(calendarAnchor.day, daysInMonth(year, month)));
}

function parseDate(value: string): CivilDate {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
        throw new RangeError('Invalid calendar date: expected YYYY-MM-DD');
    }
    const [year, month, day] = value.split('-').map(Number);
    if (year < 1 || month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) {
        throw new RangeError('Invalid calendar date');
    }
    return { year, month, day, ordinal: civilOrdinal(year, month, day) };
}

function civilOrdinal(year: number, month: number, day: number): number {
    const date = new Date(0);
    date.setUTCFullYear(year, month - 1, day);
    date.setUTCHours(0, 0, 0, 0);
    return date.getTime() / DAY;
}

function dateFromOrdinal(ordinal: number): string | null {
    if (ordinal < MIN_ORDINAL || ordinal > MAX_ORDINAL) return null;
    return new Date(ordinal * DAY).toISOString().slice(0, 10);
}

function formatDate(year: number, month: number, day: number): string {
    return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function daysInMonth(year: number, month: number): number {
    const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
    return [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
}

function isoWeekday(ordinal: number): IsoWeekday {
    return (new Date(ordinal * DAY).getUTCDay() || 7) as IsoWeekday;
}

function validateTimeZone(timeZone: string): void {
    if (
        typeof timeZone !== 'string' ||
        !/^(UTC|[A-Za-z0-9_+.-]+(?:\/[A-Za-z0-9_+.-]+)+)$/.test(timeZone)
    ) {
        throw new RangeError('Invalid IANA timezone identifier');
    }
    try {
        new Intl.DateTimeFormat('en-US', { timeZone });
    } catch {
        throw new RangeError('Invalid IANA timezone identifier');
    }
}

function requireIndex(index: number): void {
    if (!Number.isSafeInteger(index) || index < 0) throw new RangeError('Invalid slot index');
}

function requireFixed(prepared: PreparedRule): void {
    if (prepared.rule.mode !== 'fixed') throw new RangeError('Expected fixed recurrence rule');
}
