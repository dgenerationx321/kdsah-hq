import type { FastifyInstance } from "fastify";
import { runSetupChecks, type CheckEnv } from "../../setup/checks.js";

/** `GET /api/setup/checks` (§2.3): OS prerequisite checks with fix commands. */
export const registerSetupRoutes = (app: FastifyInstance, env?: () => CheckEnv): void => {
  app.get("/api/setup/checks", async () => runSetupChecks(env?.()));
};
