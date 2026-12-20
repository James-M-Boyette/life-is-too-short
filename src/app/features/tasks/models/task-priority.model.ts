export interface TaskPriority {
    readonly id: string;
    readonly user_id: string;
    readonly name: string;
    readonly sort_order: number;
    readonly text_color: string;
    readonly background_color: string;
    readonly icon_identifier: string | null;
    readonly is_default: boolean;
    readonly archived_at: string | null;
    readonly created_at: string;
    readonly updated_at: string;
}

export interface TaskPriorityChange {
    readonly task: import('./tasks.model').Task;
    readonly priorityId: string | null;
}
