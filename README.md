# tanstack-db filter playground

A sandbox for measuring filtering strategies over TanStack DB collections
that are synced ElectricSQL-style — without running Electric.

## What's modeled

A realistic project-management dataset, typed the way an ElectricSQL shape
delivers Postgres rows (int8 → number, timestamps → normalized ISO strings,
numeric → string, bigint[] → number[]).

Four collections, seeded deterministically (`seed.ts`, PRNG seed 42):

| collection | rows    | notes                                                        |
|------------|---------|--------------------------------------------------------------|
| tasks      | 20,000  | weighted status/type distribution, owners, cycles, domains   |
| groups     | 40      | folders/milestones the board hangs tasks off                 |
| nodes      | 20,040  | a graph node per group and per task, with `path` arrays      |
| edges      | ~4,000  | `depends` edges between task nodes, mostly intra-group       |

`blocked` on tasks/nodes is derived from the graph: a task is blocked when
an incoming `depends` edge originates from a still-open node.

## How sync is faked

`syncedCollection.ts` builds a real TanStack DB collection with a manual
`SyncConfig` writer, configured the way an Electric-backed collection would
be: keys are `String(row.id)`, `defaultStringCollation` is lexical (correct
for machine strings — ids, ISO timestamps, fractional-index positions — and
the client-side twin of storing them under `COLLATE "C"`), `gcTime` is
infinite, and rows only enter through `begin/write/commit`. `world.ts`
exposes `server.*` as the fake wire — push Electric-shaped change batches at
a collection and live queries react, exactly like a shape refresh landing.

## Run it

```
pnpm install
pnpm dev
```

`pnpm smoke` runs the headless invariant + parity suite; `pnpm bench` runs
the repeated filter-switch benchmark (`INDEX_MODE=off|auto|explicit` selects
the index mode).

## The filter harness

The filter panel builds a `FilterDoc` (`predicates.ts`): a filter is an
array of `{ facet, op, values }` predicates — OR within one predicate's
value set, AND across predicates, with `is` / `is_not` per facet. Facets:
status, type, assignee, cycle, blocked, group (via the task's graph node),
and free-text q (title contains + display-id equality).

Every filter change is treated as a full switch and measured (`harness.ts`):

- **dispose** — tearing down the previous run
- **construct** — the strategy's build call; with `startSync: true` a live
  query's initial run over all 20k rows happens inside the constructor
- **ready** — anything asynchronous left before the machinery reports ready
- **columnize** — first materialization of board-ready columns

The measurement log keeps the last 40 switches so methods can be compared
side by side.

Every strategy answers the same board-shaped question (`board.ts`): five
status columns, each position-sorted — a switch isn't done until board-ready
columns exist. Strategies live in `strategies.ts` behind a small interface
(`build(doc) → StrategyRun`), selectable in the UI:

- **Expression where()** — one new live query per change; predicates as
  query-builder expressions (`eq`/`inArray`/`or`/`ilike`) the optimizer can
  inspect; columns bucketed+sorted in JS.
- **fn.where(closure)** — one new live query per change; predicates compiled
  to one JS closure, opaque to the optimizer.
- **5 queries (one per column)** — the naive board: a live query per status
  column (`doc AND status = X`, `orderBy(position)` in the query). Rebuild
  cost ×5.
- **Stable read model + compiled predicate** (`taskReadModel.ts` +
  `filteredBoardView.ts`) — two layers. Layer 1: ONE live query
  (tasks ⋈ nodes, flat rows carrying every fact predicates read), built once
  at startup (~390 ms over 20k rows, index-insensitive) and never rebuilt.
  Layer 2: on filter change, compile a closure, scan the read model once,
  build mask + sorted columns, maintain them incrementally off its change
  stream (`includeInitialState: false` is load-bearing — it marks existing
  state as seen so the stream carries deletes for rows the initial scan
  already holds). Because node facts ride on the read-model row, a node
  reparent reaches a live group filter through the same stream as a task
  edit — the view never knows which table moved (smoke covers this case).

`pnpm smoke` checks all four against a hand-rolled reference filter —
counts, column partition, position ordering, and incremental moves.

### Strategy results (Node medians, 7 runs)

| filter | expression | fn-where | per-column | filtered-view |
|---|---|---|---|---|
| empty (20k kept) | 106 | 97 | 267 | **9.5** |
| status todo\|in_progress (11k) | 66 | 66 | 173 | **9.4** |
| blocked AND not bug | 19 | 32 | 51 | **6.3** |
| group 2\|3 (join) | 56 | 104 | 184 | **5.0** |
| five facets | 51 | 104 | 132 | **5.8** |

With explicit indexes: per-column improves substantially on selective
filters (blocked 51→18, five facets 132→51) but broad filters stay
130–240 ms; filtered-view is index-immune and unchanged. The headline:
**the read-model approach switches any filter in 5–10 ms flat, regardless
of shape or result size** — one 20k-row closure scan over pre-joined rows
plus sorting the matching set — while every rebuild strategy scales with
result materialization, and the per-column variant multiplies that by five.
The trade is explicit and measured: ~390 ms one-time read-model
construction at startup (index-insensitive; it's join materialization, not
lookup), amortized across every subsequent filter switch.

## Index modes

Indexes are a property of the source collections, so the mode is chosen
before the world is built: `?indexes=off|auto|explicit` in the browser
(banner links reload into each mode), `INDEX_MODE=` for `pnpm bench`.

- **off** — baseline, no indexes.
- **auto** — the library's `autoIndex: 'eager'` + `defaultIndexType`.
  **Disqualified by measurement** on this data model: in @tanstack/db 0.6.17
  an auto-created index is built with empty options, so it claims the
  default *locale* string collation, while lookups over lexically collated
  collections normalize to *lexical* — the index never matches, and because
  it never matches, every query compile builds another dead one (one bench
  run leaves 119–147 dead indexes on the sources and is slower than no
  indexes at all).
- **explicit** — hand-built in `world.ts` via `indexes.ts`, which merges the
  collection's compare options into the index so it stays visible to the
  optimizer. Ten indexes over 20k rows build in ~80 ms, the join's full-scan
  fallback warning disappears, and selective/join filters improve 20–40%.

Benchmark medians (Node, expression strategy, 7 runs):

| filter | off | auto | explicit |
|---|---|---|---|
| empty (20k rows kept) | 102 | 89 | 97 |
| status todo\|in_progress (11k) | 61 | 61 | 57 |
| blocked AND not bug | 17 | 22 | 11 |
| group 2\|3 (join) | 56 | 77 | 50 |
| five facets | 56 | 84 | 39 |

Per-switch cost for the rebuild strategies is dominated by materializing the
result rows into the new collection and building the operator pipeline,
which indexes cannot touch — that's what the stable read-model strategy is
for.
