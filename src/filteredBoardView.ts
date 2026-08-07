import { BOARD_COLUMNS, compareTaskPosition, type BoardColumn } from './board';
import { compileDocPredicate, type FilterDoc } from './predicates';
import { taskReadModel, type TaskReadModelRow } from './taskReadModel';
import { collections } from './world';

// The stable-view approach: the TanStack layer is never touched on a filter
// change. The doc compiles to one JS closure, ONE synchronous scan of the
// stable READ MODEL builds the matching set and the per-status sorted
// columns, and afterwards only rows emitted by the read model's change
// stream are re-evaluated.
//
// The read model is this view's single source: because it joins node facts
// onto each row, a node-side change (a task reparented to another group, a
// block flag) arrives here as an updated row through the same stream as a
// task edit — the view needs no knowledge of which table moved.

const groupNodeIdByGroupId = new Map<number, number>(
  [...collections.groups.values()].map(group => [group.id, group.node_id]),
);

function sortedInsert(tasks: TaskReadModelRow[], task: TaskReadModelRow): void {
  let low = 0;
  let high = tasks.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (compareTaskPosition(tasks[middle]!, task) < 0) low = middle + 1;
    else high = middle;
  }
  tasks.splice(low, 0, task);
}

function removeById(tasks: TaskReadModelRow[], taskId: number): boolean {
  const index = tasks.findIndex(candidate => candidate.id === taskId);
  if (index === -1) return false;
  tasks.splice(index, 1);
  return true;
}

export class FilteredBoardView {
  #matches: (row: TaskReadModelRow, groupNodeId: number | null | undefined) => boolean;
  #matching = new Map<number, TaskReadModelRow>();
  #columns: (BoardColumn & { tasks: TaskReadModelRow[] })[];
  #listeners = new Set<() => void>();
  #subscription: { unsubscribe(): void };

  constructor(doc: FilterDoc) {
    this.#matches = compileDocPredicate(doc, groupId => groupNodeIdByGroupId.get(groupId));

    for (const row of taskReadModel.values()) {
      if (this.#matches(row, row.group_node_id)) {
        this.#matching.set(row.id, row);
      }
    }
    this.#columns = BOARD_COLUMNS.map(column => ({ ...column, tasks: [] }));
    for (const row of this.#matching.values()) {
      this.#columnFor(row.status)?.tasks.push(row);
    }
    for (const column of this.#columns) column.tasks.sort(compareTaskPosition);

    // Construction is one synchronous JavaScript turn, so no write can
    // interleave between the scan above and this subscription.
    // `includeInitialState: false` is load-bearing: it marks existing state
    // as seen, so the stream carries deletes for rows the scan already holds
    // instead of silently dropping them.
    this.#subscription = taskReadModel.subscribeChanges(changes => {
      for (const change of changes) this.#applyChange(change.type, change.value);
      for (const listener of this.#listeners) listener();
    }, { includeInitialState: false });
  }

  #columnFor(status: number): (BoardColumn & { tasks: TaskReadModelRow[] }) | undefined {
    return this.#columns.find(column => column.status === status);
  }

  #applyChange(type: 'insert' | 'update' | 'delete', row: TaskReadModelRow): void {
    const previous = this.#matching.get(row.id);
    const matchesNow = type !== 'delete' && this.#matches(row, row.group_node_id);

    if (previous !== undefined) {
      // Remove from the column it currently occupies (status may have moved).
      removeById(this.#columnFor(previous.status)?.tasks ?? [], row.id);
      this.#matching.delete(row.id);
    }
    if (matchesNow) {
      this.#matching.set(row.id, row);
      const column = this.#columnFor(row.status);
      if (column) sortedInsert(column.tasks, row);
    }
  }

  get size(): number {
    return this.#matching.size;
  }

  columns(): BoardColumn[] {
    return this.#columns;
  }

  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  dispose(): void {
    this.#subscription.unsubscribe();
    this.#listeners.clear();
    this.#matching.clear();
  }
}
