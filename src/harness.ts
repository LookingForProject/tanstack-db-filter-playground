import { summarizeDoc, type FilterDoc } from './predicates';
import type { FilterStrategy, StrategyRun } from './strategies';
import { sourceIndexCount } from './world';

// The measurement harness. A "filter switch" is the full user-visible cost:
// tear down the previous run, construct the new one (for live-query
// strategies the initial scan happens INSIDE construction; for the stable
// view the scan IS construction), confirm readiness, then materialize
// board-ready columns. Each phase is timed separately.

export interface Measurement {
  seq: number;
  strategyId: string;
  summary: string;
  joined: boolean;
  /** Tearing down the previous run. */
  disposeMs: number;
  /** The strategy's build() call — query construction and/or the initial scan. */
  constructMs: number;
  /** await ready(): anything asynchronous left before the machinery reports ready. */
  readyMs: number;
  /** First columns() call — bucketing/sorting where the strategy defers it. */
  columnizeMs: number;
  totalMs: number;
  resultCount: number;
  /** Indexes on the source collections after this switch — auto mode leaks one per compile. */
  sourceIndexes: number;
}

export interface SwitchResult {
  run: StrategyRun;
  measurement: Measurement;
}

export async function switchFilter(
  previous: StrategyRun | null,
  strategy: FilterStrategy,
  doc: FilterDoc,
  seq: number,
): Promise<SwitchResult> {
  const disposeStart = performance.now();
  if (previous) await previous.dispose();
  const disposeEnd = performance.now();

  const constructStart = performance.now();
  const run = strategy.build(doc, seq);
  const constructEnd = performance.now();

  await run.ready();
  const readyEnd = performance.now();

  run.columns();
  const columnizeEnd = performance.now();

  return {
    run,
    measurement: {
      seq,
      strategyId: strategy.id,
      summary: summarizeDoc(doc),
      joined: run.joined,
      disposeMs: disposeEnd - disposeStart,
      constructMs: constructEnd - constructStart,
      readyMs: readyEnd - constructEnd,
      columnizeMs: columnizeEnd - readyEnd,
      totalMs: columnizeEnd - disposeStart,
      resultCount: run.totalCount(),
      sourceIndexes: sourceIndexCount(),
    },
  };
}
