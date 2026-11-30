import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { isHqError, writeHandoff, HqError, type TaskRow } from "@kdsah-hq/shared";
import { currentTask, type AgentCaller } from "../agents/identify.js";
import { mayCall, type TeamTool } from "./acl.js";

const ok = (data: unknown): CallToolResult => ({
  content: [{ type: "text", text: JSON.stringify(data) }],
});

/** A refused or failed call tells the agent why, so it can correct itself (§2.4). */
const refused = (message: string, fix?: string): CallToolResult => ({
  isError: true,
  content: [{ type: "text", text: fix === undefined ? message : `${message}\nFix: ${fix}` }],
});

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
 * The Team MCP tools for one calling agent (§1.8). A new server is built per request with the caller
 * bound in, so tools can only ever act as the agent whose token made the request.
 */
export const buildTeamMcpServer = (caller: AgentCaller): McpServer => {
  const server = new McpServer({ name: "kdsah-hq-team", version: "0.1.0" });
  const { agent, runtime } = caller;

  const guarded =
    <A>(tool: TeamTool, run: (args: A) => CallToolResult) =>
    (args: A): CallToolResult => {
      if (!mayCall(agent.role, tool)) {
        return refused(`Your role (${agent.role}) may not call ${tool}`);
      }
      try {
        return run(args);
      } catch (error) {
        if (isHqError(error)) return refused(error.message, error.fix);
        throw error;
      }
    };

  server.registerTool(
    "get_my_task",
    {
      description: "Returns your assigned task: files you may change, acceptance criteria, branch.",
    },
    guarded("get_my_task", () => {
      let task = currentTask(caller);
      if (task === undefined)
        return ok({ task: null, message: "No task is assigned to you right now." });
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
      inputSchema: { text: z.string().min(1).max(120) },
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
    guarded("write_handoff", (args: z.infer<typeof writeHandoff>) => {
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

  server.registerTool(
    "check_inbox",
    { description: "Returns messages sent to you that you have not seen yet." },
    // Messaging arrives in Phase 2; until then the inbox is always empty.
    guarded("check_inbox", () => ok({ messages: [] })),
  );

  return server;
};

/** Names of the tools `buildTeamMcpServer` registers (for the ACL completeness test). */
export const REGISTERED_TOOLS: readonly TeamTool[] = [
  "get_my_task",
  "set_my_status",
  "write_handoff",
  "check_inbox",
];
