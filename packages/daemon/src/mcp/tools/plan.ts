import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { HqError, listWorkers, readPlan, type ReadPlanInput, type TaskRow } from "@kdsah-hq/shared";
import { ok, type Guard, type ToolContext } from "./common.js";

/** Task states in which a task still occupies its assignee (§2.1). */
const ACTIVE = new Set(["assigned", "in_progress", "checks", "gates", "ready_to_merge", "blocked"]);

const taskSummary = (t: TaskRow) => ({
  taskId: t.id,
  title: t.title,
  role: t.role,
  status: t.status,
  size: t.size,
  needs: t.needs,
  ...(t.assignee === undefined ? {} : { assignee: t.assignee }),
  ...(t.prNumber === undefined ? {} : { prNumber: t.prNumber }),
});

/** `read_plan` (all, read-only) and `list_workers` (lead) (§1.8). */
export const registerPlanTools = (server: McpServer, ctx: ToolContext, guarded: Guard): void => {
  const { runtime } = ctx.caller;

  server.registerTool(
    "read_plan",
    {
      description:
        "Returns the milestones and their tasks (read-only). Pass milestoneId for one milestone.",
      inputSchema: readPlan.shape,
    },
    guarded("read_plan", ({ milestoneId }: ReadPlanInput) => {
      const milestones = Object.values(runtime.engine.state("milestones")).sort(
        (a, b) => a.position - b.position,
      );
      if (milestoneId !== undefined && !milestones.some((m) => m.id === milestoneId)) {
        throw new HqError("NOT_FOUND", `Milestone ${milestoneId} does not exist`, {
          fix: "Call read_plan without milestoneId to see every milestone.",
        });
      }
      const tasks = Object.values(runtime.engine.state("tasks"));
      return ok({
        milestones: milestones
          .filter((m) => milestoneId === undefined || m.id === milestoneId)
          .map((m) => ({
            milestoneId: m.id,
            title: m.title,
            status: m.status,
            acceptance: m.acceptance,
            tasks: tasks
              .filter((t) => t.milestoneId === m.id)
              .sort((a, b) => a.id.localeCompare(b.id, "en", { numeric: true }))
              .map(taskSummary),
          })),
      });
    }),
  );

  server.registerTool(
    "list_workers",
    {
      description: "Lead only: the team with each member's role, CLI, status and current load.",
      inputSchema: listWorkers.shape,
    },
    guarded("list_workers", () => {
      const tasks = Object.values(runtime.engine.state("tasks"));
      const workers = Object.values(runtime.engine.state("agents"))
        .filter((a) => a.status !== "stopped")
        .map((a) => {
          const active = tasks.filter((t) => t.assignee === a.id && ACTIVE.has(t.status));
          return {
            agentId: a.id,
            name: a.name,
            role: a.role,
            cli: a.cli,
            status: a.status,
            activeTasks: active.map((t) => t.id),
          };
        });
      return ok({ workers });
    }),
  );
};
