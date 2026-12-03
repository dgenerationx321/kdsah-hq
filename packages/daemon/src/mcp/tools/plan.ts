import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  draftMilestone,
  draftTask,
  prioritize,
  reviseTask,
  validatePlan,
  type PlannerOutcome,
  type PlannerState,
} from "@kdsah-hq/core";
import {
  createMilestone,
  createTask,
  HqError,
  listWorkers,
  readPlan,
  setPriority,
  updateTask,
  type CreateMilestoneInput,
  type CreateTaskInput,
  type DraftTask,
  type ReadPlanInput,
  type SetPriorityInput,
  type TaskRow,
  type UpdateTaskInput,
} from "@kdsah-hq/shared";
import { ok, parseInput, refused, type Guard, type ToolContext } from "./common.js";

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

const draftSummary = (t: DraftTask) => ({
  taskId: t.id,
  title: t.title,
  role: t.role,
  size: t.size,
  needs: t.needs,
  body: t.body,
  acceptance: t.acceptance,
  files: t.files,
  shared: t.shared,
  ...(t.implements.length === 0 ? {} : { implements: t.implements }),
  ...(t.sizeReason === undefined ? {} : { sizeReason: t.sizeReason }),
});

const byTaskId = (a: { id: string }, b: { id: string }) =>
  a.id.localeCompare(b.id, "en", { numeric: true });

/** At most this many plan problems go back in one reply (the rest are counted). */
const MAX_PROBLEMS = 30;

/**
 * `read_plan` (all, read-only; the lead also sees its draft and what still blocks it), `list_workers`
 * (lead), and the planner tools `create_milestone`, `create_task`, `update_task`, `set_priority` (lead;
 * §1.8, ADR 0025, 0027, 0034). Every refusal says why; every accepted draft change returns the plan
 * problems still open, so the lead fixes them before proposing the team.
 */
export const registerPlanTools = (server: McpServer, ctx: ToolContext, guarded: Guard): void => {
  const { agent, runtime } = ctx.caller;
  const engine = runtime.engine;

  const plannerState = (): PlannerState => ({
    milestones: engine.state("milestones"),
    draftMilestones: engine.state("draftMilestones"),
    tasks: engine.state("tasks"),
    draftTasks: engine.state("draftTasks"),
    taskNumbers: engine.state("taskNumbers"),
    teamProposals: engine.state("teamProposals"),
    planChanges: engine.state("planChanges"),
    spec: engine.state("spec"),
  });

  /** What still blocks the draft plan, as plain sentences (ADR 0026). */
  const openProblems = () => {
    const all = validatePlan(plannerState()).map((p) => p.message);
    return {
      problems: all.slice(0, MAX_PROBLEMS),
      ...(all.length > MAX_PROBLEMS ? { moreProblems: all.length - MAX_PROBLEMS } : {}),
    };
  };

  /**
   * Records a planner outcome. Deciding and recording run without a pause, so two calls never get the
   * same task number.
   */
  const record = (outcome: PlannerOutcome, reply: (taskId?: string) => Record<string, unknown>) => {
    if ("refused" in outcome) return refused(outcome.refused, outcome.fix);
    runtime.store.appendMany(outcome.events, { actor: agent.id });
    return ok({ ...reply(outcome.taskId), ...openProblems() });
  };

  /** The lead's draft plan (ADR 0025): what it is building, and what still blocks it. */
  const draftView = (milestoneId: string | undefined) => {
    const inScope = (id: string) => milestoneId === undefined || id === milestoneId;
    return {
      milestones: Object.values(engine.state("draftMilestones"))
        .filter((m) => inScope(m.id))
        .sort((a, b) => a.position - b.position)
        .map((m) => ({
          milestoneId: m.id,
          title: m.title,
          goal: m.goal,
          acceptance: m.acceptance,
        })),
      tasks: Object.values(engine.state("draftTasks"))
        .filter((t) => inScope(t.milestoneId))
        .sort(byTaskId)
        .map((t) => ({ milestoneId: t.milestoneId, ...draftSummary(t) })),
      // Changes to approved tasks waiting for the plan-change approval (ADR 0036).
      changes: Object.values(engine.state("planChanges"))
        .filter((c) => inScope(engine.state("tasks")[c.taskId]?.milestoneId ?? ""))
        .sort((a, b) => byTaskId({ id: a.taskId }, { id: b.taskId }))
        .map((c) => ({
          taskId: c.taskId,
          ...(c.cancel === true ? { cancel: true } : { changes: c.changes }),
          reason: c.reason,
        })),
      ...openProblems(),
    };
  };

  server.registerTool(
    "read_plan",
    {
      description:
        "Returns the milestones and their tasks (read-only); the lead also gets its draft plan and what still blocks it. Pass milestoneId for one milestone.",
      inputSchema: readPlan.shape,
    },
    guarded("read_plan", ({ milestoneId }: ReadPlanInput) => {
      const milestones = Object.values(runtime.engine.state("milestones")).sort(
        (a, b) => a.position - b.position,
      );
      const inDraft =
        agent.role === "lead" &&
        milestoneId !== undefined &&
        engine.state("draftMilestones")[milestoneId] !== undefined;
      if (milestoneId !== undefined && !inDraft && !milestones.some((m) => m.id === milestoneId)) {
        throw new HqError("NOT_FOUND", `Milestone ${milestoneId} does not exist`, {
          fix: "Call read_plan without milestoneId to see every milestone.",
        });
      }
      const tasks = Object.values(runtime.engine.state("tasks"));
      return ok({
        ...(agent.role === "lead" ? { draft: draftView(milestoneId) } : {}),
        milestones: milestones
          .filter((m) => milestoneId === undefined || m.id === milestoneId)
          .map((m) => ({
            milestoneId: m.id,
            title: m.title,
            status: m.status,
            acceptance: m.acceptance,
            tasks: tasks
              .filter((t) => t.milestoneId === m.id)
              .sort(byTaskId)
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

  server.registerTool(
    "create_milestone",
    {
      description:
        "Lead only: drafts a milestone of the plan (title, goal, acceptance); the same id again revises it. With remove and a reason it takes an empty draft milestone out. Approved milestones are not changed here.",
      inputSchema: createMilestone.shape,
    },
    guarded("create_milestone", (args: CreateMilestoneInput) => {
      const input = parseInput(createMilestone, args, "create_milestone");
      return record(draftMilestone(plannerState(), input), () => ({
        milestoneId: input.milestoneId,
        recorded: input.remove ? "removed" : "drafted",
      }));
    }),
  );

  server.registerTool(
    "create_task",
    {
      description:
        "Lead only: drafts a task in a milestone; HQ gives it its id (M<n>-T<nn>). The reply lists what still blocks the plan.",
      inputSchema: createTask.shape,
    },
    guarded("create_task", (args: CreateTaskInput) => {
      const input = parseInput(createTask, args, "create_task");
      return record(draftTask(plannerState(), input), (taskId) => ({
        taskId,
        recorded: "drafted",
      }));
    }),
  );

  server.registerTool(
    "update_task",
    {
      description:
        "Lead only: changes fields of a draft task, or removes it (remove: true), with a reason. To move a task to another milestone, remove it and create it there.",
      inputSchema: updateTask.shape,
    },
    guarded("update_task", (args: UpdateTaskInput) => {
      const input = parseInput(updateTask, args, "update_task");
      return record(reviseTask(plannerState(), input), (taskId) => ({
        taskId,
        recorded: input.remove ? "removed" : "revised",
      }));
    }),
  );

  server.registerTool(
    "set_priority",
    {
      description:
        "Lead only: the order for approved tasks that have not started, highest first. The scheduler still assigns them.",
      inputSchema: setPriority.shape,
    },
    guarded("set_priority", (args: SetPriorityInput) => {
      const input = parseInput(setPriority, args, "set_priority");
      const outcome = prioritize(plannerState(), input);
      if ("refused" in outcome) return refused(outcome.refused, outcome.fix);
      runtime.store.appendMany(outcome.events, { actor: agent.id });
      return ok({ recorded: "prioritized", taskIds: input.taskIds });
    }),
  );
};
