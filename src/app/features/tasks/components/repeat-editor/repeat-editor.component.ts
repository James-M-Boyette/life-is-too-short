import { CommonModule } from '@angular/common';
import { Component, computed, input, OnInit, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { DialogModule } from 'primeng/dialog';

import type { TaskDateField } from '@/features/tasks/models/task-schedule.model';
import type { Task } from '@/features/tasks/models/tasks.model';
import type {
    IsoWeekday,
    RecurrenceFrequency,
} from '@/features/tasks/recurrence/recurrence-date.model';
import type { RecurringTaskConversionRule } from '@/features/tasks/recurrence/recurrence-conversion.model';

type Preset = 'daily' | 'weekly' | 'monthly' | 'yearly' | 'custom';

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

function isoWeekday(date: string): IsoWeekday {
    const day = new Date(`${date}T00:00:00.000Z`).getUTCDay();
    return (day === 0 ? 7 : day) as IsoWeekday;
}

function isValidDate(date: string): boolean {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
    const parsed = new Date(`${date}T00:00:00.000Z`);
    return Number.isFinite(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === date;
}

@Component({
    selector: 'app-repeat-editor',
    standalone: true,
    imports: [CommonModule, FormsModule, DialogModule],
    templateUrl: './repeat-editor.component.html',
    styleUrl: './repeat-editor.component.scss',
})
export class RepeatEditorComponent implements OnInit {
    readonly task = input.required<Task>();
    readonly today = input.required<string>();
    readonly pending = input(false);
    readonly disabled = input(false);
    readonly error = input<string | null>(null);
    readonly canRetry = input(false);
    readonly visible = input(true);

    readonly save = output<RecurringTaskConversionRule>();
    readonly retry = output<void>();
    readonly cancel = output<void>();

    protected readonly preset = signal<Preset>('daily');
    protected readonly mode = signal<'fixed' | 'after_completion'>('fixed');
    protected readonly frequency = signal<RecurrenceFrequency>('day');
    protected readonly interval = signal(1);
    protected readonly selectedWeekdays = signal<readonly IsoWeekday[]>([]);
    protected readonly field = signal<TaskDateField | null>(null);
    protected readonly startDate = signal('');
    protected readonly endsOnDate = signal(false);
    protected readonly endDate = signal<string | null>(null);
    protected readonly unfinishedPolicy = signal<'replace' | 'keep'>('replace');

    protected readonly weekdayOptions = weekdays;
    protected readonly presetOptions: readonly { readonly id: Preset; readonly label: string }[] = [
        { id: 'daily', label: 'Daily' },
        { id: 'weekly', label: 'Weekly' },
        { id: 'monthly', label: 'Monthly' },
        { id: 'yearly', label: 'Yearly' },
        { id: 'custom', label: 'Custom' },
    ];
    protected readonly hasBothDates = computed(
        () => !!this.task().planned_date && !!this.task().due_date,
    );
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
            !!this.startDate() &&
            this.selectedWeekdays().length > 0 &&
            !this.selectedWeekdays().includes(isoWeekday(this.startDate())),
    );
    protected readonly startDateNotice = computed(() => {
        const date = this.startDate();
        if (!date || !this.field()) return null;
        const existing = this.task()[this.field()!];
        if (existing === date) return null;
        return existing
            ? `Making this recurring will move its ${this.fieldLabel()} date from ${existing} to ${date}. Its other date and task details stay unchanged.`
            : `This task has no ${this.fieldLabel()} date. Making it recurring will set ${date} as its first ${this.fieldLabel()} date.`;
    });
    protected readonly valid = computed(() => {
        const start = this.startDate();
        const end = this.endsOnDate() ? this.endDate() : null;
        return (
            !!this.field() &&
            isValidDate(start) &&
            (!this.endsOnDate() || (!!end && isValidDate(end) && end >= start)) &&
            !this.dateChoiceRequired() &&
            !this.weeklySelectionRequired() &&
            !this.firstDayMustBeSelected() &&
            Number.isSafeInteger(this.interval()) &&
            this.interval() >= 1 &&
            this.interval() <= 2147483647
        );
    });
    protected readonly summary = computed(() => {
        const mode = this.mode() === 'fixed' ? 'Every' : 'After completion, every';
        const interval = this.interval();
        const frequency = this.frequency();
        const unit = interval === 1 ? frequency : `${frequency}s`;
        const week =
            this.frequency() === 'week' && this.mode() === 'fixed'
                ? ` on ${this.selectedWeekdays()
                      .map((day) => weekdays[day - 1].label.slice(0, 3))
                      .join(', ')}`
                : '';
        return `${mode} ${interval === 1 ? '' : interval + ' '}${unit}${week}`;
    });
    protected readonly scheduleBasis = computed(() =>
        this.mode() === 'fixed' ? 'Fixed schedule' : 'Completion-based schedule',
    );
    protected readonly unfinishedSummary = computed(() =>
        this.mode() === 'fixed'
            ? `${this.unfinishedPolicy() === 'replace' ? 'Replace' : 'Keep'} unfinished occurrences`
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
        this.setInitialField();
    }

    protected chooseField(field: TaskDateField): void {
        if (this.blocked()) return;
        this.field.set(field);
        this.startDate.set(this.task()[field] ?? this.today());
        if (this.frequency() === 'week' && this.selectedWeekdays().length === 0) {
            this.selectedWeekdays.set([isoWeekday(this.startDate())]);
        }
    }

    protected choosePreset(preset: Preset): void {
        if (this.blocked()) return;
        this.preset.set(preset);
        if (preset === 'custom') return;
        const frequency: RecurrenceFrequency =
            preset === 'daily'
                ? 'day'
                : preset === 'weekly'
                  ? 'week'
                  : preset === 'monthly'
                    ? 'month'
                    : 'year';
        this.frequency.set(frequency);
        this.interval.set(1);
        if (frequency === 'week' && this.selectedWeekdays().length === 0 && this.startDate()) {
            this.selectedWeekdays.set([isoWeekday(this.startDate())]);
        }
    }

    protected setMode(mode: 'fixed' | 'after_completion'): void {
        if (this.blocked()) return;
        this.mode.set(mode);
        if (mode === 'after_completion') this.preset.set('custom');
        else if (
            this.frequency() === 'week' &&
            this.selectedWeekdays().length === 0 &&
            this.startDate()
        ) {
            this.selectedWeekdays.set([isoWeekday(this.startDate())]);
        }
    }

    protected toggleWeekday(day: IsoWeekday): void {
        if (this.blocked()) return;
        const selected = new Set(this.selectedWeekdays());
        if (selected.has(day)) selected.delete(day);
        else selected.add(day);
        this.selectedWeekdays.set([...selected].sort((a, b) => a - b));
    }

    protected changeStartDate(value: string): void {
        this.startDate.set(value);
    }

    protected changeFrequency(value: RecurrenceFrequency): void {
        this.frequency.set(value);
        this.preset.set('custom');
        if (value === 'week' && this.selectedWeekdays().length === 0 && this.startDate()) {
            this.selectedWeekdays.set([isoWeekday(this.startDate())]);
        }
    }

    protected changeEndEnabled(enabled: boolean): void {
        this.endsOnDate.set(enabled);
        if (enabled && !this.endDate()) this.endDate.set(this.startDate());
        if (!enabled) this.endDate.set(null);
    }

    protected submit(): void {
        if (this.blocked() || !this.valid() || !this.field()) return;
        const shared = {
            frequency: this.frequency(),
            interval: this.interval(),
            anchorDate: this.startDate(),
            endDate: this.endsOnDate() ? this.endDate() : null,
            dateField: this.field()!,
            timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
        };
        if (this.mode() === 'after_completion') {
            this.save.emit({ mode: 'after_completion', ...shared });
        } else {
            this.save.emit({
                mode: 'fixed',
                ...shared,
                ...(this.frequency() === 'week' ? { weekdays: this.selectedWeekdays() } : {}),
                unfinishedPolicy: this.unfinishedPolicy(),
            });
        }
    }

    protected blocked(): boolean {
        return this.pending() || this.disabled();
    }

    protected fieldLabel(): string {
        return this.field() === 'due_date' ? 'Due' : 'Planned';
    }

    private setInitialField(): void {
        const task = this.task();
        if (task.planned_date && task.due_date) {
            this.field.set(null);
            this.startDate.set(this.today());
            return;
        }
        const field = task.planned_date
            ? 'planned_date'
            : task.due_date
              ? 'due_date'
              : 'planned_date';
        this.field.set(field);
        this.startDate.set(task[field] ?? this.today());
    }
}
