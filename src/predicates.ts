import { TASK_STATUS, TASK_TYPE } from './rows';

// The predicate grammar: a filter is an array of predicates, OR WITHIN one
// predicate's `values`, AND ACROSS predicates. Values are stable identities —
// enum-key strings for status/type, FK ids for assignee/cycle/group, `null`
// for genuine nulls (unassigned, no cycle), booleans for blocked, free-text
// terms for q.

export type PredicateFacet = 'status' | 'type' | 'assignee' | 'cycle' | 'blocked' | 'group' | 'q';
export type PredicateOp = 'is' | 'is_not';
export type PredicateValue = string | number | boolean | null;

export interface Predicate {
  facet: PredicateFacet;
  op: PredicateOp;
  values: PredicateValue[];
}

export interface FilterDoc {
  predicates: Predicate[];
}

export const EMPTY_FILTER: FilterDoc = { predicates: [] };

/** Does any predicate need the task's graph node (group containment)? */
export function docNeedsNode(doc: FilterDoc): boolean {
  return doc.predicates.some(predicate => predicate.facet === 'group');
}

// `display_id` is int4 in the schema, so a bare-number search term wider
// than int4 can never name a task — such a term searches titles only.
const DISPLAY_ID_MAX = 2 ** 31 - 1;

export function searchDisplayId(term: string): number | null {
  if (!/^\d+$/.test(term)) return null;
  const displayId = Number(term);
  return displayId <= DISPLAY_ID_MAX ? displayId : null;
}

export function statusCodesOf(values: readonly PredicateValue[]): number[] {
  return values.flatMap(value => {
    const code = typeof value === 'string' ? TASK_STATUS[value as keyof typeof TASK_STATUS] : undefined;
    return code === undefined ? [] : [code];
  });
}

export function typeCodesOf(values: readonly PredicateValue[]): number[] {
  return values.flatMap(value => {
    const code = typeof value === 'string' ? TASK_TYPE[value as keyof typeof TASK_TYPE] : undefined;
    return code === undefined ? [] : [code];
  });
}

export interface SearchTerm {
  title: string;
  displayId: number | null;
}

export function searchTermsOf(values: readonly PredicateValue[]): SearchTerm[] {
  return values
    .filter(value => typeof value === 'string' || typeof value === 'number')
    .map(value => String(value).trim())
    .filter(term => term !== '')
    .map(term => ({ title: term.toLocaleLowerCase(), displayId: searchDisplayId(term) }));
}

const ALWAYS_TRUE = () => true;
const ALWAYS_FALSE = () => false;

/**
 * The structural facts the compiled predicate reads. Any row carrying these
 * can be filtered: a raw `TaskRow`, or a read-model row. The task's group is
 * passed separately (as its group NODE id) because the two producers carry
 * it differently: the read model has it on the row, the raw join has it on
 * the node namespace.
 */
export interface PredicateFacts {
  display_id: number;
  title: string;
  status: number;
  task_type: number;
  owner_id: number | null;
  cycle_id: number | null;
  blocked: boolean;
}

type RowPredicate = (task: PredicateFacts, groupNodeId: number | null | undefined) => boolean;

/** The positive (`is`) meaning of one facet, as a plain JS closure. */
function compileFacetHit(
  predicate: Predicate,
  groupNodeIdOf: (groupId: number) => number | undefined,
): RowPredicate {
  const { facet, values } = predicate;
  switch (facet) {
    case 'status': {
      const codes = new Set(statusCodesOf(values));
      return task => codes.has(task.status);
    }
    case 'type': {
      const codes = new Set(typeCodesOf(values));
      return task => codes.has(task.task_type);
    }
    case 'assignee': {
      const selected = new Set(values);
      return task => selected.has(task.owner_id);
    }
    case 'cycle': {
      const selected = new Set(values);
      return task => selected.has(task.cycle_id);
    }
    case 'blocked': {
      const selected = new Set(values.filter((value): value is boolean => typeof value === 'boolean'));
      return task => selected.has(task.blocked);
    }
    case 'group': {
      const nodeIds = new Set(
        values
          .filter((value): value is number => typeof value === 'number')
          .map(groupNodeIdOf)
          .filter((nodeId): nodeId is number => nodeId !== undefined),
      );
      return (_task, groupNodeId) => groupNodeId !== null && groupNodeId !== undefined && nodeIds.has(groupNodeId);
    }
    case 'q': {
      const terms = searchTermsOf(values);
      if (terms.length === 0) return ALWAYS_FALSE;
      return task => {
        const title = task.title.toLocaleLowerCase();
        return terms.some(term =>
          title.includes(term.title) || (term.displayId !== null && task.display_id === term.displayId));
      };
    }
  }
}

/**
 * Compile a filter doc into one JS closure: tight AND loop across
 * predicates, OR inside each facet's value set.
 */
export function compileDocPredicate(
  doc: FilterDoc,
  groupNodeIdOf: (groupId: number) => number | undefined,
): RowPredicate {
  if (doc.predicates.length === 0) return ALWAYS_TRUE;
  const compiled = doc.predicates.map(predicate => {
    if (predicate.values.length === 0) return predicate.op === 'is' ? ALWAYS_FALSE : ALWAYS_TRUE;
    const hit = compileFacetHit(predicate, groupNodeIdOf);
    return predicate.op === 'is'
      ? hit
      : (task: PredicateFacts, groupNodeId: number | null | undefined) => !hit(task, groupNodeId);
  });
  return (task, groupNodeId) => {
    for (const matches of compiled) {
      if (!matches(task, groupNodeId)) return false;
    }
    return true;
  };
}

/** One-line human summary of a doc, for the measurement log. */
export function summarizeDoc(doc: FilterDoc): string {
  if (doc.predicates.length === 0) return '(no filter)';
  return doc.predicates
    .map(predicate => {
      const values = predicate.values
        .map(value => (value === null ? 'none' : String(value)))
        .join('|');
      return `${predicate.facet} ${predicate.op === 'is' ? 'is' : 'is not'} [${values}]`;
    })
    .join(' AND ');
}
