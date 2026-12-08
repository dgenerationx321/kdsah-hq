import type { FastifyInstance } from "fastify";
import { sendRegistration } from "./setup.js";
import {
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
} from "@kdsah-hq/shared";
import type { AgentSupervisor } from "../../agents/supervisor.js";
import { redactEvent, toAgentView } from "../../agents/view.js";
import { limitsView, lobbyLine } from "../../projects/lobby.js";
import { eventsBefore, messagesBefore } from "../../storage/sqlite/history-queries.js";
import { pauseProject, resumeProject } from "../../projects/control.js";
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
  /** Runs the project's agents: a pause stops them (ADR 0073). */
  supervisor?: AgentSupervisor,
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
    return sendRegistration(reply, await registry.register(parsed.data));
  });

  app.post<{ Params: IdParams }>("/api/projects/:id/pause", async (request, reply) =>
    reply.send(await pauseProject(registry, supervisor, request.params.id)),
  );

  // A spent budget keeps the project paused until its limit is raised (ADR 0032 §5).
  app.post<{ Params: IdParams }>("/api/projects/:id/resume", (request, reply) =>
    reply.send(resumeProject(registry, supervisor, request.params.id)),
  );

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
      stackDomains: { ...state("stackDomains") },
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
