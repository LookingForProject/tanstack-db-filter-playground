import type { StringCollationConfig } from '@tanstack/react-db';

// Row types for a project-management dataset, typed exactly as the rows
// arrive over an ElectricSQL shape from Postgres. The wire conventions that
// shape these types:
//
//   - int8 (bigint ids, counts)      → number   (parsed by the sync parser)
//   - timestamp/timestamptz          → string   (normalized ISO-8601 "…Z")
//   - numeric/decimal (node x/y/w/h) → string   (Electric leaves numeric as text)
//   - varchar/text                   → string
//   - bigint[] (nodes.path)          → number[]
//
// Keys: every collection keys rows by String(row.id).

/**
 * The replica holds machine strings (fractional-index positions, ISO
 * timestamps, ids), so bytewise order is correct order — the client-side
 * twin of storing those columns under `COLLATE "C"`.
 */
export const REPLICA_STRING_COLLATION = { stringSort: 'lexical' } as const satisfies StringCollationConfig;

export const NODE_KIND = {
  group: 0,
  task: 10,
  resource_link: 20,
  attachment: 25,
  note: 30,
} as const;

export const FLOW_STATE = {
  open: 0,
  done: 1,
  cancelled: 2,
} as const;

export const TASK_STATUS = {
  todo: 0,
  in_progress: 1,
  done: 2,
  cancelled: 4,
  queued: 5,
} as const;

export const TASK_STATUS_LABEL: Readonly<Record<number, string>> = {
  0: 'todo',
  1: 'in_progress',
  2: 'done',
  4: 'cancelled',
  5: 'queued',
};

export const TASK_TYPE = {
  feature: 0,
  bug: 1,
  update: 2,
} as const;

export const TASK_TYPE_LABEL: Readonly<Record<number, string>> = {
  0: 'feature',
  1: 'bug',
  2: 'update',
};

export type TaskRow = {
  id: number;
  project_id: number;
  display_id: number;
  title: string;
  description: string | null;
  status: number;
  task_type: number;
  blocked: boolean;
  position: string;
  owner_id: number | null;
  domain_id: number | null;
  cycle_id: number | null;
  carried_from_cycle_id: number | null;
  task_template_id: number | null;
  pipeline_instance_id: number | null;
  pipeline_position: number | null;
  pipeline_stage_index: number | null;
  note_count: number;
  attachment_count: number;
  linked_feedback_count: number;
  due_date: string | null;
  completed_at: string | null;
  created_at: string;
  updated_at: string;
};

export type GroupRow = {
  id: number;
  project_id: number;
  node_id: number;
  title: string;
  description: string | null;
  color: string | null;
  position: string;
  due: string | null;
  done_count: number;
  task_count: number;
  featured: boolean;
  is_milestone: boolean;
  is_system: boolean;
  completed_at: string | null;
  created_at: string;
  updated_at: string;
};

export type NodeRow = {
  id: number;
  project_id: number;
  parent_id: number | null;
  path: number[];
  kind: number;
  subject_id: number | null;
  subject_type: string | null;
  title_cache: string | null;
  flow_state: number;
  blocked: boolean;
  x: string;
  y: string;
  w: string | null;
  h: string | null;
  completed_at: string | null;
  created_at: string;
  updated_at: string;
};

export type EdgeRow = {
  id: number;
  project_id: number;
  from_node_id: number;
  to_node_id: number;
  kind: string;
  created_at: string;
  updated_at: string;
};
