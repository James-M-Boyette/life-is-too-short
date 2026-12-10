import { Component, computed, HostListener, input, OnInit, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { IconRepeat, TablerIconComponent } from '@tabler/icons-angular';
import { DatePickerModule } from 'primeng/datepicker';
import { DialogModule } from 'primeng/dialog';
import { SelectModule } from 'primeng/select';

import type { TaskDateField } from '@/features/tasks/models/task-schedule.model';
import type { Task } from '@/features/tasks/models/tasks.model';
import type {
    IsoWeekday,
    RecurrenceFrequency,
} from '@/features/tasks/recurrence/recurrence-date.model';
import type { RecurringTaskConversionRule } from '@/features/tasks/recurrence/recurrence-conversion.model';
import type { RecurringRuleVersion } from '@/features/tasks/recurrence/recurrence-read.model';
import { findNextFixedOccurrence } from '@/features/tasks/recurrence/recurrence-date.util';
import { formatLocalDate, parseLocalDate } from '@/shared/utils/date.util';

const weekdays: readonly {
    readonly value: IsoWeekday;
    readonly label: string;
    readonly short: string;
}[] = [
    { value: 1, label: 'Monday', short: 'M' },
    { value: 2, label: 'Tuesday', short: 'T' },
    { value: 3, label: 'Wednesday', short: 'W' },
    { value: 4, label: 'Thursday', short: 'T' },
    { value: 5, label: 'Friday', short: 'F' },
    { value: 6, label: 'Saturday', short: 'S' },
    { value: 7, label: 'Sunday', short: 'S' },
];

const frequencyLabels: Readonly<Record<RecurrenceFrequency, string>> = {
    day: 'day',
    week: 'week',
    month: 'month',
    year: 'year',
};

function isoWeekday(date: string): IsoWeekday {
    const day = new Date(date + 'T00:00:00.000Z').getUTCDay();
    return (day === 0 ? 7 : day) as IsoWeekday;
}

function isValidDate(date: string): boolean {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
    const parsed = new Date(date + 'T00:00:00.000Z');
    return Number.isFinite(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === date;
}

function humanDate(date: string): string {
    const parsed = parseLocalDate(date);
    return parsed
        ? new Intl.DateTimeFormat(undefined, {
              month: 'long',
              day: 'numeric',
              year: 'numeric',
          }).format(parsed)
        : '';
}

@Component({
    selector: 'app-repeat-editor',
    standalone: true,
    imports: [FormsModule, DatePickerModule, DialogModule, SelectModule, TablerIconComponent],
    templateUrl: './repeat-editor.component.html',
    styleUrl: './repeat-editor.component.scss',
})
export class RepeatEditorComponent implements OnInit {
    readonly task = input<Task | null>(null);
    readonly taskTitle = input('');
    readonly today = input.required<string>();
    readonly pending = input(false);
    readonly disabled = input(false);
    readonly error = input<string | null>(null);
    readonly canRetry = input(false);
    readonly retryOnly = input(false);
    readonly visible = input(true);
    readonly managementMode = input<'convert' | 'revise' | 'resume'>('convert');
    readonly initialRule = input<RecurringRuleVersion | null>(null);
    readonly completionHeadState = input<'available' | 'headless' | 'invalid'>('headless');

    readonly save = output<RecurringTaskConversionRule>();
    readonly retry = output<void>();
    readonly cancel = output<void>();
    readonly managementSave = output<{
        readonly rule: RecurringTaskConversionRule;
        readonly firstOccurrenceDate: string;
        readonly completionHeadAvailable: boolean;
    }>();

    protected readonly mode = signal<'fixed' | 'after_completion'>('fixed');
    protected readonly frequency = signal<RecurrenceFrequency>('day');
    protected readonly interval = signal(1);
    protected readonly selectedWeekdays = signal<readonly IsoWeekday[]>([]);
    private readonly conversionStartBoundary = signal('');
    protected readonly field = signal<TaskDateField | null>(null);
    protected readonly startDate = signal('');
    protected readonly firstOccurrenceDate = signal('');
    protected readonly endsOnDate = signal(false);
    protected readonly endDate = signal<string | null>(null);
    protected readonly unfinishedPolicy = signal<'replace' | 'keep'>('replace');
    protected readonly calendarOverlayOpen = signal(false);

    protected readonly icons = { repeat: IconRepeat };
    protected readonly weekdayOptions = weekdays;
    protected readonly modeOptions = [
        { label: 'Scheduled date', value: 'fixed' },
        { label: 'Completion date', value: 'after_completion' },
    ] as const;
    protected readonly endOptions = [
        { label: 'Never', value: false },
        { label: 'On date', value: true },
    ] as const;
    protected readonly dateFieldOptions = [
        { label: 'Planned', value: 'planned_date' },
        { label: 'Due', value: 'due_date' },
    ] as const;
    protected readonly unfinishedOptions = [
        { label: 'Replace', value: 'replace' },
        { label: 'Keep', value: 'keep' },
    ] as const;
    protected readonly frequencyOptions = computed(() => {
        const plural = this.interval() !== 1;
        return (Object.entries(frequencyLabels) as [RecurrenceFrequency, string][]).map(
            ([value, label]) => ({
                label: plural ? label + 's' : label,
                value,
                description:
                    this.mode() === 'fixed' && value === 'week' ? 'Choose specific weekdays' : null,
            }),
        );
    });
    protected readonly startCalendarDate = computed(() => parseLocalDate(this.startDate()));
    protected readonly eligibleToday = computed(() => {
        const localToday = this.today();
        if (this.managementMode() === 'convert') return localToday;
        const timeZone = this.initialRule()?.timezone;
        if (!timeZone) return localToday;
        const parts = new Intl.DateTimeFormat('en-CA', {
            timeZone,
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
        }).formatToParts(new Date());
        const part = (type: string) => parts.find((item) => item.type === type)?.value ?? '';
        return `${part('year')}-${part('month')}-${part('day')}`;
    });
    protected readonly firstOccurrenceCalendarDate = computed(() =>
        parseLocalDate(this.firstOccurrenceDate()),
    );
    protected readonly endCalendarDate = computed(() =>
        this.endDate() ? parseLocalDate(this.endDate()) : null,
    );
    protected readonly firstOccurrenceAfterEnd = computed(() => {
        const end = this.endsOnDate() ? this.endDate() : null;
        if (!end) return false;
        const occurrenceRequired =
            (this.managementMode() === 'revise' && this.mode() === 'fixed') ||
            (this.managementMode() === 'resume' &&
                (this.mode() === 'fixed' || this.completionHeadState() === 'headless'));
        return occurrenceRequired && this.firstOccurrenceDate() > end;
    });
    protected readonly hasBothDates = computed(() => {
        const task = this.task();
        return !!task?.planned_date && !!task.due_date;
    });
    protected readonly dateChoiceRequired = computed(() => this.hasBothDates() && !this.field());
    protected readonly weeklySelectionRequired = computed(
        () =>
            this.mode() === 'fixed' &&
            this.frequency() === 'week' &&
            this.selectedWeekdays().length === 0,
    );
    protected readonly firstDayMustBeSelected = computed(
        () =>
            this.mode() === 'fixed' &&
            this.frequency() === 'week' &&
            !!(this.managementMode() === 'convert'
                ? this.startDate()
                : this.firstOccurrenceDate()) &&
            this.selectedWeekdays().length > 0 &&
            !this.selectedWeekdays().includes(
                isoWeekday(
                    this.managementMode() === 'convert'
                        ? this.startDate()
                        : this.firstOccurrenceDate(),
                ),
            ),
    );
    protected readonly startDateNotice = computed(() => {
        if (this.managementMode() !== 'convert') return null;
        const date = this.startDate();
        const field = this.field();
        if (!date || !field) return null;
        const existing = this.task()?.[field] ?? null;
        if (existing === date) return null;
        return existing
            ? 'Making this recurring will move its ' +
                  this.fieldLabel() +
                  ' date from ' +
                  humanDate(existing) +
                  ' to ' +
                  humanDate(date) +
                  '. Its other date and task details stay unchanged.'
            : 'This task has no ' +
                  this.fieldLabel() +
                  ' date. Making it recurring will set ' +
                  humanDate(date) +
                  ' as its first ' +
                  this.fieldLabel() +
                  ' date.';
    });
    protected readonly valid = computed(() => {
        const start = this.startDate();
        const occurrence = this.firstOccurrenceDate();
        const firstDateRequired =
            (this.managementMode() === 'revise' && this.mode() === 'fixed') ||
            (this.managementMode() === 'resume' &&
                (this.mode() === 'fixed' || this.completionHeadState() === 'headless'));
        const applicableDate = firstDateRequired ? occurrence : null;
        const end = this.endsOnDate() ? this.endDate() : null;
        return (
            !!this.field() &&
            isValidDate(start) &&
            (!firstDateRequired ||
                (isValidDate(occurrence) &&
                    occurrence >= this.eligibleToday() &&
                    (!end || occurrence <= end))) &&
            (this.managementMode() !== 'revise' ||
                this.mode() !== 'after_completion' ||
                this.completionHeadState() === 'available') &&
            (this.managementMode() !== 'resume' ||
                this.mode() !== 'after_completion' ||
                this.completionHeadState() === 'available' ||
                this.completionHeadState() === 'headless') &&
            (!this.endsOnDate() ||
                (!!end &&
                    isValidDate(end) &&
                    end >= start &&
                    (!applicableDate || end >= applicableDate))) &&
            !this.dateChoiceRequired() &&
            !this.weeklySelectionRequired() &&
            !this.firstDayMustBeSelected() &&
            Number.isSafeInteger(this.interval()) &&
            this.interval() >= 1 &&
            this.interval() <= 2147483647
        );
    });
    protected readonly summary = computed(() => {
        const cadence =
            this.interval() === 1
                ? frequencyLabels[this.frequency()]
                : this.interval() + ' ' + frequencyLabels[this.frequency()] + 's';
        const weekdaysSummary =
            this.frequency() === 'week' && this.mode() === 'fixed'
                ? ' on ' +
                  this.selectedWeekdays()
                      .map((day) => weekdays[day - 1].label.slice(0, 3))
                      .join(', ')
                : '';
        const prefix = this.mode() === 'fixed' ? 'Every ' : 'After completion, every ';
        return prefix + cadence + weekdaysSummary;
    });
    protected readonly summaryDetails = computed(() => {
        const start = humanDate(this.startDate());
        const field = this.field() ? this.fieldLabel() + ' · ' : '';
        const end = this.endsOnDate()
            ? this.endDate()
                ? ' · Ends ' + humanDate(this.endDate()!)
                : ' · Choose an end date'
            : ' · No end date';
        return field + 'Starts ' + start + end;
    });
    protected readonly unfinishedSummary = computed(() =>
        this.mode() === 'fixed'
            ? this.unfinishedPolicy() === 'replace'
                ? 'Replace unfinished occurrences'
                : 'Keep unfinished occurrences'
            : null,
    );
    protected readonly companionDateSummary = computed(() =>
        this.field() === 'planned_date'
            ? 'Future occurrences have no automatic Due date.'
            : this.field() === 'due_date'
              ? 'Future occurrences have no automatic Planned date.'
              : null,
    );

    ngOnInit(): void {
        const rule = this.initialRule();
        if (this.managementMode() !== 'convert' && rule) {
            this.mode.set(rule.mode);
            this.frequency.set(rule.frequency);
            this.interval.set(rule.interval);
            this.selectedWeekdays.set([...(rule.weekdays ?? [])]);
            this.field.set(rule.date_field);
            this.startDate.set(rule.anchor_date);
            this.firstOccurrenceDate.set('');
            this.endsOnDate.set(rule.end_date !== null);
            this.endDate.set(rule.end_date);
            if (rule.unfinished_policy) this.unfinishedPolicy.set(rule.unfinished_policy);
        } else {
            this.setInitialField();
        }
    }

    protected chooseField(field: TaskDateField | null): void {
        if (this.blocked() || !field) return;
        this.field.set(field);
        if (this.managementMode() === 'convert') {
            const boundary = this.task()?.[field] ?? this.today();
            this.conversionStartBoundary.set(boundary);
            this.startDate.set(boundary);
            this.synchronizeConversionWeeklyStart();
        }
        this.ensureWeeklyDefault();
    }

    protected setMode(mode: 'fixed' | 'after_completion'): void {
        if (this.blocked()) return;
        this.mode.set(mode);
        if (this.managementMode() === 'convert') {
            if (mode === 'after_completion') this.startDate.set(this.conversionStartBoundary());
            else this.synchronizeConversionWeeklyStart();
        }
        this.ensureWeeklyDefault();
    }

    protected toggleWeekday(day: IsoWeekday): void {
        if (this.blocked()) return;
        const selected = new Set(this.selectedWeekdays());
        if (selected.has(day)) selected.delete(day);
        else selected.add(day);
        this.selectedWeekdays.set([...selected].sort((a, b) => a - b));
        this.synchronizeConversionWeeklyStart();
    }

    protected changeStartDate(value: Date | null): void {
        const date = value instanceof Date ? (formatLocalDate(value) ?? '') : '';
        this.startDate.set(date);
        if (this.managementMode() !== 'convert') return;

        this.conversionStartBoundary.set(date);
        if (this.mode() === 'fixed' && this.frequency() === 'week' && isValidDate(date)) {
            this.selectedWeekdays.set(
                [...new Set([...this.selectedWeekdays(), isoWeekday(date)])].sort(
                    (left, right) => left - right,
                ),
            );
            this.synchronizeConversionWeeklyStart();
        }
    }

    protected setCalendarOpen(open: boolean): void {
        this.calendarOverlayOpen.set(open);
    }

    @HostListener('window:keydown', ['$event'])
    protected handleEscape(event: KeyboardEvent): void {
        if (event.key !== 'Escape' || this.blocked()) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        if (this.calendarOverlayOpen()) {
            this.calendarOverlayOpen.set(false);
            return;
        }
        this.cancel.emit();
    }

    protected changeFrequency(value: RecurrenceFrequency): void {
        this.frequency.set(value);
        if (this.managementMode() === 'convert' && this.mode() === 'fixed') {
            if (value === 'week') this.synchronizeConversionWeeklyStart();
            else this.startDate.set(this.conversionStartBoundary());
        }
        this.ensureWeeklyDefault();
    }

    protected changeInterval(value: number): void {
        this.interval.set(value);
        this.synchronizeConversionWeeklyStart();
    }

    protected chooseSpecificWeekdays(): void {
        if (this.blocked()) return;
        this.frequency.set('week');
        this.interval.set(1);
        this.selectedWeekdays.set([]);
        this.synchronizeConversionWeeklyStart();
    }

    protected changeEndEnabled(enabled: boolean): void {
        this.endsOnDate.set(enabled);
        if (!enabled) this.endDate.set(null);
    }

    protected changeEndDate(value: Date | null): void {
        this.endDate.set(value instanceof Date ? formatLocalDate(value) : null);
    }

    protected changeFirstOccurrenceDate(value: Date | null): void {
        this.firstOccurrenceDate.set(value instanceof Date ? (formatLocalDate(value) ?? '') : '');
    }

    protected submit(): void {
        if (this.blocked() || !this.valid() || !this.field()) return;
        const shared = {
            frequency: this.frequency(),
            interval: this.interval(),
            anchorDate: this.startDate(),
            endDate: this.endsOnDate() ? this.endDate() : null,
            dateField: this.field()!,
            timeZone:
                this.managementMode() !== 'convert'
                    ? (this.initialRule()?.timezone ?? 'UTC')
                    : Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
        };
        const rule: RecurringTaskConversionRule =
            this.mode() === 'after_completion'
                ? { mode: 'after_completion', ...shared }
                : {
                      mode: 'fixed',
                      ...shared,
                      ...(this.frequency() === 'week' ? { weekdays: this.selectedWeekdays() } : {}),
                      unfinishedPolicy: this.unfinishedPolicy(),
                  };
        if (this.managementMode() === 'convert') {
            this.save.emit(rule);
        } else {
            this.managementSave.emit({
                rule,
                firstOccurrenceDate:
                    this.mode() === 'fixed' ||
                    (this.managementMode() === 'resume' &&
                        this.completionHeadState() === 'headless')
                        ? this.firstOccurrenceDate()
                        : this.startDate(),
                completionHeadAvailable: this.completionHeadState() === 'available',
            });
        }
    }

    protected blocked(): boolean {
        return this.pending() || this.disabled();
    }

    protected editingBlocked(): boolean {
        return this.blocked() || this.retryOnly();
    }

    protected fieldLabel(): string {
        return this.field() === 'due_date' ? 'Due' : 'Planned';
    }

    private ensureWeeklyDefault(): void {
        if (
            this.managementMode() !== 'convert' &&
            this.mode() === 'fixed' &&
            this.frequency() === 'week' &&
            this.selectedWeekdays().length === 0 &&
            this.startDate()
        ) {
            this.selectedWeekdays.set([isoWeekday(this.startDate())]);
        }
    }

    private synchronizeConversionWeeklyStart(): void {
        if (
            this.managementMode() !== 'convert' ||
            this.mode() !== 'fixed' ||
            this.frequency() !== 'week'
        ) {
            return;
        }

        const boundary = this.conversionStartBoundary();
        if (!isValidDate(boundary) || this.selectedWeekdays().length === 0) {
            this.startDate.set(boundary);
            return;
        }

        try {
            const first = findNextFixedOccurrence(
                {
                    mode: 'fixed',
                    seriesId: 'repeat-editor-preview',
                    ruleVersionId: 'repeat-editor-preview',
                    dateField: this.field() ?? 'planned_date',
                    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
                    anchorDate: boundary,
                    frequency: 'week',
                    interval: this.interval(),
                    weekdays: this.selectedWeekdays(),
                    unfinishedPolicy: this.unfinishedPolicy(),
                },
                boundary,
                true,
            );
            this.startDate.set(first?.originalScheduledDate ?? boundary);
        } catch {
            this.startDate.set(boundary);
        }
    }

    private setInitialField(): void {
        const task = this.task();
        if (!task) {
            this.field.set(null);
            this.startDate.set(this.today());
            this.conversionStartBoundary.set(this.today());
            return;
        }
        if (task.planned_date && task.due_date) {
            this.field.set(null);
            this.startDate.set(this.today());
            this.conversionStartBoundary.set(this.today());
            return;
        }
        const field = task.planned_date
            ? 'planned_date'
            : task.due_date
              ? 'due_date'
              : 'planned_date';
        this.field.set(field);
        this.startDate.set(task[field] ?? this.today());
        this.conversionStartBoundary.set(task[field] ?? this.today());
    }
}
