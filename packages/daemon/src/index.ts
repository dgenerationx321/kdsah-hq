export const PACKAGE_NAME = "@kdsah-hq/daemon";

export { ensureHome, resolveHome, type HqHome } from "./home.js";
export {
  DEFAULT_PORT,
  startDaemon,
  type RunningDaemon,
  type StartDaemonOptions,
} from "./lifecycle/daemon.js";
export { discoverDaemon, pingDaemon, type Discovery } from "./lifecycle/discover.js";
export { checkDaemonVersion, compareVersions } from "./lifecycle/version.js";
export { openGlobalDb, type GlobalDb } from "./storage/global/open-global-db.js";
export { openProjectDb, type ProjectDb } from "./storage/sqlite/open-project-db.js";
export { createSqliteProjectionSink } from "./storage/sqlite/projection-sink.js";
