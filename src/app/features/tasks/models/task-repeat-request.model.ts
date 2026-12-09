import type { Task } from './tasks.model';

export interface TaskRepeatRequested {
    readonly task: Task;
    readonly trigger: HTMLButtonElement;
}
