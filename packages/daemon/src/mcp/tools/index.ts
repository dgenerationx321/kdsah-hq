import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { TeamTool } from "../acl.js";
import { registerAccessTools } from "./access.js";
import { registerGateTools } from "./gates.js";
import { guard, type ToolContext } from "./common.js";
import { registerMessagingTools } from "./messaging.js";
import { registerPlanTools } from "./plan.js";
import { registerTaskTools } from "./task.js";

export type { ToolContext } from "./common.js";

/**
 * The Team MCP tools for one calling agent (§1.8). A new server is built per request with the caller
 * bound in, so tools can only ever act as the agent whose token made the request.
 */
export const buildTeamMcpServer = (ctx: ToolContext): McpServer => {
  const server = new McpServer({ name: "kdsah-hq-team", version: "0.1.0" });
  const guarded = guard(ctx);
  registerTaskTools(server, ctx, guarded);
  registerMessagingTools(server, ctx, guarded);
  registerAccessTools(server, ctx, guarded);
  registerPlanTools(server, ctx, guarded);
  registerGateTools(server, ctx, guarded);
  return server;
};

/**
 * Tools served today. The planner tools (`create_milestone`, `create_task`, `update_task`,
 * `propose_team`, `set_priority`) have ACL rows but arrive with P2-07 and P2-08.
 */
export const REGISTERED_TOOLS: readonly TeamTool[] = [
  "get_my_task",
  "set_my_status",
  "write_handoff",
  "check_inbox",
  "send_message",
  "ask_user",
  "request_access",
  "read_plan",
  "list_workers",
  "submit_gate_report",
];
