export const PACKAGE_NAME = "@kdsah-hq/daemon";

export { openProjectDb, type ProjectDb } from "./storage/sqlite/open-project-db.js";
export { createSqliteProjectionSink } from "./storage/sqlite/projection-sink.js";
