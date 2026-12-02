import type { FastifyInstance } from "fastify";
import { overBudget } from "@kdsah-hq/core";
import {
  HqError,
  hqErrorFromZod,
  RegisterProjectBodySchema,
  type AgentRow,
  type AgentView,
  type ProjectSnapshot,
  type RegisterProjectConflict,
  type RegisterProjectResult,
} from "@kdsah-hq/shared";
import { budgetStatus } from "../../cost/status.js";
import type { ProjectRegistry } from "../../projects/registry.js";

/** The token hash stays inside the daemon (§1.13); clients get everything else. */
const toView = (row: AgentRow): AgentView => {
  const view: Partial<AgentRow> = { ...row };
  delete view.tokenHash;
  return view as AgentView;
};

interface IdParams {
  id: string;
}

/** Project routes (§2.3): list, register, pause/resume, snapshot. */
export const registerProjectRoutes = (
  app: FastifyInstance,
  registry: ProjectRegistry,
  /** Where a project's agents run, for the snapshot (ADR 0012); null when none are run. */
  sessionsOf: (projectId: string) => ProjectSnapshot["sessions"] = () => null,
  allowlistsOf: (projectId: string) => ProjectSnapshot["allowlists"] = () => ({}),
  networkErrorOf: (projectId: string) => string | null = () => null,
): void => {
  app.get("/api/projects", (_request, reply) => reply.send(registry.list()));

  app.post("/api/projects", async (request, reply) => {
    const parsed = RegisterProjectBodySchema.safeParse(request.body);
    if (!parsed.success) {
      throw hqErrorFromZod("VALIDATION_FAILED", "Project registration is not valid", parsed.error);
    }
    const outcome = await registry.register(parsed.data);
    if (outcome.kind === "conflict") {
      const body: RegisterProjectConflict = {
        code: "PROJECT_REMOTE_EXISTS",
        message:
          outcome.reason === "same-id"
            ? `This folder is another copy of project ${outcome.existing.id} (${outcome.existing.repoRoot})`
            : `Project ${outcome.existing.id} (${outcome.existing.repoRoot}) already uses this remote`,
        existingId: outcome.existing.id as RegisterProjectConflict["existingId"],
        options: ["open-existing", "create-new"],
      };
      return reply.code(409).send(body);
    }
    const body: RegisterProjectResult = {
      project: outcome.project,
      created: outcome.kind === "created",
    };
    return reply.code(outcome.kind === "created" ? 201 : 200).send(body);
  });

  app.post<{ Params: IdParams }>("/api/projects/:id/pause", (request, reply) =>
    reply.send(registry.pause(request.params.id)),
  );

  app.post<{ Params: IdParams }>("/api/projects/:id/resume", (request, reply) => {
    // A spent budget keeps the project paused until its limit is raised (ADR 0032 §5).
    const { id } = registry.get(request.params.id);
    const status = budgetStatus(registry.runtime(id), registry.config(id));
    const spent = overBudget(status);
    if (spent !== undefined) {
      throw new HqError(
        "CONFLICT",
        spent === "daily" ? "Today's budget is spent (UTC day)" : "The project budget is spent",
        { fix: "Raise the limit in .kdsah-hq/project.json, then resume the project." },
      );
    }
    return reply.send(registry.resume(id));
  });

  app.get<{ Params: IdParams }>("/api/projects/:id/snapshot", (request, reply) => {
    const project = registry.get(request.params.id);
    const runtime = registry.runtime(project.id);
    const agents: Record<string, AgentView> = {};
    for (const [id, row] of Object.entries(runtime.engine.state("agents"))) {
      agents[id] = toView(row);
    }
    const body: ProjectSnapshot = {
      project,
      lastEventId: runtime.lastEventId(),
      tasks: { ...runtime.engine.state("tasks") },
      agents,
      pullRequests: { ...runtime.engine.state("pullRequests") },
      actions: { ...runtime.engine.state("actions") },
      messages: { ...runtime.engine.state("messages") },
      accessRequests: { ...runtime.engine.state("accessRequests") },
      grants: { ...runtime.engine.state("grants") },
      sessions: sessionsOf(project.id),
      allowlists: allowlistsOf(project.id),
      networkConfigError: networkErrorOf(project.id),
    };
    return reply.send(body);
  });
};
