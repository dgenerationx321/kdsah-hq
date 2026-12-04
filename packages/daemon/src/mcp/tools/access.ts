import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  accessValueProblem,
  HqError,
  requestAccess,
  type RequestAccessInput,
} from "@kdsah-hq/shared";
import { recordAccessRequest } from "../../access/request.js";
import { currentTask } from "../../agents/identify.js";
import { ok, type Guard, type ToolContext } from "./common.js";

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
      // The value and reason first, as before the shared recorder (it checks them again).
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
      const taskId = args.taskId ?? task?.id;
      let requestId: string;
      try {
        ({ requestId } = recordAccessRequest(runtime, {
          agentId: agent.id,
          agentName: agent.name,
          ...(taskId === undefined ? {} : { taskId }),
          kind: args.kind,
          value: args.value,
          reason: args.reason,
          actor: agent.id,
        }));
      } catch (error) {
        // The agent's own words for a request it already made.
        if (error instanceof HqError && error.code === "CONFLICT") {
          throw new HqError("CONFLICT", `You already asked for ${args.kind} ${args.value}`, {
            fix: "Wait for the user's decision; it arrives as a message.",
          });
        }
        throw error;
      }
      return ok({
        requestId,
        message: "Your request is in the user's Inbox. The decision will arrive as a message.",
      });
    }),
  );
};
