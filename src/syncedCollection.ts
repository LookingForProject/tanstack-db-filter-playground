import { createCollection, type SyncConfig } from '@tanstack/react-db';

import { REPLICA_STRING_COLLATION } from './rows';

// A synced collection WITHOUT Electric. Structurally identical to an
// Electric-backed collection: rows arrive only through the sync writer
// (begin/write/commit), the collection is read-only from the app's point of
// view, keys are String(row.id), collation is lexical, and the collection is
// never idle-GC'd. The only thing missing is the network — `serverApply`
// plays the role of a shape message landing.

/** One Electric-shaped change message. A delete carries its row so the key can be read off it. */
export interface ServerChange<TRow extends object> {
  type: 'insert' | 'update' | 'delete';
  value: TRow;
}

type SyncWriter<TRow extends object> = Parameters<SyncConfig<TRow, string>['sync']>[0];

export function createSyncedCollection<TRow extends { id: number }>(
  id: string,
  initialRows: readonly TRow[],
  extraConfig: Record<string, unknown> = {},
) {
  let writer: SyncWriter<TRow> | null = null;
  // `write` must declare insert-vs-update, and the collection's own view is the
  // merged optimistic one — so the synced half keeps its own key set, the same
  // way Electric coerces a repeat insert into an update.
  const syncedKeys = new Set<string>();

  const sync: SyncConfig<TRow, string> = {
    sync: params => {
      writer = params;
      if (initialRows.length > 0) {
        params.begin();
        for (const row of initialRows) {
          params.write({ type: 'insert', value: row });
          syncedKeys.add(String(row.id));
        }
        params.commit();
      }
      params.markReady();
      return () => { writer = null; };
    },
  };

  const collection = createCollection<TRow, string>({
    id,
    getKey: row => String(row.id),
    startSync: true,
    gcTime: Number.POSITIVE_INFINITY,
    defaultStringCollation: REPLICA_STRING_COLLATION,
    sync,
    // Index-mode experiments (autoIndex/defaultIndexType) ride in here.
    ...(extraConfig as object),
  });

  /** Apply a batch of server-side changes, exactly as a shape refresh would. */
  const serverApply = (changes: readonly ServerChange<TRow>[]): void => {
    if (writer === null || changes.length === 0) return;
    writer.begin();
    for (const change of changes) {
      const key = String(change.value.id);
      if (change.type === 'delete') {
        syncedKeys.delete(key);
        writer.write({ type: 'delete', value: change.value });
        continue;
      }
      writer.write({ type: syncedKeys.has(key) ? 'update' : 'insert', value: change.value });
      syncedKeys.add(key);
    }
    writer.commit();
  };

  return { collection, serverApply };
}
