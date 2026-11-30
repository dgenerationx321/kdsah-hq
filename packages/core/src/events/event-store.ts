import {
  fromEventRow,
  HqError,
  isHqError,
  parseEvent,
  toEventRow,
  type Actor,
  type Clock,
  type EventFilter,
  type EventStorage,
  type EventStore,
  type HqEvent,
  type Logger,
  type StoredEvent,
} from "@kdsah-hq/shared";
import { createSubscriberHub } from "./subscribers.js";

/**
 * Runs inside the append transaction, before insert; throwing aborts the append. P0-04 plugs the
 * projection engine in here to reject illegal state transitions.
 */
export type EventGuard = (event: HqEvent, actor: Actor) => void;

export interface EventStoreDeps {
  storage: EventStorage;
  clock: Clock;
  logger?: Logger;
  guards?: readonly EventGuard[];
  /** Rows read per page in `since()`. */
  pageSize?: number;
}

const DEFAULT_PAGE_SIZE = 500;

const validateAll = (events: readonly HqEvent[]): HqEvent[] =>
  events.map((event, index) => {
    try {
      return parseEvent(event);
    } catch (error) {
      if (events.length > 1 && isHqError(error)) {
        throw new HqError(
          "EVENT_INVALID",
          `Event ${String(index)} in the batch is not valid: ${error.message}`,
          { cause: error },
        );
      }
      throw error;
    }
  });

/** The append-only event store (§1.5, §2.2). Pure: all I/O goes through `storage` and `clock`. */
export const createEventStore = (deps: EventStoreDeps): EventStore => {
  const { storage, clock, logger, guards = [], pageSize = DEFAULT_PAGE_SIZE } = deps;
  const hub = createSubscriberHub(logger);

  const write = (events: readonly HqEvent[], actor: Actor, at: string): StoredEvent[] => {
    const valid = validateAll(events);
    const stored = storage.transaction(() => {
      for (const event of valid) for (const guard of guards) guard(event, actor);
      const rows = storage.insertEvents(valid.map((event) => toEventRow(event, { at, actor })));
      return rows.map(fromEventRow);
    });
    hub.deliver(stored);
    return stored;
  };

  return {
    append(event, meta) {
      const [stored] = write([event], meta.actor, meta.at ?? clock.now().toISOString());
      if (stored === undefined) throw new HqError("INTERNAL", "Append stored no event");
      return stored;
    },

    appendMany(events, meta) {
      if (events.length === 0) return [];
      return write(events, meta.actor, clock.now().toISOString());
    },

    /**
     * Events with id > `id`, ascending. Reads in pages so no storage cursor stays open while the
     * caller works; events appended during iteration can therefore appear in later pages.
     */
    *since(id: number, filter: EventFilter = {}): Generator<StoredEvent> {
      let afterId = id;
      for (;;) {
        const rows = storage.readSince(afterId, filter, pageSize);
        for (const row of rows) yield fromEventRow(row);
        const last = rows.at(-1);
        if (last === undefined || rows.length < pageSize) return;
        afterId = last.id;
      }
    },

    subscribe(fn) {
      return hub.add(fn);
    },
  };
};
