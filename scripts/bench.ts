// Repeated filter-switch benchmark: each doc switched to N times per
// strategy (alternating away to a scratch doc between runs, so every
// measurement is a genuine switch), reporting min/median/max of the total.
// Run with `pnpm bench`.
import { switchFilter } from '../src/harness';
import { STRATEGIES, type StrategyRun } from '../src/strategies';
import type { FilterDoc } from '../src/predicates';
import { indexMode, indexSetupMs, sourceIndexCount } from '../src/world';
import { readModelBuildMs, taskReadModel } from '../src/taskReadModel';

const RUNS = 7;

console.log(`index mode: ${indexMode}${indexMode === 'explicit' ? ` (10 indexes built in ${indexSetupMs.toFixed(1)} ms)` : ''}`);
console.log(`stable read model: ${taskReadModel.size.toLocaleString()} joined rows built once in ${readModelBuildMs.toFixed(1)} ms`);

const DOCS: { name: string; doc: FilterDoc }[] = [
  { name: 'empty (all 20k rows)', doc: { predicates: [] } },
  { name: 'status is todo|in_progress', doc: { predicates: [{ facet: 'status', op: 'is', values: ['todo', 'in_progress'] }] } },
  { name: 'blocked AND not bug', doc: { predicates: [{ facet: 'blocked', op: 'is', values: [true] }, { facet: 'type', op: 'is_not', values: ['bug'] }] } },
  { name: 'assignee null|3 AND cycle none', doc: { predicates: [{ facet: 'assignee', op: 'is', values: [null, 3] }, { facet: 'cycle', op: 'is', values: [null] }] } },
  { name: 'group 2|3 (node join)', doc: { predicates: [{ facet: 'group', op: 'is', values: [2, 3] }] } },
  { name: 'q "boss"', doc: { predicates: [{ facet: 'q', op: 'is', values: ['boss'] }] } },
  {
    name: 'five facets at once',
    doc: {
      predicates: [
        { facet: 'status', op: 'is', values: ['todo', 'in_progress', 'queued'] },
        { facet: 'type', op: 'is_not', values: ['update'] },
        { facet: 'blocked', op: 'is', values: [false] },
        { facet: 'group', op: 'is', values: [1, 2, 3, 4, 5] },
        { facet: 'q', op: 'is', values: ['the'] },
      ],
    },
  },
];

// The doc we switch AWAY to between measured runs, so each measured switch
// tears down a real, differently-shaped live query.
const SCRATCH_DOC: FilterDoc = { predicates: [{ facet: 'type', op: 'is', values: ['bug'] }] };

function stats(samples: number[]): string {
  const sorted = [...samples].sort((left, right) => left - right);
  const median = sorted[Math.floor(sorted.length / 2)]!;
  return `min ${sorted[0]!.toFixed(1)} · med ${median.toFixed(1)} · max ${sorted[sorted.length - 1]!.toFixed(1)} ms`;
}

let seq = 1000;
for (const strategy of STRATEGIES) {
  console.log(`\n── ${strategy.id} ──`);
  let current: StrategyRun | null = null;
  for (const { name, doc } of DOCS) {
    const totals: number[] = [];
    let resultCount = 0;
    for (let run = 0; run < RUNS; run += 1) {
      seq += 1;
      const scratch = await switchFilter(current, strategy, SCRATCH_DOC, seq);
      seq += 1;
      const measured = await switchFilter(scratch.run, strategy, doc, seq);
      current = measured.run;
      totals.push(measured.measurement.totalMs);
      resultCount = measured.measurement.resultCount;
    }
    console.log(`${name.padEnd(34)} ${stats(totals)}  (${resultCount.toLocaleString()} rows)`);
  }
  if (current) await (current as StrategyRun).dispose();
  console.log(`source indexes now: ${sourceIndexCount()}`);
}
