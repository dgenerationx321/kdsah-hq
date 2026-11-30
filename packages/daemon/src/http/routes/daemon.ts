import type { FastifyInstance } from "fastify";

/**
 * `POST /api/daemon/shutdown` (ADR 0004): graceful stop for `npx kdsah-hq stop` on every OS.
 * Local CLI token only. The stop is scheduled when the response ends — `close` fires whether the
 * reply was fully sent or the client hung up early — so an accepted stop always happens.
 */
export const registerDaemonRoutes = (app: FastifyInstance, onShutdown: () => void): void => {
  app.post("/api/daemon/shutdown", { config: { auth: "local" } }, (_request, reply) => {
    reply.raw.once("close", () => {
      setImmediate(onShutdown);
    });
    return reply.code(202).send({ stopping: true });
  });
};
