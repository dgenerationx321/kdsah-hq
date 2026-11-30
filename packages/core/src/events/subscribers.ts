import type { Logger, StoredEvent } from "@kdsah-hq/shared";

export interface SubscriberHub {
  add(fn: (e: StoredEvent) => void): () => void;
  /** Delivers committed events in order. Safe to call from inside a subscriber. */
  deliver(events: readonly StoredEvent[]): void;
}

/**
 * Ordered, re-entrancy-safe delivery. If a subscriber appends while events are being delivered, the
 * new events are queued behind the current ones, so every subscriber sees ids strictly in order.
 * A throwing subscriber is logged and skipped; it never breaks the append or other subscribers.
 */
export const createSubscriberHub = (logger?: Logger): SubscriberHub => {
  const subscribers = new Set<(e: StoredEvent) => void>();
  const queue: StoredEvent[] = [];
  let delivering = false;

  const drain = (): void => {
    delivering = true;
    try {
      for (let event = queue.shift(); event !== undefined; event = queue.shift()) {
        for (const fn of [...subscribers]) {
          try {
            fn(event);
          } catch (error) {
            logger?.error(
              { err: error, eventId: event.id, type: event.type },
              "event subscriber threw; skipped",
            );
          }
        }
      }
    } finally {
      delivering = false;
    }
  };

  return {
    add(fn) {
      subscribers.add(fn);
      return () => {
        subscribers.delete(fn);
      };
    },
    deliver(events) {
      queue.push(...events);
      if (!delivering) drain();
    },
  };
};
