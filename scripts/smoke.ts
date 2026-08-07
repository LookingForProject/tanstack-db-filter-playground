// Headless smoke test: seeds the collections outside React and checks the
// dataset invariants plus collection liveness. Run with `pnpm smoke`.
import { collections, server } from '../src/world';
import { NODE_KIND, TASK_STATUS, type TaskRow } from '../src/rows';
import { GROUP_COUNT, TASK_COUNT } from '../src/seed';

function check(label: string, actual: unknown, expected: unknown) {
  const pass = actual === expected;
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${label}: ${String(actual)}${pass ? '' : ` (expected ${String(expected)})`}`);
  if (!pass) process.exitCode = 1;
}

const tasks = [...collections.tasks.values()];
const nodes = [...collections.nodes.values()];
const edges = [...collections.edges.values()];
const groups = [...collections.groups.values()];

check('task count', tasks.length, TASK_COUNT);
check('group count', groups.length, GROUP_COUNT);
check('node count (groups + tasks)', nodes.length, TASK_COUNT + GROUP_COUNT);
console.log(`ok   edge count: ${edges.length}`);

const taskNodes = nodes.filter(node => node.kind === NODE_KIND.task);
check('every task has a node', taskNodes.length, TASK_COUNT);
check(
  'every task node points at a real task',
  taskNodes.every(node => node.subject_type === 'Task' && collections.tasks.has(String(node.subject_id))),
  true,
);
check(
  'every task node path is [groupNode, selfNode]',
  taskNodes.every(node => node.path.length === 2 && node.path[0] === node.parent_id && node.path[1] === node.id),
  true,
);
check(
  'every edge endpoint is a real node',
  edges.every(edge =>
    collections.nodes.has(String(edge.from_node_id)) && collections.nodes.has(String(edge.to_node_id))),
  true,
);

const blockedTasks = tasks.filter(task => task.blocked);
console.log(`ok   blocked tasks (derived from open depends edges): ${blockedTasks.length}`);
const statusCounts = new Map<number, number>();
for (const task of tasks) statusCounts.set(task.status, (statusCounts.get(task.status) ?? 0) + 1);
console.log(`ok   status distribution: ${[...statusCounts.entries()].sort((a, b) => a[0] - b[0]).map(([status, count]) => `${status}=${count}`).join(' ')}`);

// Liveness: an update pushed through the fake wire must be visible in the
// collection's synced state.
const target = collections.tasks.get('1') as TaskRow;
server.tasks([{ type: 'update', value: { ...target, status: TASK_STATUS.queued, title: 'smoke-updated' } }]);
const after = collections.tasks.get('1') as TaskRow;
check('serverApply update landed (title)', after.title, 'smoke-updated');
check('serverApply update landed (status)', after.status, TASK_STATUS.queued);

// Delete through the wire.
server.edges([{ type: 'delete', value: edges[0]! }]);
check('serverApply delete landed', collections.edges.has(String(edges[0]!.id)), false);

// ── Filter strategies: parity against a hand-rolled reference filter ────────

const { switchFilter } = await import('../src/harness');
const { STRATEGIES } = await import('../src/strategies');
const groupsById = new Map([...collections.groups.values()].map(group => [group.id, group]));

const docs: { name: string; doc: import('../src/predicates').FilterDoc; expected: (task: TaskRow) => boolean }[] = [
  {
    name: 'status is todo|in_progress',
    doc: { predicates: [{ facet: 'status', op: 'is', values: ['todo', 'in_progress'] }] },
    expected: task => task.status === 0 || task.status === 1,
  },
  {
    name: 'blocked is true AND type is not bug',
    doc: {
      predicates: [
        { facet: 'blocked', op: 'is', values: [true] },
        { facet: 'type', op: 'is_not', values: ['bug'] },
      ],
    },
    expected: task => task.blocked && task.task_type !== 1,
  },
  {
    name: 'assignee is unassigned|3 AND cycle is none',
    doc: {
      predicates: [
        { facet: 'assignee', op: 'is', values: [null, 3] },
        { facet: 'cycle', op: 'is', values: [null] },
      ],
    },
    expected: task => (task.owner_id === null || task.owner_id === 3) && task.cycle_id === null,
  },
  {
    name: 'group is 2|3 (via node join)',
    doc: { predicates: [{ facet: 'group', op: 'is', values: [2, 3] }] },
    expected: task => {
      const node = collections.nodes.get(String(200_000 + task.id));
      return node !== undefined && node.parent_id !== null
        && [groupsById.get(2)!.node_id, groupsById.get(3)!.node_id].includes(node.parent_id);
    },
  },
  {
    name: 'q "boss" (title or display id)',
    doc: { predicates: [{ facet: 'q', op: 'is', values: ['boss'] }] },
    expected: task => task.title.toLocaleLowerCase().includes('boss'),
  },
];

const { compareTaskPosition } = await import('../src/board');

let seq = 100;
for (const strategy of STRATEGIES) {
  let previous = null as Awaited<ReturnType<typeof switchFilter>>['run'] | null;
  for (const { name, doc, expected } of docs) {
    seq += 1;
    const { run, measurement } = await switchFilter(previous, strategy, doc, seq);
    previous = run;
    const matching = [...collections.tasks.values()].filter(expected);
    check(`${strategy.id} · ${name}`, measurement.resultCount, matching.length);

    // Board contract: columns partition the matching set by status, each
    // position-sorted.
    const columns = run.columns();
    let columnsOk = true;
    for (const column of columns) {
      const expectedInColumn = matching.filter(task => task.status === column.status).length;
      if (column.tasks.length !== expectedInColumn) columnsOk = false;
      for (let index = 1; index < column.tasks.length; index += 1) {
        if (compareTaskPosition(column.tasks[index - 1]!, column.tasks[index]!) > 0) columnsOk = false;
      }
      if (column.tasks.some(task => task.status !== column.status)) columnsOk = false;
    }
    check(`${strategy.id} · ${name} · columns partitioned+sorted`, columnsOk, true);
    console.log(
      `     dispose ${measurement.disposeMs.toFixed(1)}ms · construct ${measurement.constructMs.toFixed(1)}ms · ready ${measurement.readyMs.toFixed(1)}ms · columnize ${measurement.columnizeMs.toFixed(1)}ms · total ${measurement.totalMs.toFixed(1)}ms`,
    );
  }
  if (previous) await previous.dispose();
}

// Incremental maintenance parity: flip one task's status through the wire
// while a filtered-view run is live; the card must move columns without a
// rebuild.
{
  seq += 1;
  const filteredView = STRATEGIES.find(candidate => candidate.id === 'filtered-view')!;
  const { run } = await switchFilter(null, filteredView, { predicates: [] }, seq);
  const probe = collections.tasks.get('42')!;
  const flippedStatus = probe.status === 0 ? 2 : 0;
  server.tasks([{ type: 'update', value: { ...probe, status: flippedStatus } }]);
  const targetColumn = run.columns().find(column => column.status === flippedStatus)!;
  check(
    'filtered-view · incremental status move lands in target column',
    targetColumn.tasks.some(task => task.id === 42),
    true,
  );
  await run.dispose();
}

// Group-move correctness (the hole the read model closes): reparenting a
// task's NODE through the wire must update a live group-filtered view, even
// though no task row changed.
{
  seq += 1;
  const filteredView = STRATEGIES.find(candidate => candidate.id === 'filtered-view')!;
  const { run } = await switchFilter(
    null,
    filteredView,
    { predicates: [{ facet: 'group', op: 'is', values: [2] }] },
    seq,
  );
  const countBefore = run.totalCount();
  const group2 = [...collections.groups.values()].find(group => group.id === 2)!;
  const outsideNode = [...collections.nodes.values()]
    .find(node => node.subject_type === 'Task' && node.parent_id !== null && node.parent_id !== group2.node_id)!;
  server.nodes([{
    type: 'update',
    value: { ...outsideNode, parent_id: group2.node_id, path: [group2.node_id, outsideNode.id] },
  }]);
  check('filtered-view · node reparent updates a live group filter', run.totalCount(), countBefore + 1);
  await run.dispose();
}

console.log(process.exitCode ? '\nSMOKE FAILED' : '\nsmoke passed');
