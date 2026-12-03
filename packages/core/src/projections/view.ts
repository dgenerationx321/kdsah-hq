import type { StoredEvent } from "@kdsah-hq/shared";
import { pruneSettled, type Registrations, type Rows, type StateOf } from "./engine.js";
import { HQ_PROJECTIONS, type HqProjections } from "./index.js";

/**
 * The projections a client keeps (ADR 0048): all of HQ's except internal bookkeeping no screen shows
 * (where a transcript was read up to, the highest task number per milestone).
 */
const INTERNAL = new Set(["usageOffsets", "taskNumbers"]);
export type UiProjections = Omit<HqProjections, "usageOffsets" | "taskNumbers">;
export const UI_PROJECTIONS = Object.fromEntries(
  Object.entries(HQ_PROJECTIONS).filter(([name]) => !INTERNAL.has(name)),
) as UiProjections;

export type ViewState<R extends Registrations> = { [K in keyof R]: StateOf<R[K]> };

/** Why a view can no longer follow the stream: the client takes a new snapshot. */
export type Divergence =
  | { kind: "gap"; expected: number; got: number }
  | { kind: "illegal"; eventId: number; reason: string };

export interface ProjectionView<R extends Registrations> {
  readonly lastEventId: number;
  state<K extends keyof R & string>(name: K): StateOf<R[K]>;
  /** Every projection's state (a new object only when something changed). */
  all(): ViewState<R>;
  /**
   * Applies events after `lastEventId`, in order; older ones are skipped (a replay overlap). Returns the
   * names of the projections that changed, or the divergence that stopped it (state is left as it was
   * before the batch).
   */
  apply(
    events: readonly StoredEvent[],
  ): { changed: (keyof R & string)[] } | { diverged: Divergence };
}

/**
 * A pure view of the projections (ADR 0048), seeded from a snapshot and moved forward with events:
 * the same `apply` functions and the same pruning of settled rows (ADR 0008) as the daemon's engine,
 * without storage, snapshots or table writes — so the browser shows exactly what the daemon decided.
 */
export const createProjectionView = <R extends Registrations>(
  registrations: R,
  seed: { lastEventId: number; state: Partial<{ [K in keyof R]: Rows }> },
): ProjectionView<R> => {
  const names = Object.keys(registrations) as (keyof R & string)[];
  let states = Object.fromEntries(
    names.map((name) => [name, seed.state[name] ?? registrations[name]?.initial ?? {}]),
  ) as Record<keyof R & string, Rows>;
  let lastEventId = seed.lastEventId;
  let snapshot: ViewState<R> = states as ViewState<R>;

  return {
    get lastEventId() {
      return lastEventId;
    },
    state: (name) => states[name] as StateOf<R[typeof name]>,
    all: () => snapshot,
    apply(events) {
      const next = { ...states };
      const changed = new Set<keyof R & string>();
      let id = lastEventId;
      for (const event of events) {
        if (event.id <= id) continue;
        if (event.id !== id + 1)
          return { diverged: { kind: "gap", expected: id + 1, got: event.id } };
        for (const name of names) {
          const registration = registrations[name];
          if (registration === undefined) continue;
          const before = next[name];
          let after: Rows;
          try {
            after = registration.projection.apply(before, event);
          } catch (error) {
            const reason = error instanceof Error ? error.message : String(error);
            return { diverged: { kind: "illegal", eventId: event.id, reason } };
          }
          if (after === before) continue;
          next[name] = after;
          changed.add(name);
        }
        id = event.id;
      }
      // Settled rows leave once per batch, as the engine prunes once per append (ADR 0008).
      for (const name of changed) {
        const registration = registrations[name];
        if (registration !== undefined) {
          next[name] = pruneSettled(registration, states[name], next[name]).state;
        }
      }
      lastEventId = id;
      if (changed.size > 0) {
        states = next;
        snapshot = next as ViewState<R>;
      }
      return { changed: [...changed] };
    },
  };
};
