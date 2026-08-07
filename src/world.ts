import { BasicIndex } from '@tanstack/react-db';

import { addExplicitIndex } from './indexes';
import { generateSeed } from './seed';
import { createSyncedCollection } from './syncedCollection';
import type { EdgeRow, GroupRow, NodeRow, TaskRow } from './rows';

// Built once at module load: generate the deterministic dataset and stand up
// the four synced collections, seeded through the sync writer exactly as an
// Electric shape's initial snapshot would arrive.

/**
 * Which indexing experiment this world runs. Selected before the collections
 * are built (indexes are a property of the sources, not of a filter switch):
 * browser via `?indexes=off|auto|explicit`, node via `INDEX_MODE=`.
 *
 *   off      — no indexes anywhere (the baseline we already measured)
 *   auto     — the library's `autoIndex: 'eager'` + defaultIndexType
 *   explicit — hand-built indexes carrying the collection's compare options
 */
export type IndexMode = 'off' | 'auto' | 'explicit';

function detectIndexMode(): IndexMode {
  if (typeof window !== 'undefined') {
    const param = new URLSearchParams(window.location.search).get('indexes');
    return param === 'auto' || param === 'explicit' ? param : 'off';
  }
  const env = (globalThis as { process?: { env?: Record<string, string | undefined> } })
    .process?.env?.INDEX_MODE;
  return env === 'auto' || env === 'explicit' ? env : 'off';
}

export const indexMode: IndexMode = detectIndexMode();

const seedStartedAt = performance.now();
const seed = generateSeed();
export const seedGenerationMs = performance.now() - seedStartedAt;

const collectionsStartedAt = performance.now();

const autoIndexConfig = indexMode === 'auto'
  ? { autoIndex: 'eager', defaultIndexType: BasicIndex }
  : {};

const tasks = createSyncedCollection<TaskRow>('tasks-project-1', seed.tasks, autoIndexConfig);
const groups = createSyncedCollection<GroupRow>('groups-project-1', seed.groups, autoIndexConfig);
const nodes = createSyncedCollection<NodeRow>('nodes-project-1', seed.nodes, autoIndexConfig);
const edges = createSyncedCollection<EdgeRow>('edges-project-1', seed.edges, autoIndexConfig);

export const collectionBuildMs = performance.now() - collectionsStartedAt;

export const collections = {
  tasks: tasks.collection,
  groups: groups.collection,
  nodes: nodes.collection,
  edges: edges.collection,
};

// The explicit set covers every field our filter queries hit with an
// index-supported operation (eq/in): the task-side facets, both halves of
// the task→node join, and the node fields the group facet reads. Nothing for
// `title` — ilike has no index path.
export const EXPLICIT_INDEXES = [
  'tasks.id',
  'tasks.status',
  'tasks.task_type',
  'tasks.owner_id',
  'tasks.cycle_id',
  'tasks.blocked',
  'tasks.display_id',
  'nodes.subject_id',
  'nodes.subject_type',
  'nodes.parent_id',
] as const;

let explicitIndexSetupMs = 0;
if (indexMode === 'explicit') {
  const indexStartedAt = performance.now();
  addExplicitIndex(tasks.collection, 'tasks.id', row => row.id);
  addExplicitIndex(tasks.collection, 'tasks.status', row => row.status);
  addExplicitIndex(tasks.collection, 'tasks.task_type', row => row.task_type);
  addExplicitIndex(tasks.collection, 'tasks.owner_id', row => row.owner_id);
  addExplicitIndex(tasks.collection, 'tasks.cycle_id', row => row.cycle_id);
  addExplicitIndex(tasks.collection, 'tasks.blocked', row => row.blocked);
  addExplicitIndex(tasks.collection, 'tasks.display_id', row => row.display_id);
  addExplicitIndex(nodes.collection, 'nodes.subject_id', row => row.subject_id);
  addExplicitIndex(nodes.collection, 'nodes.subject_type', row => row.subject_type);
  addExplicitIndex(nodes.collection, 'nodes.parent_id', row => row.parent_id);
  explicitIndexSetupMs = performance.now() - indexStartedAt;
}
export const indexSetupMs = explicitIndexSetupMs;

/** How many indexes the filter sources carry right now (auto mode grows this). */
export function sourceIndexCount(): number {
  return tasks.collection.indexes.size + nodes.collection.indexes.size;
}

/** The fake wire: push Electric-shaped change batches into a collection. */
export const server = {
  tasks: tasks.serverApply,
  groups: groups.serverApply,
  nodes: nodes.serverApply,
  edges: edges.serverApply,
};
