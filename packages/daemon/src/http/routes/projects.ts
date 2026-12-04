import type { FastifyInstance } from "fastify";
import { overBudget } from "@kdsah-hq/core";
import {
  HqError,
  hqErrorFromZod,
  EventsQuerySchema,
  MessagesQuerySchema,
  RegisterProjectBodySchema,
  type EventsPage,
  type LimitsView,
  type MessagesPage,
  type ProjectListItem,
  type AgentView,
  type ProjectSnapshot,
  type RegisterProjectConflict,
  type RegisterProjectResult,
} from "@kdsah-hq/shared";
import { redactEvent, toAgentView } from "../../agents/view.js";
import { limitsView, lobbyLine } from "../../projects/lobby.js";
import { eventsBefore, messagesBefore } from "../../storage/sqlite/history-queries.js";
import { budgetStatus } from "../../cost/status.js";
import type { ProjectRegistry } from "../../projects/registry.js";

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
  /** Agents running on this machine (ADR 0045); absent: computed over every project, no limit known. */
  limits?: () => LimitsView,
): void => {
  // Each project with its Lobby line (ADR 0045); older clients read only the summary fields.
  app.get("/api/projects", (request, reply) => {
    // One project whose database cannot be opened must not hide the others.
    const items: ProjectListItem[] = registry.list().map((project) => {
      try {
        return { ...project, lobby: lobbyLine(registry.runtime(project.id)) };
      } catch (error) {
        request.log.warn(
          { err: error, projectId: project.id },
          "could not read a project's figures",
        );
        return project;
      }
    });
    return reply.send(items);
  });

  app.get("/api/limits", (): LimitsView =>
    limits === undefined
      ? limitsView(
          registry,
          registry.list().map((p) => p.id),
          0,
        )
      : limits(),
  );

  app.get<{ Params: IdParams }>("/api/projects/:id/events", (request) => {
    const project = registry.get(request.params.id);
    const query = EventsQuerySchema.safeParse(request.query);
    if (!query.success) {
      throw hqErrorFromZod("VALIDATION_FAILED", "The events query is not valid", query.error);
    }
    const page = eventsBefore(registry.runtime(project.id).db, query.data.before, query.data.limit);
    const body: EventsPage = { ...page, events: page.events.map(redactEvent) };
    return body;
  });

  app.get<{ Params: IdParams }>("/api/projects/:id/messages", (request): MessagesPage => {
    const project = registry.get(request.params.id);
    const query = MessagesQuerySchema.safeParse(request.query);
    if (!query.success) {
      throw hqErrorFromZod("VALIDATION_FAILED", "The messages query is not valid", query.error);
    }
    const { agent, thread, before, limit } = query.data;
    return messagesBefore(registry.runtime(project.id).db, {
      limit,
      ...(agent === undefined ? {} : { agent }),
      ...(thread === undefined ? {} : { thread }),
      ...(before === undefined ? {} : { before }),
    });
  });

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
        {
          fix: "Raise the limit in Settings (PUT /api/projects/:id/settings), then resume the project.",
        },
      );
    }
    return reply.send(registry.resume(id));
  });

  app.get<{ Params: IdParams }>("/api/projects/:id/snapshot", (request, reply) => {
    const project = registry.get(request.params.id);
    const runtime = registry.runtime(project.id);
    const state = runtime.engine.state.bind(runtime.engine);
    const agents: Record<string, AgentView> = {};
    for (const [id, row] of Object.entries(runtime.engine.state("agents"))) {
      agents[id] = toAgentView(row);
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
      networkBlocked: { ...state("networkBlocked") },
      sessions: sessionsOf(project.id),
      allowlists: allowlistsOf(project.id),
      networkConfigError: networkErrorOf(project.id),
      milestones: { ...state("milestones") },
      milestoneReviews: { ...state("milestoneReviews") },
      spec: state("spec").current ?? null,
      teamProposals: { ...state("teamProposals") },
      approvedTeam: state("approvedTeam").current ?? null,
      draftMilestones: { ...state("draftMilestones") },
      draftTasks: { ...state("draftTasks") },
      planChanges: { ...state("planChanges") },
      priorities: { ...state("priorities") },
      gateRuns: { ...state("gateRuns") },
      costs: { ...state("costs") },
      signins: { ...state("signins") },
      watchdog: { ...state("watchdog") },
      settings: state("settings").current ?? null,
      projectStatus: state("projectStatus").current ?? null,
    };
    return reply.send(body);
  });
};
