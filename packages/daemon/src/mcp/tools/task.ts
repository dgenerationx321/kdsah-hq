import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  HqError,
  setMyStatus,
  writeHandoff,
  type TaskRow,
  type WriteHandoffInput,
} from "@kdsah-hq/shared";
import { currentTask } from "../../agents/identify.js";
import { ok, type Guard, type ToolContext } from "./common.js";

const taskView = (task: TaskRow) => ({
  taskId: task.id,
  title: task.title,
  body: task.body,
  status: task.status,
  files: task.files,
  shared: task.shared,
  acceptance: task.acceptance,
  needs: task.needs,
  ...(task.branch === undefined ? {} : { branch: task.branch }),
  ...(task.prNumber === undefined ? {} : { prNumber: task.prNumber }),
});

/**
 * A gate agent's open reviews (ADR 0030 §3): each PR HQ asked it to review at the PR's current head, with
 * the task's acceptance criteria and the author's latest handoff.
 */
const openReviews = (caller: ToolContext["caller"]) => {
  const { agent, runtime } = caller;
  const state = runtime.engine;
  /** The task's latest handoff, read only for the tasks under review (indexed by task). */
  const handoffOf = (taskId: string) => {
    let latest:
      { summary: string; howToTest: string[]; risky: string[]; leftOut: string[] } | undefined;
    for (const event of runtime.store.since(0, { types: ["handoff.written"], taskId })) {
      if (event.type === "handoff.written") {
        latest = {
          summary: event.summary,
          howToTest: event.howToTest,
          risky: event.risky,
          leftOut: event.leftOut,
        };
      }
    }
    return latest;
  };
  return Object.values(state.state("gateRuns"))
    .filter((run) => run.agentId === agent.id && run.status === "running")
    .flatMap((run) => {
      const pr = state.state("pullRequests")[String(run.prNumber)];
      if (pr?.state !== "open" || pr.headSha !== run.headSha) return [];
      const task = Object.values(state.state("tasks")).find((t) => t.prNumber === run.prNumber);
      const handoff = task === undefined ? undefined : handoffOf(task.id);
      return [
        {
          prNumber: run.prNumber,
          gate: run.gate,
          round: run.round,
          branch: pr.branch,
          headSha: pr.headSha,
          ...(task === undefined ? {} : { task: taskView(task) }),
          ...(handoff === undefined ? {} : { handoff }),
        },
      ];
    });
};

/** `get_my_task`, `set_my_status`, `write_handoff` (§1.8). */
export const registerTaskTools = (server: McpServer, ctx: ToolContext, guarded: Guard): void => {
  const { caller } = ctx;
  const { agent, runtime } = caller;

  server.registerTool(
    "get_my_task",
    {
      description: "Returns your assigned task: files you may change, acceptance criteria, branch.",
    },
    guarded("get_my_task", () => {
      let task = currentTask(caller);
      if (task === undefined) {
        const reviews = openReviews(caller);
        if (reviews.length > 0) return ok({ task: null, reviews });
        return ok({ task: null, message: "No task is assigned to you right now." });
      }
      if (task.status === "assigned") {
        // §2.1: the task is in progress once its agent starts on it.
        runtime.store.append(
          { type: "task.status", taskId: task.id, from: "assigned", to: "in_progress" },
          { actor: agent.id },
        );
        task = runtime.engine.state("tasks")[task.id] ?? task;
      }
      return ok({ task: taskView(task) });
    }),
  );

  server.registerTool(
    "set_my_status",
    {
      description: "Sets a short status shown in the office, e.g. 'Writing the cart page'.",
      inputSchema: setMyStatus.shape,
    },
    guarded("set_my_status", ({ text }: { text: string }) => {
      const task = currentTask(caller);
      runtime.store.append(
        {
          type: "tool.used",
          agentId: agent.id,
          ...(task === undefined ? {} : { taskId: task.id }),
          tool: "set_my_status",
          target: text,
        },
        { actor: agent.id },
      );
      return ok({ status: text });
    }),
  );

  server.registerTool(
    "write_handoff",
    {
      description: "Attaches your handoff packet (summary, how to test, risks, what was left out).",
      inputSchema: writeHandoff.shape,
    },
    guarded("write_handoff", (args: WriteHandoffInput) => {
      // Only the task the agent is working on now; not a finished one, and not before it started.
      const task = currentTask(caller);
      if (task?.id !== args.taskId || task.status === "assigned") {
        throw new HqError("FORBIDDEN", `Task ${args.taskId} is not the task you are working on`, {
          fix: "Call get_my_task to see your current task.",
        });
      }
      runtime.store.append(
        {
          type: "handoff.written",
          taskId: task.id,
          agentId: agent.id,
          summary: args.summary,
          howToTest: args.howToTest,
          risky: args.risky,
          leftOut: args.leftOut,
          files: task.files,
        },
        { actor: agent.id },
      );
      return ok({ recorded: true });
    }),
  );
};
