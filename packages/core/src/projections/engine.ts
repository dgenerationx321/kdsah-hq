import {
  HqError,
  isHqError,
  type EventStorage,
  type Logger,
  type Projection,
  type StoredEvent,
} from "@kdsah-hq/shared";
import type { AppendParticipant } from "../events/event-store.js";
import { readEvents } from "../events/read.js";

/** Every Phase 0 projection state is an immutable map of rows, diffable by reference. */
export type Rows = Readonly<Record<string, object>>;

/** §2.2 `Projection` plus what the spec leaves out: the initial state and the snapshot format. */
export interface ProjectionRegistration<S extends Rows> {
  projection: Projection<S>;
  initial: S;
  /** Bump when the state shape changes; an old snapshot then forces a full replay. */
  version: number;
  /**
   * Rows that are finished (e.g. a delivered message). The engine writes their final value to the
   * projection's table, then drops them from memory and snapshots, so state stays bounded by what is
   * still open (ADR 0008). Only projections with a table may settle rows. Build it with `settledWhen`.
   */
  settled?: (row: object) => boolean;
}

/** Typed builder for `ProjectionRegistration.settled`: the engine passes only this projection's rows. */
export const settledWhen =
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- callers name the row type so the predicate is typed
  <Row extends object>(isSettled: (row: Row) => boolean) =>
    (row: object): boolean =>
      isSettled(row as Row);

export type Registrations = Record<string, ProjectionRegistration<Rows>>;
export type StateOf<T> = T extends ProjectionRegistration<infer S> ? S : never;
export type RowOf<T> = StateOf<T>[string];

export interface RowChange<Row> {
  upserts: Row[];
  deletes: string[];
}

/** Writes one projection's rows to its table, inside the append transaction. */
export interface ProjectionTableSink<Row> {
  write(change: RowChange<Row>): void;
  replaceAll(rows: Row[]): void;
}

/** Table writers per projection; implemented by the daemon (SQLite), optional per projection. */
export type ProjectionSink<R extends Registrations> = {
  [K in keyof R]?: ProjectionTableSink<RowOf<R[K]>>;
};

export interface ProjectionEngine<R extends Registrations> {
  /** Pass to `createEventStore({ participants })`. */
  participant: AppendParticipant;
  /** Loads snapshots and replays the tail. Call once before the first append. */
  rebuild(): void;
  state<K extends keyof R & string>(name: K): StateOf<R[K]>;
}

interface Entry {
  name: string;
  registration: ProjectionRegistration<Rows>;
  sink: ProjectionTableSink<object> | undefined;
  state: Rows;
  lastEventId: number;
  sinceSnapshot: number;
  staged: { state: Rows; lastEventId: number; sinceSnapshot: number } | undefined;
}

const diff = (previous: Rows, next: Rows): RowChange<object> => {
  const upserts: object[] = [];
  for (const [key, row] of Object.entries(next)) if (previous[key] !== row) upserts.push(row);
  const deletes = Object.keys(previous).filter((key) => !(key in next));
  return { upserts, deletes };
};

/** A snapshot's state, or undefined if it is not a JSON object (damaged): never trusted blindly. */
const parseSnapshot = (text: string): Rows | undefined => {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as Rows)
      : undefined;
  } catch {
    return undefined;
  }
};

/**
 * Splits off the rows the projection calls settled (ADR 0008). Only rows that changed from `previous`
 * are checked (open rows were checked when they last changed), and an unchanged state is returned as
 * is, so appends that do not touch a projection cost nothing here.
 */
export const pruneSettled = (
  registration: ProjectionRegistration<Rows>,
  previous: Rows,
  next: Rows,
): { state: Rows; settled: object[] } => {
  const isSettled = registration.settled;
  if (isSettled === undefined || next === previous) return { state: next, settled: [] };
  const settled: object[] = [];
  let kept: Record<string, object> | undefined;
  for (const [key, row] of Object.entries(next)) {
    if (previous[key] === row || !isSettled(row)) continue;
    kept ??= { ...next };
    settled.push(row);
    // eslint-disable-next-line @typescript-eslint/no-dynamic-delete -- a fresh copy, keyed by row id
    delete kept[key];
  }
  return { state: kept ?? next, settled };
};

const applyOne = (entry: Entry, state: Rows, event: StoredEvent, replaying: boolean): Rows => {
  try {
    return entry.registration.projection.apply(state, event);
  } catch (error) {
    if (!replaying && isHqError(error)) throw error;
    const reason = error instanceof Error ? error.message : String(error);
    throw new HqError(
      "INTERNAL",
      `Event ${String(event.id)} (${event.type}) could not be ${replaying ? "replayed" : "applied"} in the ${entry.name} projection: ${reason}`,
      { cause: error },
    );
  }
};

export interface ProjectionEngineDeps<R extends Registrations> {
  storage: EventStorage;
  registrations: R;
  sink?: ProjectionSink<R>;
  logger?: Logger;
}

/**
 * Keeps projections in memory (§2.2), enforces their rules at append time, writes their rows
 * through to tables in the same transaction, snapshots them (ADR 0002) and rebuilds them on start
 * from the latest snapshot plus the events since (§2.5).
 */
export const createProjectionEngine = <R extends Registrations>(
  deps: ProjectionEngineDeps<R>,
): ProjectionEngine<R> => {
  const { storage, registrations, sink = {}, logger } = deps;
  const tableSinks: Partial<Record<string, ProjectionTableSink<object>>> = sink;
  const entries: Entry[] = Object.entries(registrations).map(([name, registration]) => ({
    name,
    registration,
    sink: tableSinks[name],
    state: registration.initial,
    lastEventId: 0,
    sinceSnapshot: 0,
    staged: undefined,
  }));
  let ready = false;

  const participant: AppendParticipant = {
    stage(stored) {
      if (!ready) throw new HqError("INTERNAL", "Projections must be rebuilt before appending");
      const last = stored.at(-1);
      if (last === undefined) return;
      for (const entry of entries) {
        let state = entry.state;
        for (const event of stored) state = applyOne(entry, state, event, false);
        let sinceSnapshot = entry.sinceSnapshot + stored.length;
        // Settled rows reach the table with their final value, then leave memory (ADR 0008).
        if (state !== entry.state) entry.sink?.write(diff(entry.state, state));
        state = pruneSettled(entry.registration, entry.state, state).state;
        if (sinceSnapshot >= entry.registration.projection.snapshotEvery) {
          storage.putSnapshot({
            projection: entry.name,
            lastEventId: last.id,
            version: entry.registration.version,
            state: JSON.stringify(state),
            at: last.at,
          });
          sinceSnapshot = 0;
        }
        entry.staged = { state, lastEventId: last.id, sinceSnapshot };
      }
    },
    commit() {
      for (const entry of entries) {
        if (entry.staged === undefined) continue;
        entry.state = entry.staged.state;
        entry.lastEventId = entry.staged.lastEventId;
        entry.sinceSnapshot = entry.staged.sinceSnapshot;
        entry.staged = undefined;
      }
    },
    abort() {
      for (const entry of entries) entry.staged = undefined;
    },
  };

  const rebuild = (): void => {
    const replace: Entry[] = [];
    for (const entry of entries) {
      const snapshot = storage.getSnapshot(entry.name);
      const restored =
        snapshot?.version === entry.registration.version
          ? parseSnapshot(snapshot.state)
          : undefined;
      if (snapshot !== undefined && restored !== undefined) {
        entry.state = restored;
        entry.lastEventId = snapshot.lastEventId;
      } else {
        entry.state = entry.registration.initial;
        entry.lastEventId = 0;
        if (snapshot !== undefined) {
          // Format changed or snapshot damaged: replay everything and rewrite the table, which may
          // have been written by older projection logic. Without any snapshot the table is
          // already consistent (written in the append transaction), so it is left alone.
          logger?.warn(
            {
              projection: entry.name,
              from: snapshot.version,
              to: entry.registration.version,
              damaged: snapshot.version === entry.registration.version,
            },
            "projection snapshot unusable; replaying all events",
          );
          replace.push(entry);
        }
      }
      entry.sinceSnapshot = 0;
      entry.staged = undefined;
    }
    const from = entries.length === 0 ? 0 : Math.min(...entries.map((entry) => entry.lastEventId));
    // Rows settled while replaying a table that is being rewritten still belong in that table.
    const archived = new Map<Entry, object[]>(replace.map((entry) => [entry, []]));
    for (const event of readEvents(storage, from)) {
      for (const entry of entries) {
        if (event.id <= entry.lastEventId) continue;
        const pruned = pruneSettled(
          entry.registration,
          entry.state,
          applyOne(entry, entry.state, event, true),
        );
        entry.state = pruned.state;
        archived.get(entry)?.push(...pruned.settled);
        entry.lastEventId = event.id;
        entry.sinceSnapshot += 1;
      }
    }
    if (replace.some((entry) => entry.sink !== undefined)) {
      storage.transaction(() => {
        for (const entry of replace) {
          entry.sink?.replaceAll([...(archived.get(entry) ?? []), ...Object.values(entry.state)]);
        }
      });
    }
    ready = true;
  };

  return {
    participant,
    rebuild,
    state(name) {
      const entry = entries.find((e) => e.name === name);
      if (entry === undefined) throw new HqError("NOT_FOUND", `No projection named ${name}`);
      return entry.state as StateOf<R[typeof name]>;
    },
  };
};

/** Pure replay of every event from the start; used to check snapshot + tail gives the same state. */
export const replayFromZero = <R extends Registrations>(
  registrations: R,
  events: Iterable<StoredEvent>,
): { [K in keyof R]: StateOf<R[K]> } => {
  const states: Record<string, Rows> = {};
  for (const [name, registration] of Object.entries(registrations))
    states[name] = registration.initial;
  for (const event of events) {
    for (const [name, registration] of Object.entries(registrations)) {
      const current = states[name];
      if (current !== undefined)
        states[name] = pruneSettled(
          registration,
          current,
          registration.projection.apply(current, event),
        ).state;
    }
  }
  return states as { [K in keyof R]: StateOf<R[K]> };
};
