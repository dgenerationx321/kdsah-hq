import {
  fromEventRow,
  type EventFilter,
  type EventStorage,
  type StoredEvent,
} from "@kdsah-hq/shared";

export const DEFAULT_PAGE_SIZE = 500;

/**
 * Events with id > `afterId`, ascending, read in pages so no storage cursor stays open while the
 * caller works. Events appended during iteration can appear in later pages.
 */
export function* readEvents(
  storage: EventStorage,
  afterId: number,
  filter: EventFilter = {},
  pageSize = DEFAULT_PAGE_SIZE,
): Generator<StoredEvent> {
  let cursor = afterId;
  for (;;) {
    const rows = storage.readSince(cursor, filter, pageSize);
    for (const row of rows) yield fromEventRow(row);
    const last = rows.at(-1);
    if (last === undefined || rows.length < pageSize) return;
    cursor = last.id;
  }
}
