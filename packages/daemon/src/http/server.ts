import Fastify, { type FastifyBaseLogger, type FastifyInstance } from "fastify";
import type { Logger as Pino } from "pino";
import type { GlobalDb } from "../storage/global/open-global-db.js";
import { registerAuth, type DaemonTokens } from "./auth.js";
import { registerErrorHandling } from "./errors.js";
import { registerDaemonRoutes } from "./routes/daemon.js";
import { registerProjectRoutes } from "./routes/projects.js";

export interface ServerDeps {
  logger: Pino;
  tokens: DaemonTokens;
  /** The bound port (known only after listen when port 0 is used). */
  port: () => number;
  globalDb: GlobalDb;
  onShutdown: () => void;
}

/** The daemon's HTTP API (§2.3). Routes are added task by task; this is the Phase 0 core. */
export const buildServer = (deps: ServerDeps): FastifyInstance => {
  const loggerInstance: FastifyBaseLogger = deps.logger;
  const app: FastifyInstance = Fastify({
    loggerInstance,
    // The CLI and UI send small JSON bodies; uploads (PRD files) get their own limit later.
    bodyLimit: 1024 * 1024,
  });
  registerErrorHandling(app);
  registerAuth(app, deps.tokens, deps.port);
  registerProjectRoutes(app, deps.globalDb);
  registerDaemonRoutes(app, deps.onShutdown);
  return app;
};
