import type {
  EventFilter,
  EventRow,
  EventStorage,
  NewEventRow,
  SnapshotRow,
} from "@kdsah-hq/shared";

/** In-memory `EventStorage` for unit tests. Nested transactions roll back to where they began. */
export const createMemoryStorage = (): EventStorage => {
  const rows: EventRow[] = [];
  let snapshots = new Map<string, SnapshotRow>();
  let nextId = 1;

  const matches = (row: EventRow, filter: EventFilter): boolean =>
    (filter.types === undefined || filter.types.includes(row.type)) &&
    (filter.taskId === undefined || row.taskId === filter.taskId);

  return {
    transaction(fn) {
      const saved = { length: rows.length, nextId, snapshots: new Map(snapshots) };
      try {
        return fn();
      } catch (error) {
        rows.length = saved.length;
        nextId = saved.nextId;
        snapshots = saved.snapshots;
        throw error;
      }
    },

    insertEvents(newRows: readonly NewEventRow[]) {
      return newRows.map((row) => {
        const stored: EventRow = { ...row, id: nextId };
        nextId += 1;
        rows.push(stored);
        return { ...stored };
      });
    },

    readSince(afterId, filter, limit) {
      const out: EventRow[] = [];
      for (const row of rows) {
        if (out.length >= limit) break;
        if (row.id > afterId && matches(row, filter)) out.push({ ...row });
      }
      return out;
    },

    getSnapshot(projection) {
      const row = snapshots.get(projection);
      return row === undefined ? undefined : { ...row };
    },

    putSnapshot(row) {
      snapshots.set(row.projection, { ...row });
    },
  };
};
