import { useEffect, useRef, useState } from 'react';

import type { BoardColumn } from './board';
import { FilterPanel } from './FilterPanel';
import { switchFilter, type Measurement } from './harness';
import { EMPTY_FILTER, type FilterDoc } from './predicates';
import { TASK_STATUS, TASK_STATUS_LABEL, type TaskRow } from './rows';
import { STRATEGIES, strategyById, type StrategyRun } from './strategies';
import { readModelBuildMs, taskReadModel } from './taskReadModel';
import {
  collectionBuildMs,
  collections,
  indexMode,
  indexSetupMs,
  seedGenerationMs,
  server,
  sourceIndexCount,
  type IndexMode,
} from './world';

const HISTORY_LIMIT = 40;
const CARDS_PER_COLUMN = 20;

export default function App() {
  const [strategyId, setStrategyId] = useState(STRATEGIES[0]!.id);
  const [doc, setDoc] = useState<FilterDoc>(EMPTY_FILTER);
  const [measurements, setMeasurements] = useState<Measurement[]>([]);
  const [run, setRun] = useState<StrategyRun | null>(null);

  // Filter switches are serialized through this chain: a rapid burst of
  // changes still tears down and rebuilds one run at a time, so each
  // measurement covers exactly one switch.
  const chainRef = useRef<Promise<StrategyRun | null>>(Promise.resolve(null));
  const seqRef = useRef(0);

  useEffect(() => {
    const seq = (seqRef.current += 1);
    chainRef.current = chainRef.current.then(async previous => {
      const { run: nextRun, measurement } = await switchFilter(
        previous,
        strategyById(strategyId),
        doc,
        seq,
      );
      setRun(nextRun);
      setMeasurements(existing => [measurement, ...existing].slice(0, HISTORY_LIMIT));
      return nextRun;
    });
  }, [strategyId, doc]);

  return (
    <main className="app">
      <h1>tanstack-db filter playground</h1>
      <p className="dataset-line">
        {collections.tasks.size.toLocaleString()} tasks · {collections.nodes.size.toLocaleString()} nodes ·{' '}
        {collections.edges.size.toLocaleString()} edges · {collections.groups.size.toLocaleString()} groups ·
        seeded in {seedGenerationMs.toFixed(0)} ms, synced in {collectionBuildMs.toFixed(0)} ms ·
        read model ({taskReadModel.size.toLocaleString()} joined rows) built once in {readModelBuildMs.toFixed(0)} ms
      </p>
      <IndexModeBanner />

      <section>
        <h2>Strategy</h2>
        <div className="strategy-picker">
          {STRATEGIES.map(strategy => (
            <label key={strategy.id} className={strategy.id === strategyId ? 'strategy-on' : ''}>
              <input
                type="radio"
                name="strategy"
                checked={strategy.id === strategyId}
                onChange={() => setStrategyId(strategy.id)}
              />
              <strong>{strategy.label}</strong>
              <span>{strategy.description}</span>
            </label>
          ))}
        </div>
      </section>

      <section>
        <h2>Filters</h2>
        <FilterPanel doc={doc} onChange={setDoc} />
      </section>

      <MeasurementLog measurements={measurements} />
      <Board run={run} />
    </main>
  );
}

const INDEX_MODES: { mode: IndexMode; label: string }[] = [
  { mode: 'off', label: 'off — no indexes (baseline)' },
  { mode: 'auto', label: "auto — the library's autoIndex: 'eager'" },
  { mode: 'explicit', label: 'explicit — hand-built with collation-aware compare options' },
];

// Index mode is a property of the source collections, so switching modes
// reloads the page with a query param and rebuilds the world from scratch.
function IndexModeBanner() {
  return (
    <p className="index-mode-line">
      indexes: {INDEX_MODES.map(({ mode, label }, position) => (
        <span key={mode}>
          {position > 0 && ' · '}
          {mode === indexMode
            ? <strong title={label}>{mode}</strong>
            : <a href={`?indexes=${mode}`} title={label}>{mode}</a>}
        </span>
      ))}
      {indexMode === 'explicit' && <> — 10 indexes built in {indexSetupMs.toFixed(1)} ms</>}
      {indexMode === 'auto' && <> — sources currently carry {sourceIndexCount()} indexes</>}
    </p>
  );
}

function MeasurementLog(props: { measurements: Measurement[] }) {
  const latest = props.measurements[0];
  return (
    <section>
      <h2>Filter-switch cost</h2>
      {latest && (
        <p className="latest-measurement">
          last switch: <strong>{latest.totalMs.toFixed(1)} ms</strong>{' '}
          (dispose {latest.disposeMs.toFixed(1)} + construct {latest.constructMs.toFixed(1)} + ready{' '}
          {latest.readyMs.toFixed(1)} + columnize {latest.columnizeMs.toFixed(1)}) →{' '}
          {latest.resultCount.toLocaleString()} tasks
        </p>
      )}
      <div className="log-scroll">
        <table className="log-table">
          <thead>
            <tr>
              <th>#</th><th>strategy</th><th>filter</th><th>join</th>
              <th>dispose</th><th>construct</th><th>ready</th><th>columnize</th>
              <th>total</th><th>rows</th><th>src idx</th>
            </tr>
          </thead>
          <tbody>
            {props.measurements.map(measurement => (
              <tr key={measurement.seq}>
                <td>{measurement.seq}</td>
                <td>{measurement.strategyId}</td>
                <td className="filter-summary">{measurement.summary}</td>
                <td>{measurement.joined ? 'nodes' : ''}</td>
                <td>{measurement.disposeMs.toFixed(1)}</td>
                <td>{measurement.constructMs.toFixed(1)}</td>
                <td>{measurement.readyMs.toFixed(1)}</td>
                <td>{measurement.columnizeMs.toFixed(1)}</td>
                <td><strong>{measurement.totalMs.toFixed(1)}</strong></td>
                <td>{measurement.resultCount.toLocaleString()}</td>
                <td>{measurement.sourceIndexes}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function useBoardColumns(run: StrategyRun | null): { columns: BoardColumn[]; total: number } {
  const [state, setState] = useState<{ columns: BoardColumn[]; total: number }>({ columns: [], total: 0 });

  useEffect(() => {
    if (!run) {
      setState({ columns: [], total: 0 });
      return;
    }
    const read = () => setState({
      // Shallow-copy so React sees a new reference even when a strategy
      // mutates its column arrays in place.
      columns: run.columns().map(column => ({ ...column, tasks: [...column.tasks] })),
      total: run.totalCount(),
    });
    read();
    return run.subscribe(read);
  }, [run]);

  return state;
}

function Board(props: { run: StrategyRun | null }) {
  const { columns, total } = useBoardColumns(props.run);
  const [lastMutation, setLastMutation] = useState<string | null>(null);

  // Not a filter switch: pushes an update through the fake wire into the
  // EXISTING run, to see incremental maintenance move a card between columns.
  const mutateRandomTask = () => {
    const taskId = 1 + Math.floor(Math.random() * collections.tasks.size);
    const row = collections.tasks.get(String(taskId));
    if (!row) return;
    const nextStatus = row.status === TASK_STATUS.done ? TASK_STATUS.todo : TASK_STATUS.done;
    const startedAt = performance.now();
    server.tasks([{
      type: 'update',
      value: {
        ...row,
        status: nextStatus,
        completed_at: nextStatus === TASK_STATUS.done ? new Date().toISOString() : null,
        updated_at: new Date().toISOString(),
      },
    }]);
    const elapsed = performance.now() - startedAt;
    setLastMutation(
      `task ${taskId}: ${TASK_STATUS_LABEL[row.status]} → ${TASK_STATUS_LABEL[nextStatus]}, applied through the wire in ${elapsed.toFixed(2)} ms`,
    );
  };

  return (
    <section>
      <h2>Board — {total.toLocaleString()} matching tasks</h2>
      <p>
        <button onClick={mutateRandomTask}>Flip a random task's status (incremental update, no rebuild)</button>
      </p>
      {lastMutation && <p className="mutation-log">{lastMutation}</p>}
      <div className="board">
        {columns.map(column => (
          <div key={column.key} className="board-column">
            <h3>{column.label} <span className="column-count">{column.tasks.length.toLocaleString()}</span></h3>
            <div className="cards">
              {column.tasks.slice(0, CARDS_PER_COLUMN).map(task => (
                <TaskCard key={task.id} task={task} />
              ))}
              {column.tasks.length > CARDS_PER_COLUMN && (
                <p className="sample-note">+{(column.tasks.length - CARDS_PER_COLUMN).toLocaleString()} more</p>
              )}
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

function TaskCard(props: { task: TaskRow }) {
  return (
    <div className="card">
      <span className="card-id">#{props.task.display_id}</span>
      {props.task.blocked && <span className="card-blocked">blocked</span>}
      <div className="card-title">{props.task.title}</div>
    </div>
  );
}
