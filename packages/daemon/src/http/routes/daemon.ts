import type { FastifyInstance } from "fastify";
import { requireLocal } from "../auth.js";

/**
 * `POST /api/daemon/shutdown` (ADR 0004): graceful stop for `npx kdsah-hq stop` on every OS.
 * Answers first, then stops, so the CLI gets a reply.
 */
export const registerDaemonRoutes = (app: FastifyInstance, onShutdown: () => void): void => {
  app.post("/api/daemon/shutdown", (request, reply) => {
    requireLocal(request);
    reply.raw.once("finish", () => {
      setImmediate(onShutdown);
    });
    return reply.code(202).send({ stopping: true });
  });
};
