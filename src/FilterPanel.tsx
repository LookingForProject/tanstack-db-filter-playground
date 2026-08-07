import { useState } from 'react';

import type { FilterDoc, Predicate, PredicateFacet, PredicateOp, PredicateValue } from './predicates';
import { collections } from './world';

// Builds a FilterDoc facet by facet: each facet contributes at most one
// predicate; toggling values edits that predicate's OR-set; an empty value
// set drops the predicate from the doc entirely (canonical docs carry no
// empty predicates). Every change produces a NEW doc object — the app treats
// that as "the user switched filters".

interface FacetOption {
  value: PredicateValue;
  label: string;
}

const STATUS_OPTIONS: FacetOption[] = [
  { value: 'todo', label: 'todo' },
  { value: 'in_progress', label: 'in progress' },
  { value: 'done', label: 'done' },
  { value: 'cancelled', label: 'cancelled' },
  { value: 'queued', label: 'queued' },
];

const TYPE_OPTIONS: FacetOption[] = [
  { value: 'feature', label: 'feature' },
  { value: 'bug', label: 'bug' },
  { value: 'update', label: 'update' },
];

const ASSIGNEE_OPTIONS: FacetOption[] = [
  { value: null, label: 'unassigned' },
  ...Array.from({ length: 12 }, (_, index) => ({ value: index + 1, label: `owner ${index + 1}` })),
];

const CYCLE_OPTIONS: FacetOption[] = [
  { value: null, label: 'no cycle' },
  ...Array.from({ length: 6 }, (_, index) => ({ value: index + 1, label: `cycle ${index + 1}` })),
];

const BLOCKED_OPTIONS: FacetOption[] = [
  { value: true, label: 'blocked' },
  { value: false, label: 'not blocked' },
];

const GROUP_OPTIONS: FacetOption[] = [...collections.groups.values()]
  .sort((left, right) => left.id - right.id)
  .map(group => ({ value: group.id, label: group.title }));

function predicateFor(doc: FilterDoc, facet: PredicateFacet): Predicate | undefined {
  return doc.predicates.find(predicate => predicate.facet === facet);
}

function withPredicate(doc: FilterDoc, facet: PredicateFacet, next: Predicate | null): FilterDoc {
  const others = doc.predicates.filter(predicate => predicate.facet !== facet);
  return { predicates: next === null ? others : [...others, next] };
}

function toggleValue(
  doc: FilterDoc,
  facet: PredicateFacet,
  value: PredicateValue,
): FilterDoc {
  const existing = predicateFor(doc, facet);
  const values = existing?.values ?? [];
  const nextValues = values.includes(value)
    ? values.filter(candidate => candidate !== value)
    : [...values, value];
  if (nextValues.length === 0) return withPredicate(doc, facet, null);
  return withPredicate(doc, facet, { facet, op: existing?.op ?? 'is', values: nextValues });
}

function toggleOp(doc: FilterDoc, facet: PredicateFacet): FilterDoc {
  const existing = predicateFor(doc, facet);
  if (!existing) return doc;
  const nextOp: PredicateOp = existing.op === 'is' ? 'is_not' : 'is';
  return withPredicate(doc, facet, { ...existing, op: nextOp });
}

function FacetRow(props: {
  facet: PredicateFacet;
  label: string;
  options: FacetOption[];
  doc: FilterDoc;
  onChange(doc: FilterDoc): void;
}) {
  const predicate = predicateFor(props.doc, props.facet);
  return (
    <div className="facet-row">
      <button
        className={`op-toggle ${predicate?.op === 'is_not' ? 'op-not' : ''}`}
        disabled={!predicate}
        title="Toggle is / is not"
        onClick={() => props.onChange(toggleOp(props.doc, props.facet))}
      >
        {props.label}{predicate?.op === 'is_not' ? ' is not' : ''}
      </button>
      <div className="chips">
        {props.options.map(option => {
          const selected = predicate?.values.includes(option.value) ?? false;
          return (
            <button
              key={String(option.value)}
              className={`chip ${selected ? 'chip-on' : ''}`}
              onClick={() => props.onChange(toggleValue(props.doc, props.facet, option.value))}
            >
              {option.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function SearchRow(props: { doc: FilterDoc; onChange(doc: FilterDoc): void }) {
  const predicate = predicateFor(props.doc, 'q');
  const applied = (predicate?.values ?? []).map(String).join(' ');
  const [draft, setDraft] = useState(applied);

  const apply = () => {
    const term = draft.trim();
    props.onChange(withPredicate(
      props.doc,
      'q',
      term === '' ? null : { facet: 'q', op: 'is', values: [term] },
    ));
  };

  return (
    <div className="facet-row">
      <span className="op-toggle">search</span>
      <input
        value={draft}
        placeholder="title contains… or a task number (Enter applies)"
        onChange={event => setDraft(event.target.value)}
        onKeyDown={event => { if (event.key === 'Enter') apply(); }}
        onBlur={apply}
      />
      {applied !== '' && <span className="applied-term">applied: “{applied}”</span>}
    </div>
  );
}

export function FilterPanel(props: { doc: FilterDoc; onChange(doc: FilterDoc): void }) {
  return (
    <div className="filter-panel">
      <FacetRow facet="status" label="status" options={STATUS_OPTIONS} doc={props.doc} onChange={props.onChange} />
      <FacetRow facet="type" label="type" options={TYPE_OPTIONS} doc={props.doc} onChange={props.onChange} />
      <FacetRow facet="assignee" label="assignee" options={ASSIGNEE_OPTIONS} doc={props.doc} onChange={props.onChange} />
      <FacetRow facet="cycle" label="cycle" options={CYCLE_OPTIONS} doc={props.doc} onChange={props.onChange} />
      <FacetRow facet="blocked" label="blocked" options={BLOCKED_OPTIONS} doc={props.doc} onChange={props.onChange} />
      <FacetRow facet="group" label="group" options={GROUP_OPTIONS} doc={props.doc} onChange={props.onChange} />
      <SearchRow doc={props.doc} onChange={props.onChange} />
      {props.doc.predicates.length > 0 && (
        <button className="clear-filters" onClick={() => props.onChange({ predicates: [] })}>
          clear all filters
        </button>
      )}
    </div>
  );
}
