import { asc, desc } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import type { ProjectSummary } from "@kdsah-hq/shared";
import type { GlobalDb } from "../../storage/global/open-global-db.js";
import { projects } from "../../storage/global/schema.js";

/** `GET /api/projects` (§2.3). Also the CLI's discovery ping. P0-06 adds registration. */
export const registerProjectRoutes = (app: FastifyInstance, globalDb: GlobalDb): void => {
  app.get("/api/projects", (_request, reply) => {
    const rows = globalDb.db
      .select()
      .from(projects)
      .orderBy(desc(projects.priority), asc(projects.createdAt))
      .all();
    const body: ProjectSummary[] = rows.map((row) => ({
      id: row.id,
      name: row.name,
      repoRoot: row.repoRoot,
      ...(row.remoteUrl === null ? {} : { remoteUrl: row.remoteUrl }),
      ...(row.provider === null ? {} : { provider: row.provider }),
      status: row.status,
      priority: row.priority,
      createdAt: row.createdAt,
    }));
    return reply.send(body);
  });
};
