import type { Task } from '@/features/tasks/models/tasks.model';
import type { TaskDateField } from '@/features/tasks/models/task-schedule.model';
import type { IsoWeekday, RecurrenceDateSlot, RecurrenceFrequency } from './recurrence-date.model';

export type RecurrenceOutcome = 'pending' | 'completed' | 'missed' | 'skipped';
export type RecurrenceMode = 'fixed' | 'after_completion';
export type RecurringSeriesState = 'active' | 'paused' | 'ended';
export type RecurrencePolicy = 'replace' | 'keep';

export interface PersistedRecurringTaskMetadata {
    readonly recurring_series_id: string;
    readonly recurrence_rule_id: string;
    readonly recurrence_index: number;
    readonly original_scheduled_date: string;
    readonly original_available_at: string;
    readonly original_expires_on: string | null;
    readonly original_expires_at: string | null;
    readonly recurrence_policy: RecurrencePolicy | null;
    readonly keep_outstanding_override: boolean;
    readonly recurrence_outcome: RecurrenceOutcome;
    readonly outcome_effective_at: string | null;
    readonly outcome_recorded_at: string | null;
    readonly recurrence_revision: number;
    /** Nonnull when a completion-based occurrence has already advanced its series. */
    readonly recurrence_advanced_at: string | null;
    readonly recurrence_calendar_anchor_date: string;
    readonly generated_from_task_id: string | null;
}

export type RecurringTask = Task & PersistedRecurringTaskMetadata;

export interface RecurringSeries {
    readonly id: string;
    readonly user_id: string;
    readonly state: RecurringSeriesState;
    readonly mode: RecurrenceMode;
    readonly template_title: string;
    readonly template_description: string | null;
    readonly template_project_id: string | null;
    /** Optional on legacy snapshots until the additive priorities migration is installed. */
    readonly template_priority_id?: string | null;
    readonly current_rule_id: string;
    readonly generation_revision: number;
    readonly last_generated_rule_id: string | null;
    readonly last_generated_index: number | null;
    readonly reconciled_through: string | null;
    readonly advancing_task_id: string | null;
    readonly next_work_at: string | null;
    readonly created_at: string;
    readonly updated_at: string;
}

export interface RecurringRuleVersion {
    readonly id: string;
    readonly user_id: string;
    readonly series_id: string;
    readonly mode: RecurrenceMode;
    readonly version_no: number;
    readonly definition_version: number;
    readonly frequency: RecurrenceFrequency;
    readonly interval: number;
    readonly weekdays: readonly IsoWeekday[] | null;
    readonly anchor_date: string;
    readonly end_date: string | null;
    readonly date_field: TaskDateField;
    readonly timezone: string;
    readonly unfinished_policy: RecurrencePolicy | null;
    readonly calendar_policy: 'clamp';
    readonly generation_from: string;
    readonly generation_until: string | null;
    readonly created_at: string;
}

export interface MaterializedOccurrenceSlot {
    readonly seriesId: string;
    readonly ruleVersionId: string;
    readonly slotIndex: number;
    /** Canonical slot identity; never use a projected slot as a task UUID. */
    readonly slotKey: string;
    readonly taskId: string;
    readonly outcome: RecurrenceOutcome;
    readonly recurrenceAdvancedAt: string | null;
    readonly originalScheduledDate: string;
}

export interface RecurrenceProjectionHorizon {
    readonly fromDate: string;
    readonly throughDate: string;
}

/** A virtual future slot, intentionally not assignable to Task or RecurringTask. */
export interface ProjectedOccurrence extends RecurrenceDateSlot {
    readonly kind: 'projection';
    readonly title: string;
    readonly description: string | null;
    readonly projectId: string | null;
    readonly priorityId?: string | null;
}

export interface ArchivedHistoryPage {
    readonly tasks: readonly RecurringTask[];
    /** True means another page may exist; only an empty page confirms end-of-history. */
    readonly nextCursor: string | null;
    readonly hasMore: boolean;
}

export interface RecurrenceReadConsistency {
    readonly status: 'consistent' | 'unverified' | 'inconsistent';
    readonly reasons: readonly string[];
}

export interface RecurrenceManagementPage {
    readonly series: readonly RecurringSeries[];
    readonly currentRuleVersions: readonly RecurringRuleVersion[];
    readonly pageSize: number;
    readonly hasMore: boolean;
    readonly nextCursor: string | null;
}

export interface RecurrenceReadResourceLimits {
    readonly maxProjectionHorizonDays: number;
    readonly managementPageSizeMax: number;
    readonly maxResponseBytes: number;
    readonly statementTimeoutMs: number;
    readonly workingSetTaskLimit: null;
}

export interface RecurrenceAwareWorkingSet {
    readonly ownerId: string;
    readonly tasks: readonly Task[];
    readonly series: readonly RecurringSeries[];
    readonly rules: readonly RecurringRuleVersion[];
    readonly materializedSlots: readonly MaterializedOccurrenceSlot[];
    readonly projectionHorizon: RecurrenceProjectionHorizon;
    readonly managementPage: RecurrenceManagementPage;
    readonly resourceLimits: RecurrenceReadResourceLimits;
    readonly contractVersion: 1;
    readonly consistency: RecurrenceReadConsistency;
}
