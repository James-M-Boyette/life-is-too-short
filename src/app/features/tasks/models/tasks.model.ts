// What state(s) can a task have?
export type TaskStatus = 'todo' | 'in_progress' | 'waiting' | 'deferred' | 'cancelled' | 'done';

// What makes-up a "Task"?
export type Task = {
    id: string;
    user_id: string;
    project_id: string | null;

    title: string;
    is_done: boolean;
    completed_at: string | null;
    description: string | null;

    /** Optional until the additive priority migration is installed on the target database. */
    priority_id?: string | null;
    /** True only for a recurring occurrence explicitly assigned a local priority. */
    priority_overridden?: boolean;

    planned_date: string | null;
    due_date: string | null;
    due_at: string | null;

    project_position: number | null;
    planned_position: number | null;

    status: TaskStatus;

    created_at: string;
    updated_at: string;
};
