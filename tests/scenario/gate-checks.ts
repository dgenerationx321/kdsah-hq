import { expect } from "vitest";
import {
  createEventStore,
  createProjectionEngine,
  replayFromZero,
  withSnapshotEvery,
} from "@kdsah-hq/core";
import { createSqliteProjectionSink, mintAgentToken, openProjectDb } from "@kdsah-hq/daemon";
import { parseEvent, type HqEvent } from "@kdsah-hq/shared";
import { EVENT_FIXTURES } from "@kdsah-hq/shared/testing";

/**
 * The gate's daemon snapshots every few events, so a restart really rebuilds from a snapshot plus a
 * tail (production keeps each projection's own, much larger interval).
 */
export const SNAPSHOT_EVERY = 3;
const REGISTRATIONS = withSnapshotEvery(SNAPSHOT_EVERY);
const PROJECTIONS = Object.keys(REGISTRATIONS) as (keyof typeof REGISTRATIONS)[];
/** Events appended by `seedAgentAndTask`. */
const SEED_EVENTS = 3;

const ev = (type: keyof typeof EVENT_FIXTURES, overrides: Record<string, unknown> = {}): HqEvent =>
  parseEvent({ ...EVENT_FIXTURES[type], ...overrides });

const clock = { now: () => new Date() };

/** No scheduler or lead in Phase 0 (OQ-1): the hired agent and its assigned task are seeded as events. */
export const seedAgentAndTask = (dbPath: string, branch: string): void => {
  const db = openProjectDb(dbPath);
  try {
    const engine = createProjectionEngine({
      storage: db.storage,
      registrations: REGISTRATIONS,
      sink: createSqliteProjectionSink(db.db),
    });
    engine.rebuild();
    createEventStore({ storage: db.storage, clock, participants: [engine.participant] }).appendMany(
      [
        ev("agent.hired", { tokenHash: mintAgentToken().tokenHash }),
        ev("task.created"),
        ev("task.assigned", { branch }),
      ],
      { actor: "hq" },
    );
  } finally {
    db.close();
  }
};

/**
 * The database half of "resumes correctly" (phase-0.md §1), on a stopped daemon's `project.db`: task
 * done, no duplicate facts, every Inbox item resolved, snapshots really written and the state rebuilt
 * from them plus the tail equal to a replay of every event from id 1 (which applies the §2.1 transition
 * rules and throws on an illegal one), and the incrementally written tables agree.
 */
export const assertDbResumedCorrectly = (dbPath: string): void => {
  const db = openProjectDb(dbPath);
  try {
    const store = createEventStore({ storage: db.storage, clock });
    const events = [...store.since(0)];
    const count = (type: string): number => events.filter((e) => e.type === type).length;
    expect(count("pr.opened")).toBe(1);
    expect(count("pr.merged")).toBe(1);
    expect(count("task.assigned")).toBe(1);

    const lastId = events.at(-1)?.id ?? 0;
    for (const name of PROJECTIONS) {
      // Without a snapshot the comparison below would be a replay compared with itself. The seed's
      // own snapshot (after its first events) does not count: the daemon must have written later ones.
      const snapshotAt = db.storage.getSnapshot(name)?.lastEventId ?? 0;
      expect(snapshotAt, `${name} snapshot`).toBeGreaterThan(SEED_EVENTS);
      expect(lastId - snapshotAt, `${name} snapshot age`).toBeLessThan(SNAPSHOT_EVERY);
    }
    const engine = createProjectionEngine({ storage: db.storage, registrations: REGISTRATIONS });
    engine.rebuild();
    const replayed = replayFromZero(REGISTRATIONS, events);
    for (const name of PROJECTIONS) {
      expect(engine.state(name), name).toEqual(replayed[name]);
    }

    expect(engine.state("tasks")["M1-T01"]?.status).toBe("done");
    expect(Object.values(engine.state("actions")).every((a) => a.status === "resolved")).toBe(true);
    const tableStatus = db.sqlite.prepare("SELECT status FROM tasks WHERE id = 'M1-T01'").get();
    expect(tableStatus).toEqual({ status: "done" });
  } finally {
    db.close();
  }
};

/** How many times HQ (re)started an agent session. */
export const countRestarts = (dbPath: string): number => {
  const db = openProjectDb(dbPath);
  try {
    const store = createEventStore({ storage: db.storage, clock });
    return [...store.since(0, { types: ["agent.state"] })].filter(
      (e) => e.type === "agent.state" && e.restarted === true,
    ).length;
  } finally {
    db.close();
  }
};
