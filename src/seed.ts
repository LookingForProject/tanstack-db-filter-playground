import {
  FLOW_STATE,
  NODE_KIND,
  TASK_STATUS,
  type EdgeRow,
  type GroupRow,
  type NodeRow,
  type TaskRow,
} from './rows';

// Deterministic dataset generator. Same seed → same 20k tasks, so filter
// experiments are comparable across reloads and across machines.
//
// Id layout (all ids share one number space per table):
//   groups:      1 .. GROUP_COUNT
//   tasks:       1 .. TASK_COUNT
//   group nodes: 100_000 + group id
//   task nodes:  200_000 + task id
//   edges:       1 .. n (assigned in generation order)

export const PROJECT_ID = 1;
export const TASK_COUNT = 20_000;
export const GROUP_COUNT = 40;
export const EDGE_TARGET = 4_000;
const OWNER_COUNT = 12;
const DOMAIN_COUNT = 5;
const CYCLE_COUNT = 6;

const GROUP_NODE_BASE = 100_000;
const TASK_NODE_BASE = 200_000;

/** mulberry32 — small, fast, deterministic. */
function prng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let scrambled = state;
    scrambled = Math.imul(scrambled ^ (scrambled >>> 15), scrambled | 1);
    scrambled ^= scrambled + Math.imul(scrambled ^ (scrambled >>> 7), scrambled | 61);
    return ((scrambled ^ (scrambled >>> 14)) >>> 0) / 4294967296;
  };
}

// Timestamps as the sync parser would deliver them: ISO-8601, millisecond
// precision, UTC. Base date is arbitrary but fixed.
const BASE_EPOCH_MS = Date.UTC(2026, 0, 1);

function isoMinutesFromBase(minutes: number): string {
  return new Date(BASE_EPOCH_MS + minutes * 60_000).toISOString();
}

/**
 * Fractional-index positions. Real fractional-indexing keys are jittered
 * strings ("a0", "a1", …); a fixed-width base36 suffix preserves the
 * property that matters for filtering/sorting experiments — bytewise order
 * == list order — without pulling in a real keysmith.
 */
function positionFor(index: number): string {
  return `a${index.toString(36).padStart(4, '0')}`;
}

const VERBS = ['Fix', 'Implement', 'Polish', 'Refactor', 'Design', 'Debug', 'Tune', 'Prototype', 'Animate', 'Balance'];
const NOUNS = ['boss arena', 'shader pipeline', 'inventory UI', 'save system', 'dialogue tree', 'pathfinding', 'particle system', 'audio mixer', 'level select', 'tutorial flow', 'combat loop', 'camera rig', 'loot tables', 'netcode', 'menu transitions'];
const DETAILS = ['on low-end GPUs', 'for controller input', 'after the demo feedback', 'before the vertical slice', 'in co-op mode', 'for the Steam build', 'on ultrawide displays', 'with the new art pass', '', ''];

const GROUP_TITLES = ['Backlog', 'Combat', 'UI & Menus', 'Audio', 'Rendering', 'Netcode', 'Level Design', 'Narrative', 'Tooling', 'Performance', 'Polish', 'Bugs from playtest', 'Demo prep', 'Steam page', 'Accessibility', 'Localization', 'Save & Load', 'Enemies', 'Bosses', 'Movement'];

function pick<T>(random: () => number, list: readonly T[]): T {
  return list[Math.floor(random() * list.length)]!;
}

/** Weighted status distribution: mostly todo/done, the rest sprinkled. */
function statusFor(random: () => number): number {
  const roll = random();
  if (roll < 0.40) return TASK_STATUS.todo;
  if (roll < 0.55) return TASK_STATUS.in_progress;
  if (roll < 0.90) return TASK_STATUS.done;
  if (roll < 0.95) return TASK_STATUS.cancelled;
  return TASK_STATUS.queued;
}

function flowStateForStatus(status: number): number {
  if (status === TASK_STATUS.done) return FLOW_STATE.done;
  if (status === TASK_STATUS.cancelled) return FLOW_STATE.cancelled;
  return FLOW_STATE.open;
}

export interface SeedData {
  tasks: TaskRow[];
  groups: GroupRow[];
  nodes: NodeRow[];
  edges: EdgeRow[];
}

export function generateSeed(): SeedData {
  const random = prng(42);

  const groups: GroupRow[] = [];
  const nodes: NodeRow[] = [];
  const tasks: TaskRow[] = [];
  const edges: EdgeRow[] = [];

  for (let groupId = 1; groupId <= GROUP_COUNT; groupId += 1) {
    const nodeId = GROUP_NODE_BASE + groupId;
    const createdAt = isoMinutesFromBase(groupId);
    const title = groupId <= GROUP_TITLES.length
      ? GROUP_TITLES[groupId - 1]!
      : `${pick(random, NOUNS)} ${groupId}`;

    groups.push({
      id: groupId,
      project_id: PROJECT_ID,
      node_id: nodeId,
      title,
      description: null,
      color: null,
      position: positionFor(groupId),
      due: null,
      done_count: 0, // recomputed below once tasks exist
      task_count: 0,
      featured: random() < 0.1,
      is_milestone: random() < 0.25,
      is_system: groupId === 1,
      completed_at: null,
      created_at: createdAt,
      updated_at: createdAt,
    });

    nodes.push({
      id: nodeId,
      project_id: PROJECT_ID,
      parent_id: null,
      path: [nodeId],
      kind: NODE_KIND.group,
      subject_id: groupId,
      subject_type: 'Group',
      title_cache: title,
      flow_state: FLOW_STATE.open,
      blocked: false,
      x: (random() * 4000 - 2000).toFixed(1),
      y: (random() * 4000 - 2000).toFixed(1),
      w: null,
      h: null,
      completed_at: null,
      created_at: createdAt,
      updated_at: createdAt,
    });
  }

  for (let taskId = 1; taskId <= TASK_COUNT; taskId += 1) {
    const nodeId = TASK_NODE_BASE + taskId;
    const groupId = 1 + Math.floor(random() * GROUP_COUNT);
    const groupNodeId = GROUP_NODE_BASE + groupId;

    const status = statusFor(random);
    const createdMinutes = taskId; // one task a minute, oldest first
    const createdAt = isoMinutesFromBase(createdMinutes);
    const updatedAt = isoMinutesFromBase(createdMinutes + Math.floor(random() * 10_000));
    const completedAt = status === TASK_STATUS.done
      ? isoMinutesFromBase(createdMinutes + Math.floor(random() * 20_000))
      : null;

    const title = `${pick(random, VERBS)} ${pick(random, NOUNS)} ${pick(random, DETAILS)}`.trim();

    tasks.push({
      id: taskId,
      project_id: PROJECT_ID,
      display_id: taskId,
      title,
      description: random() < 0.5 ? `Notes for task ${taskId}: ${pick(random, DETAILS) || 'no constraints yet'}.` : null,
      status,
      task_type: random() < 0.6 ? 0 : random() < 0.7 ? 1 : 2,
      blocked: false, // derived from edges below
      position: positionFor(taskId),
      owner_id: random() < 0.2 ? null : 1 + Math.floor(random() * OWNER_COUNT),
      domain_id: random() < 0.4 ? 1 + Math.floor(random() * DOMAIN_COUNT) : null,
      cycle_id: random() < 0.3 ? 1 + Math.floor(random() * CYCLE_COUNT) : null,
      carried_from_cycle_id: null,
      task_template_id: null,
      pipeline_instance_id: null,
      pipeline_position: null,
      pipeline_stage_index: null,
      note_count: Math.floor(random() * 4),
      attachment_count: Math.floor(random() * 3),
      linked_feedback_count: random() < 0.15 ? 1 + Math.floor(random() * 5) : 0,
      due_date: random() < 0.25 ? isoMinutesFromBase(20_000 + Math.floor(random() * 80_000)) : null,
      completed_at: completedAt,
      created_at: createdAt,
      updated_at: updatedAt,
    });

    nodes.push({
      id: nodeId,
      project_id: PROJECT_ID,
      parent_id: groupNodeId,
      path: [groupNodeId, nodeId],
      kind: NODE_KIND.task,
      subject_id: taskId,
      subject_type: 'Task',
      title_cache: title,
      flow_state: flowStateForStatus(status),
      blocked: false, // derived from edges below
      x: (random() * 4000 - 2000).toFixed(1),
      y: (random() * 4000 - 2000).toFixed(1),
      w: null,
      h: null,
      completed_at: completedAt,
      created_at: createdAt,
      updated_at: updatedAt,
    });
  }

  // Dependency edges between task nodes: mostly within a group (that's how
  // real boards look), deduped on the (from, to) pair like the unique index.
  const edgePairs = new Set<string>();
  const tasksByGroup = new Map<number, number[]>();
  for (const node of nodes) {
    if (node.kind !== NODE_KIND.task || node.parent_id === null) continue;
    const list = tasksByGroup.get(node.parent_id) ?? [];
    list.push(node.id);
    tasksByGroup.set(node.parent_id, list);
  }
  const allTaskNodeIds = tasks.map(task => TASK_NODE_BASE + task.id);

  let edgeId = 0;
  let attempts = 0;
  while (edges.length < EDGE_TARGET && attempts < EDGE_TARGET * 10) {
    attempts += 1;
    let fromNodeId: number;
    let toNodeId: number;
    if (random() < 0.7) {
      const groupNodeId = GROUP_NODE_BASE + 1 + Math.floor(random() * GROUP_COUNT);
      const pool = tasksByGroup.get(groupNodeId);
      if (!pool || pool.length < 2) continue;
      fromNodeId = pick(random, pool);
      toNodeId = pick(random, pool);
    } else {
      fromNodeId = pick(random, allTaskNodeIds);
      toNodeId = pick(random, allTaskNodeIds);
    }
    if (fromNodeId === toNodeId) continue;
    const pairKey = `${fromNodeId}:${toNodeId}`;
    if (edgePairs.has(pairKey)) continue;
    edgePairs.add(pairKey);

    edgeId += 1;
    const createdAt = isoMinutesFromBase(30_000 + edgeId);
    edges.push({
      id: edgeId,
      project_id: PROJECT_ID,
      from_node_id: fromNodeId,
      to_node_id: toNodeId,
      kind: 'depends',
      created_at: createdAt,
      updated_at: createdAt,
    });
  }

  // Derive blocked from the graph: a task is blocked when an incoming
  // `depends` edge originates from a node still open.
  const flowStateByNodeId = new Map<number, number>();
  for (const node of nodes) flowStateByNodeId.set(node.id, node.flow_state);

  const blockedNodeIds = new Set<number>();
  for (const edge of edges) {
    if (flowStateByNodeId.get(edge.from_node_id) === FLOW_STATE.open) {
      blockedNodeIds.add(edge.to_node_id);
    }
  }
  for (const node of nodes) {
    if (blockedNodeIds.has(node.id)) node.blocked = true;
  }
  for (const task of tasks) {
    if (blockedNodeIds.has(TASK_NODE_BASE + task.id)) task.blocked = true;
  }

  // Group counters, as the server serializer would report them.
  const groupById = new Map(groups.map(group => [group.node_id, group]));
  for (const node of nodes) {
    if (node.kind !== NODE_KIND.task || node.parent_id === null) continue;
    const group = groupById.get(node.parent_id);
    if (!group) continue;
    group.task_count += 1;
    if (node.flow_state === FLOW_STATE.done) group.done_count += 1;
  }

  return { tasks, groups, nodes, edges };
}

export const TASK_NODE_ID_BASE = TASK_NODE_BASE;
export const GROUP_NODE_ID_BASE = GROUP_NODE_BASE;
