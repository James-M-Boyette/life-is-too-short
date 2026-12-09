import { CommonModule } from '@angular/common';
import { Component, computed, input, output, signal, viewChild } from '@angular/core';
import {
    IconDots,
    IconPlayerPause,
    IconRepeat,
    IconTrash,
    TablerIconComponent,
} from '@tabler/icons-angular';
import type { MenuItem } from 'primeng/api';
import { ButtonModule } from 'primeng/button';
import { Menu, MenuModule } from 'primeng/menu';

import type { RecurringSeriesManagementRequest } from '@/features/tasks/models/recurring-task-action.model';
import type {
    RecurrenceManagementPage,
    RecurringRuleVersion,
    RecurringSeries,
} from '@/features/tasks/recurrence/recurrence-read.model';

@Component({
    selector: 'app-recurring-series-management',
    standalone: true,
    imports: [CommonModule, ButtonModule, MenuModule, TablerIconComponent],
    templateUrl: './recurring-series-management.component.html',
    styleUrl: './recurring-series-management.component.scss',
})
export class RecurringSeriesManagementComponent {
    readonly page = input.required<RecurrenceManagementPage>();
    readonly previousAvailable = input(false);
    readonly busy = input(false);
    readonly hasPendingOperation = input<((seriesId: string) => boolean) | null>(null);

    readonly actionRequested = output<RecurringSeriesManagementRequest>();
    readonly nextPageRequested = output<void>();
    readonly previousPageRequested = output<void>();

    protected readonly series = computed(() =>
        this.page().series.filter((item) => item.state === 'active' || item.state === 'paused'),
    );
    readonly pageNumber = input(1);

    protected readonly icons = { dots: IconDots, repeat: IconRepeat };
    protected readonly actionsMenu = viewChild<Menu>('actionsMenuRef');
    private readonly selectedSeries = signal<RecurringSeries | null>(null);
    private menuTrigger: HTMLButtonElement | null = null;
    private restoreFocus = true;

    protected readonly menuItems = computed<MenuItem[]>(() => {
        const series = this.selectedSeries();
        if (!series) return [];
        const disabled = this.busy() || this.seriesHasPendingOperation(series.id);
        return [
            { label: 'Repetition', tablerIcon: IconRepeat, disabled: true },
            ...(series.state === 'active'
                ? [
                      {
                          label: 'Edit repetition',
                          tablerIcon: IconRepeat,
                          disabled,
                          command: () => this.emitAction('edit'),
                      },
                      {
                          label: 'Pause repetition',
                          tablerIcon: IconPlayerPause,
                          disabled,
                          command: () => this.emitAction('pause'),
                      },
                  ]
                : [
                      {
                          label: 'Resume repetition',
                          tablerIcon: IconRepeat,
                          disabled,
                          command: () => this.emitAction('resume'),
                      },
                  ]),
            {
                label: 'End repetition',
                tablerIcon: IconTrash,
                disabled,
                command: () => this.emitAction('end'),
            },
        ];
    });

    protected scheduleDescription(series: RecurringSeries): string {
        const rule = this.currentRuleFor(series);
        if (!rule) return 'Schedule details unavailable';
        const unit = rule.frequency + (rule.interval === 1 ? '' : 's');
        const frequency = rule.interval === 1 ? `Every ${unit}` : `Every ${rule.interval} ${unit}`;
        return `${rule.date_field === 'planned_date' ? 'Planned' : 'Due'} · ${frequency}`;
    }

    protected currentRuleFor(series: RecurringSeries): RecurringRuleVersion | null {
        return (
            this.page().currentRuleVersions.find(
                (rule) => rule.id === series.current_rule_id && rule.series_id === series.id,
            ) ?? null
        );
    }

    protected selected(series: RecurringSeries): boolean {
        return this.selectedSeries()?.id === series.id;
    }

    protected seriesHasPendingOperation(seriesId: string): boolean {
        return this.hasPendingOperation()?.(seriesId) === true;
    }

    protected openActions(series: RecurringSeries, event: MouseEvent): void {
        if (this.busy() || this.seriesHasPendingOperation(series.id)) return;
        this.selectedSeries.set(series);
        this.menuTrigger = event.currentTarget as HTMLButtonElement;
        this.restoreFocus = true;
        this.actionsMenu()?.toggle(event);
    }

    protected openActionsWithKeyboard(series: RecurringSeries, event: Event): void {
        event.preventDefault();
        if (this.busy() || this.seriesHasPendingOperation(series.id)) return;
        this.selectedSeries.set(series);
        this.menuTrigger = event.currentTarget as HTMLButtonElement;
        this.restoreFocus = true;
        this.actionsMenu()?.show(event);
    }

    protected onMenuHide(): void {
        if (this.restoreFocus && this.menuTrigger?.isConnected) this.menuTrigger.focus();
        this.selectedSeries.set(null);
        this.menuTrigger = null;
    }

    private emitAction(action: RecurringSeriesManagementRequest['action']): void {
        const series = this.selectedSeries();
        const trigger = this.menuTrigger;
        if (!series || !trigger || this.busy() || this.seriesHasPendingOperation(series.id)) return;
        this.actionRequested.emit({ seriesId: series.id, action, trigger });
    }
}
