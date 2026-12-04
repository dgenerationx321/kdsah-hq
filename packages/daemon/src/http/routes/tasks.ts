import type { FastifyInstance } from "fastify";
import { AgentIdSchema, HqError, hqErrorFromZod, TaskIdSchema } from "@kdsah-hq/shared";
import type { AgentSupervisor } from "../../agents/supervisor.js";
import type { ProjectRegistry } from "../../projects/registry.js";

interface TaskParams {
  id: string;
  taskId: string;
}

/**
 * `POST /api/projects/:id/tasks/:taskId/revert` (§1.12, §2.3, ADR 0033): opens a revert PR for a done
 * task's merged PR and puts the task back to `todo`. No passkey — it opens a PR and merges nothing.
 * Also stopping one agent.
 */
export const registerTaskRoutes = (
  app: FastifyInstance,
  registry: ProjectRegistry,
  supervisor: AgentSupervisor | undefined,
): void => {
  /**
   * `GET /api/projects/:id/tasks/:taskId/handoff` (ADR 0053): the task's latest handoff, as `get_my_task`
   * reads it, for the agent drawer. 404 while the task has none.
   */
  app.get<{ Params: TaskParams }>("/api/projects/:id/tasks/:taskId/handoff", (request) => {
    const { id } = registry.get(request.params.id);
    const taskId = TaskIdSchema.safeParse(request.params.taskId);
    if (!taskId.success) {
      throw hqErrorFromZod("VALIDATION_FAILED", "The task id is not valid", taskId.error);
    }
    let latest:
      | {
          taskId: string;
          agentId: string;
          summary: string;
          howToTest: string[];
          risky: string[];
          leftOut: string[];
          at: string;
        }
      | undefined;
    for (const event of registry
      .runtime(id)
      .store.since(0, { types: ["handoff.written"], taskId: taskId.data })) {
      if (event.type === "handoff.written" && event.taskId === taskId.data) {
        latest = {
          taskId: event.taskId,
          agentId: event.agentId,
          summary: event.summary,
          howToTest: event.howToTest,
          risky: event.risky,
          leftOut: event.leftOut,
          at: event.at,
        };
      }
    }
    if (latest === undefined) {
      throw new HqError("NOT_FOUND", `Task ${taskId.data} has no handoff yet`);
    }
    return latest;
  });

  app.post<{ Params: TaskParams }>("/api/projects/:id/tasks/:taskId/revert", async (request) => {
    const { id } = registry.get(request.params.id);
    if (supervisor?.isWired(id) !== true) {
      throw new HqError(
        "CONFLICT",
        "This project's agents and git host are not run by this daemon",
        {
          fix: "Connect the project's git host first (npx kdsah-hq doctor).",
        },
      );
    }
    return supervisor.revertTask(id, request.params.taskId);
  });

  /**
   * `POST /api/projects/:id/agents/:agentId/stop` (§2.3, OQ-30, ADR 0044): the agent leaves the team, its
   * assigned or in-progress tasks go back to todo with their branches kept, and the lead is told. No
   * passkey: it only narrows what HQ does.
   */
  app.post<{ Params: { id: string; agentId: string } }>(
    "/api/projects/:id/agents/:agentId/stop",
    async (request) => {
      const { id } = registry.get(request.params.id);
      if (supervisor?.isWired(id) !== true) {
        throw new HqError("CONFLICT", "This project's agents are not run by this daemon", {
          fix: "Connect the project's git host first (npx kdsah-hq doctor).",
        });
      }
      const agentId = AgentIdSchema.safeParse(request.params.agentId);
      if (!agentId.success) {
        throw hqErrorFromZod("VALIDATION_FAILED", "The agent id is not valid", agentId.error);
      }
      return supervisor.stopAgent(id, agentId.data);
    },
  );
};
