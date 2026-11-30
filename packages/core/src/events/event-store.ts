import {
  fromEventRow,
  HqError,
  isHqError,
  parseEvent,
  toEventRow,
  type Actor,
  type Clock,
  type EventStorage,
  type EventStore,
  type HqEvent,
  type Logger,
  type StoredEvent,
} from "@kdsah-hq/shared";
import { DEFAULT_PAGE_SIZE, readEvents } from "./read.js";
import { createSubscriberHub } from "./subscribers.js";

/**
 * Takes part in every append. The projection engine is one: it rejects illegal transitions, writes
 * table rows in the same transaction, and updates in-memory state only after commit.
 */
export interface AppendParticipant {
  /** Inside the transaction, after insert. Throw to reject the whole append. */
  stage(stored: readonly StoredEvent[]): void;
  /** After commit, before subscribers run. */
  commit(): void;
  /** After rollback (including a failed commit). */
  abort(): void;
}

export interface EventStoreDeps {
  storage: EventStorage;
  clock: Clock;
  logger?: Logger;
  participants?: readonly AppendParticipant[];
  /** Rows read per page in `since()`. */
  pageSize?: number;
}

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
  const { storage, clock, logger, participants = [], pageSize = DEFAULT_PAGE_SIZE } = deps;
  const hub = createSubscriberHub(logger);

  const write = (events: readonly HqEvent[], actor: Actor, at: string): StoredEvent[] => {
    const valid = validateAll(events);
    let stored: StoredEvent[];
    try {
      stored = storage.transaction(() => {
        const rows = storage.insertEvents(valid.map((event) => toEventRow(event, { at, actor })));
        const committed = rows.map(fromEventRow);
        for (const participant of participants) participant.stage(committed);
        return committed;
      });
    } catch (error) {
      for (const participant of participants) participant.abort();
      throw error;
    }
    for (const participant of participants) participant.commit();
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

    since(id, filter = {}) {
      return readEvents(storage, id, filter, pageSize);
    },

    subscribe(fn) {
      return hub.add(fn);
    },
  };
};
