import { TASK_STATUS, type TaskRow } from './rows';

// The board shape every strategy must produce: one column per status, each
// position-sorted. Making this the common output keeps the strategies
// honestly comparable — a switch isn't done until board-ready columns exist.

export interface BoardColumnSpec {
  key: string;
  label: string;
  status: number;
}

export const BOARD_COLUMNS: readonly BoardColumnSpec[] = [
  { key: 'todo', label: 'Todo', status: TASK_STATUS.todo },
  { key: 'in_progress', label: 'In progress', status: TASK_STATUS.in_progress },
  { key: 'queued', label: 'Queued', status: TASK_STATUS.queued },
  { key: 'done', label: 'Done', status: TASK_STATUS.done },
  { key: 'cancelled', label: 'Cancelled', status: TASK_STATUS.cancelled },
];

export interface BoardColumn extends BoardColumnSpec {
  tasks: TaskRow[];
}

/** Fractional-index ordering: byte order on position, id as tiebreak. */
export function compareTaskPosition(left: TaskRow, right: TaskRow): number {
  if (left.position < right.position) return -1;
  if (left.position > right.position) return 1;
  return left.id - right.id;
}

/** Bucket a matching task set into position-sorted status columns. */
export function bucketIntoColumns(tasks: Iterable<TaskRow>): BoardColumn[] {
  const byStatus = new Map<number, TaskRow[]>(BOARD_COLUMNS.map(column => [column.status, []]));
  for (const task of tasks) {
    byStatus.get(task.status)?.push(task);
  }
  return BOARD_COLUMNS.map(column => ({
    ...column,
    tasks: byStatus.get(column.status)!.sort(compareTaskPosition),
  }));
}
