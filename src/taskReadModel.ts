import { createLiveQueryCollection, eq, type Collection } from '@tanstack/react-db';

import { REPLICA_STRING_COLLATION, type TaskRow } from './rows';
import { collections } from './world';

// Layer 1: the stable read model. ONE live query, built once at startup and
// never rebuilt, whose contract is: every fact a filter predicate reads is
// present on the row it receives — so the filtering layer above has a single
// source and a single change stream, and a node-side change (reparent, block)
// arrives as an updated read-model row through the SAME pipe as a task edit.
//
// The row is the full task plus the node facts predicates need. `group_node_id`
// stays in the node-id namespace; the predicate compiler translates group ids
// through `groups.node_id` at compile time, so no second join to the parent
// node is needed for our flat group → task hierarchy.

export interface TaskReadModelRow extends TaskRow {
  node_id: number;
  node_blocked: boolean;
  group_node_id: number | null;
}

const buildStartedAt = performance.now();

export const taskReadModel = createLiveQueryCollection({
  id: 'task-read-model',
  startSync: true,
  gcTime: Number.POSITIVE_INFINITY,
  defaultStringCollation: REPLICA_STRING_COLLATION,
  query: query => query
    .from({ task: collections.tasks })
    .join(
      { node: collections.nodes },
      ({ task, node }: { task: any; node: any }) => eq(node.subject_id, task.id),
      'inner',
    )
    .where(({ node }: { node: any }) => eq(node.subject_type, 'Task'))
    .select(({ task, node }: { task: any; node: any }) => ({
      id: task.id,
      project_id: task.project_id,
      display_id: task.display_id,
      title: task.title,
      description: task.description,
      status: task.status,
      task_type: task.task_type,
      blocked: task.blocked,
      position: task.position,
      owner_id: task.owner_id,
      domain_id: task.domain_id,
      cycle_id: task.cycle_id,
      carried_from_cycle_id: task.carried_from_cycle_id,
      task_template_id: task.task_template_id,
      pipeline_instance_id: task.pipeline_instance_id,
      pipeline_position: task.pipeline_position,
      pipeline_stage_index: task.pipeline_stage_index,
      note_count: task.note_count,
      attachment_count: task.attachment_count,
      linked_feedback_count: task.linked_feedback_count,
      due_date: task.due_date,
      completed_at: task.completed_at,
      created_at: task.created_at,
      updated_at: task.updated_at,
      node_id: node.id,
      node_blocked: node.blocked,
      group_node_id: node.parent_id,
    })),
  getKey: (row: { id: number }) => String(row.id),
}) as unknown as Collection<TaskReadModelRow, string, any>;

/** One-time construction cost of the stable joined graph over 20k tasks + 20k nodes. */
export const readModelBuildMs = performance.now() - buildStartedAt;
