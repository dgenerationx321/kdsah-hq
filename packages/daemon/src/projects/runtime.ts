import { mkdirSync } from "node:fs";
import {
  createEventStore,
  createProjectionEngine,
  HQ_PROJECTIONS,
  withSnapshotEvery,
  type HqProjections,
  type ProjectionEngine,
} from "@kdsah-hq/core";
import type { Clock, EventStore, Logger } from "@kdsah-hq/shared";
import type { HqHome } from "../home.js";
import { openProjectDb, type ProjectDb } from "../storage/sqlite/open-project-db.js";
import { createSqliteProjectionSink } from "../storage/sqlite/projection-sink.js";

/** One open project (§1.3 "core engine · one per project"): its database, events and projections. */
export interface ProjectRuntime {
  projectId: string;
  store: EventStore;
  engine: ProjectionEngine<HqProjections>;
  db: ProjectDb;
  /** The clock events are stamped with (ADR 0087: time checks compare against it). */
  clock: Clock;
  lastEventId(): number;
  close(): void;
}

export const openProjectRuntime = (deps: {
  home: HqHome;
  projectId: string;
  clock: Clock;
  logger: Logger;
  /** Overrides every projection's snapshot interval (tests). */
  snapshotEvery?: number;
}): ProjectRuntime => {
  const { home, projectId, clock } = deps;
  for (const dir of [
    home.projectDir(projectId),
    home.projectLogsDir(projectId),
    home.agentsDir(projectId),
  ]) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  const logger = deps.logger.child({ projectId });
  const db = openProjectDb(home.projectDb(projectId));
  try {
    const engine = createProjectionEngine({
      storage: db.storage,
      registrations:
        deps.snapshotEvery === undefined ? HQ_PROJECTIONS : withSnapshotEvery(deps.snapshotEvery),
      sink: createSqliteProjectionSink(db.db),
      logger,
    });
    engine.rebuild();
    const store = createEventStore({
      storage: db.storage,
      clock,
      logger,
      participants: [engine.participant],
    });
    const lastId = db.sqlite.prepare("SELECT COALESCE(MAX(id), 0) AS id FROM events");
    return {
      projectId,
      store,
      engine,
      db,
      clock,
      lastEventId: () => (lastId.get() as { id: number }).id,
      close: () => {
        db.close();
      },
    };
  } catch (error) {
    db.close();
    throw error;
  }
};
