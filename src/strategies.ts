import {
  and,
  createLiveQueryCollection,
  eq,
  ilike,
  inArray,
  isNull,
  not,
  or,
  type Collection,
} from '@tanstack/react-db';

import { bucketIntoColumns, BOARD_COLUMNS, type BoardColumn } from './board';
import { FilteredBoardView } from './filteredBoardView';
import {
  compileDocPredicate,
  docNeedsNode,
  searchTermsOf,
  statusCodesOf,
  typeCodesOf,
  type FilterDoc,
  type Predicate,
} from './predicates';
import { REPLICA_STRING_COLLATION, type NodeRow, type TaskRow } from './rows';
import { collections } from './world';

// A filter strategy answers one board-shaped question: given a FilterDoc,
// produce position-sorted status columns of the matching tasks, kept live.
// A switch isn't done until board-ready columns exist, so `columns()` is part
// of the measured contract, not a display detail.

export interface StrategyRun {
  /** Resolves when the underlying machinery reports ready. */
  ready(): Promise<void>;
  /** Board-ready columns. First call may materialize (measured as `columnize`). */
  columns(): BoardColumn[];
  totalCount(): number;
  /** Notify on any live change to the results. Single App subscriber. */
  subscribe(listener: () => void): () => void;
  /** Whether this run joined tasks to nodes (group facet present). */
  joined: boolean;
  dispose(): Promise<void>;
}

export interface FilterStrategy {
  id: string;
  label: string;
  description: string;
  build(doc: FilterDoc, runId: number): StrategyRun;
}

/** A result row: the bare task, or the namespaced join row when nodes joined. */
type ResultRow = TaskRow | { task: TaskRow; node: NodeRow };

const taskOf = (row: ResultRow): TaskRow => ('task' in row ? row.task : row);

/** group id → its node id, for group-containment filters. */
const groupNodeIdByGroupId = new Map<number, number>(
  [...collections.groups.values()].map(group => [group.id, group.node_id]),
);
const groupNodeIdOf = (groupId: number): number | undefined => groupNodeIdByGroupId.get(groupId);

function escapeLikeTerm(term: string): string {
  return term.replace(/[\\%_]/g, match => `\\${match}`);
}

/** AND-combine a list of expressions; the builder's `and` wants two or more. */
function allOf(expressions: unknown[]): unknown {
  if (expressions.length === 1) return expressions[0];
  return (and as (...args: unknown[]) => unknown)(...expressions);
}

function anyOf(expressions: unknown[]): unknown {
  if (expressions.length === 1) return expressions[0];
  return (or as (...args: unknown[]) => unknown)(...expressions);
}

/**
 * One predicate's positive meaning as a query-builder expression over the
 * namespaced refs (`refs.task`, plus `refs.node` when joined).
 */
function facetExpression(
  predicate: Predicate,
  refs: { task: any; node?: any },
): unknown {
  const { facet, values } = predicate;
  const task = refs.task;
  switch (facet) {
    case 'status':
      return inArray(task.status, statusCodesOf(values));
    case 'type':
      return inArray(task.task_type, typeCodesOf(values));
    case 'assignee':
      return anyOf(values.map(value =>
        value === null ? isNull(task.owner_id) : eq(task.owner_id, value)));
    case 'cycle':
      return anyOf(values.map(value =>
        value === null ? isNull(task.cycle_id) : eq(task.cycle_id, value)));
    case 'blocked':
      return anyOf(values
        .filter((value): value is boolean => typeof value === 'boolean')
        .map(value => eq(task.blocked, value)));
    case 'group': {
      const nodeIds = values
        .filter((value): value is number => typeof value === 'number')
        .map(groupNodeIdOf)
        .filter((nodeId): nodeId is number => nodeId !== undefined);
      return inArray(refs.node.parent_id, nodeIds);
    }
    case 'q': {
      const terms = searchTermsOf(values);
      return anyOf(terms.map(term => {
        const titleHit = ilike(task.title, `%${escapeLikeTerm(term.title)}%`);
        return term.displayId === null
          ? titleHit
          : or(titleHit, eq(task.display_id, term.displayId));
      }));
    }
  }
}

function predicateExpression(predicate: Predicate, refs: { task: any; node?: any }): unknown {
  const hit = facetExpression(predicate, refs);
  return predicate.op === 'is' ? hit : not(hit as never);
}

function activePredicates(doc: FilterDoc): Predicate[] {
  return doc.predicates.filter(predicate => predicate.values.length > 0);
}

/** The shared query skeleton: from tasks, join nodes only when the doc needs them. */
function baseQuery(query: any, joined: boolean): any {
  let builder = query.from({ task: collections.tasks });
  if (joined) {
    builder = builder
      .join(
        { node: collections.nodes },
        ({ task, node }: { task: any; node: any }) => eq(node.subject_id, task.id),
        'inner',
      )
      // The join condition must be a single equality, so the subject-type
      // guard rides in a where clause instead.
      .where(({ node }: { node: any }) => eq(node.subject_type, 'Task'));
  }
  return builder;
}

const liveQueryConfig = {
  startSync: true,
  gcTime: Number.POSITIVE_INFINITY,
  defaultStringCollation: REPLICA_STRING_COLLATION,
} as const;

/**
 * Run wrapper for strategies backed by ONE live query holding the whole
 * matching set: columns are bucketed+sorted in JS, cached until the next
 * change batch.
 */
function singleCollectionRun(collection: Collection<any, any, any>, joined: boolean): StrategyRun {
  let cachedColumns: BoardColumn[] | null = null;
  return {
    ready: () => collection.preload(),
    columns: () => {
      cachedColumns ??= bucketIntoColumns(
        [...collection.values()].map(row => taskOf(row as ResultRow)),
      );
      return cachedColumns;
    },
    totalCount: () => collection.size,
    subscribe: listener => {
      const subscription = collection.subscribeChanges(() => {
        cachedColumns = null;
        listener();
      });
      return () => subscription.unsubscribe();
    },
    joined,
    dispose: () => collection.cleanup(),
  };
}

/**
 * Strategy: one new live query per change, predicates as query-builder
 * EXPRESSIONS the optimizer (and explicit indexes) can see into. Columns
 * are a JS bucket+sort over the single result set.
 */
const expressionStrategy: FilterStrategy = {
  id: 'expression',
  label: 'Expression where()',
  description: 'One live query per change; expression predicates; columns bucketed in JS.',
  build(doc, runId) {
    const joined = docNeedsNode(doc);
    const active = activePredicates(doc);
    const collection = createLiveQueryCollection({
      id: `filter-run-${runId}-expression`,
      ...liveQueryConfig,
      query: query => {
        let builder = baseQuery(query, joined);
        if (active.length > 0) {
          builder = builder.where((refs: { task: any; node?: any }) =>
            allOf(active.map(predicate => predicateExpression(predicate, refs))));
        }
        return builder;
      },
    });
    return singleCollectionRun(collection, joined);
  },
};

/**
 * Strategy: one new live query per change, predicates compiled to ONE JS
 * closure applied with `.fn.where` — opaque to the optimizer.
 */
const fnWhereStrategy: FilterStrategy = {
  id: 'fn-where',
  label: 'fn.where(closure)',
  description: 'One live query per change; a compiled JS closure the optimizer cannot inspect.',
  build(doc, runId) {
    const joined = docNeedsNode(doc);
    const matches = compileDocPredicate(doc, groupNodeIdOf);
    const collection = createLiveQueryCollection({
      id: `filter-run-${runId}-fn-where`,
      ...liveQueryConfig,
      query: query => baseQuery(query, joined)
        .fn.where((row: { task: TaskRow; node?: NodeRow }) => matches(row.task, row.node?.parent_id)),
    });
    return singleCollectionRun(collection, joined);
  },
};

/**
 * Strategy: the TanStack-idiomatic board — FIVE live queries per change, one
 * per status column (`doc AND status = column`), each ordered by position in
 * the query itself. The naive first implementation a team would write; it
 * multiplies the rebuild cost by the column count.
 */
const perColumnStrategy: FilterStrategy = {
  id: 'per-column',
  label: '5 queries (one per column)',
  description: 'A live query per status column, orderBy(position) in the query; rebuild ×5 per change.',
  build(doc, runId) {
    const joined = docNeedsNode(doc);
    const active = activePredicates(doc);
    const columnCollections = BOARD_COLUMNS.map(column => createLiveQueryCollection({
      id: `filter-run-${runId}-column-${column.key}`,
      ...liveQueryConfig,
      query: query => baseQuery(query, joined)
        .where((refs: { task: any; node?: any }) => allOf([
          eq(refs.task.status, column.status),
          ...active.map(predicate => predicateExpression(predicate, refs)),
        ]))
        .orderBy((refs: { task: any }) => refs.task.position),
    }));

    return {
      ready: async () => {
        await Promise.all(columnCollections.map(collection => collection.preload()));
      },
      columns: () => BOARD_COLUMNS.map((column, index) => ({
        ...column,
        tasks: [...columnCollections[index]!.values()].map(row => taskOf(row as ResultRow)),
      })),
      totalCount: () => columnCollections.reduce((sum, collection) => sum + collection.size, 0),
      subscribe: listener => {
        const subscriptions = columnCollections.map(collection =>
          collection.subscribeChanges(listener));
        return () => subscriptions.forEach(subscription => subscription.unsubscribe());
      },
      joined,
      dispose: async () => {
        await Promise.all(columnCollections.map(collection => collection.cleanup()));
      },
    };
  },
};

/**
 * Strategy: the stable-view shape. The TanStack layer is never touched — the
 * doc compiles to a closure, one synchronous scan of the stable READ MODEL
 * (`taskReadModel.ts`, tasks ⋈ nodes built once at startup) builds mask +
 * sorted columns, and the read model's change stream maintains them
 * incrementally. See `filteredBoardView.ts`.
 */
const filteredViewStrategy: FilterStrategy = {
  id: 'filtered-view',
  label: 'Stable read model + compiled predicate',
  description: 'No query rebuild: compile a closure, scan the stable joined read model once, maintain columns incrementally.',
  build(doc) {
    const view = new FilteredBoardView(doc);
    return {
      ready: () => Promise.resolve(),
      columns: () => view.columns(),
      totalCount: () => view.size,
      subscribe: listener => view.subscribe(listener),
      joined: false,
      dispose: async () => { view.dispose(); },
    };
  },
};

export const STRATEGIES: readonly FilterStrategy[] = [
  expressionStrategy,
  fnWhereStrategy,
  perColumnStrategy,
  filteredViewStrategy,
];

export function strategyById(id: string): FilterStrategy {
  const strategy = STRATEGIES.find(candidate => candidate.id === id);
  if (!strategy) throw new Error(`unknown strategy: ${id}`);
  return strategy;
}
