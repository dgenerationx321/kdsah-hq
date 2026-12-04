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
export {
  MIN_NODE_VERSION,
  runSetupChecks,
  suggestedMaxAgents,
  systemCheckEnv,
  type CheckEnv,
} from "./setup/checks.js";
export type { Exec, ExecResult } from "./setup/exec.js";
export {
  createAgentSupervisor,
  type AgentRuntime,
  type AgentSupervisor,
  type AgentWiring,
} from "./agents/supervisor.js";
export { mintAgentToken } from "./agents/tokens.js";
export { readMachineSettings, updateMachineSettings } from "./settings/machine.js";
export { passThroughGateRunner } from "./flow/pass-through-gates.js";
export { provisionWorkspace } from "./workspace/plain.js";
