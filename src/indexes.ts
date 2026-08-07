import { BasicIndex, type Collection } from '@tanstack/react-db';

// Explicit index creation. The one non-obvious rule (verified against
// @tanstack/db 0.6.17, and the reason autoIndex is disqualified here): an
// index does NOT inherit its collection's collation —
// `BasicIndex` claims the library-default compare options (locale string
// sort) unless `options.compareOptions` is passed explicitly, while a query's
// index lookup normalizes to `{...DEFAULT_COMPARE_OPTIONS,
// ...collection.compareOptions}` and matches key-for-key. Over our
// lexically-collated collections an index created without this merge is
// present but never used. autoIndex creates exactly such indexes (empty
// options), so it never matches, and it re-creates a fresh dead index on
// every query compile.

const DEFAULT_COMPARE_OPTIONS = { direction: 'asc', nulls: 'first', stringSort: 'locale' } as const;

export function addExplicitIndex<TRow extends object>(
  collection: Collection<TRow, any, any>,
  name: string,
  field: (row: TRow) => unknown,
): void {
  collection.createIndex(field as never, {
    name,
    indexType: BasicIndex,
    options: {
      compareOptions: { ...DEFAULT_COMPARE_OPTIONS, ...collection.compareOptions },
    },
  } as never);
}
