import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  accessValueProblem,
  HqError,
  requestAccess,
  type RequestAccessInput,
} from "@kdsah-hq/shared";
import { currentTask } from "../../agents/identify.js";
import { newOpaqueId } from "../../crypto.js";
import { ok, shorten, type Guard, type ToolContext } from "./common.js";

/**
 * `request_access` (§1.7, §1.8): asks the user for a domain, a secret (by NAME) or an account. It
 * becomes an Inbox item; the user decides there (P1-10), never the agent or the lead.
 */
export const registerAccessTools = (server: McpServer, ctx: ToolContext, guarded: Guard): void => {
  const { caller } = ctx;
  const { agent, runtime } = caller;

  server.registerTool(
    "request_access",
    {
      description:
        "Asks the user for access: a website domain, a secret (by its NAME, never a value) or an account. The user decides in their Inbox.",
      inputSchema: requestAccess.shape,
    },
    guarded("request_access", (args: RequestAccessInput) => {
      const problem = accessValueProblem(args.kind, args.value);
      if (problem !== undefined) throw new HqError("VALIDATION_FAILED", problem);
      if (args.reason.length > 2000) {
        throw new HqError("VALIDATION_FAILED", "The reason must be at most 2000 characters");
      }
      const task = currentTask(caller);
      if (args.taskId !== undefined && args.taskId !== task?.id) {
        throw new HqError("FORBIDDEN", `Task ${args.taskId} is not the task you are working on`, {
          fix: "Leave taskId out, or call get_my_task to see your current task.",
        });
      }
      const pending = Object.values(runtime.engine.state("accessRequests")).find(
        (r) =>
          r.agentId === agent.id &&
          r.kind === args.kind &&
          r.value === args.value &&
          r.status === "pending",
      );
      if (pending !== undefined) {
        throw new HqError("CONFLICT", `You already asked for ${args.kind} ${args.value}`, {
          fix: "Wait for the user's decision; it arrives as a message.",
        });
      }
      const requestId = newOpaqueId("req");
      const actionId = newOpaqueId("act");
      const taskId = args.taskId ?? task?.id;
      runtime.store.appendMany(
        [
          {
            type: "access.requested",
            requestId,
            actionId,
            agentId: agent.id,
            ...(taskId === undefined ? {} : { taskId }),
            kind: args.kind,
            value: args.value,
            reason: args.reason,
          },
          {
            type: "action.created",
            actionId,
            kind: "access",
            title: shorten(`${agent.name} asks for ${args.kind} ${args.value}`, 200),
            body: args.reason,
            agentId: agent.id,
            ...(taskId === undefined ? {} : { taskId }),
            ref: `request:${requestId}`,
          },
        ],
        { actor: agent.id },
      );
      return ok({
        requestId,
        message: "Your request is in the user's Inbox. The decision will arrive as a message.",
      });
    }),
  );
};
