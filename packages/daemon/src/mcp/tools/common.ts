import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { z } from "zod";
import { hqErrorFromZod, isHqError, type GitProvider, type ProjectJson } from "@kdsah-hq/shared";
import type { AgentCaller } from "../../agents/identify.js";
import type { HqHome } from "../../home.js";
import { mayCall, type TeamTool } from "../acl.js";

/** What every tool gets: the caller (from its own token) and a way to wake another agent. */
export interface ToolContext {
  caller: AgentCaller;
  /** Wakes an idle agent with the fixed nudge (§1.6); a no-op when agents are not run here. */
  wake: (agentId: string) => void;
  /** The project's committed `project.json` (limits such as `maxGateRounds`); absent in some tests. */
  config?: () => ProjectJson | undefined;
  /** How many agents this machine runs at once (team proposals, §1.9); absent in some tests. */
  machineMax?: () => number;
  /** HQ's home (the spec is stored there, ADR 0039); absent in some tests. */
  home?: HqHome;
  /** The project's git provider (`open_pr`, ADR 0066); absent when HQ runs no agents for it. */
  provider?: () => GitProvider | undefined;
  /** Reads the provider's PRs now, so a PR just opened reaches its gates without waiting a poll. */
  reconcile?: () => void;
}

/** `text` cut to at most `max` characters, with an ellipsis when it was cut. */
export const shorten = (text: string, max: number): string =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text;

/**
 * A tool input checked against its full schema: the MCP server checks only the fields, so rules across
 * fields (refinements) are checked here and a failure becomes a plain refusal (§2.4).
 */
export const parseInput = <S extends z.ZodType>(
  schema: S,
  args: unknown,
  tool: string,
): z.output<S> => {
  const parsed = schema.safeParse(args);
  if (!parsed.success)
    throw hqErrorFromZod("VALIDATION_FAILED", `${tool} input is not valid`, parsed.error);
  return parsed.data;
};

export const ok = (data: unknown): CallToolResult => ({
  content: [{ type: "text", text: JSON.stringify(data) }],
});

/** A refused or failed call tells the agent why, so it can correct itself (§2.4). */
export const refused = (message: string, fix?: string): CallToolResult => ({
  isError: true,
  content: [{ type: "text", text: fix === undefined ? message : `${message}\nFix: ${fix}` }],
});

/**
 * Wraps a tool: the caller's role is checked against the ACL table before anything runs (§2.4), and
 * an `HqError` becomes a plain refusal the agent can read.
 */
export const guard =
  (ctx: ToolContext) =>
  <A>(tool: TeamTool, run: (args: A) => CallToolResult) =>
  (args: A): CallToolResult => {
    const { agent } = ctx.caller;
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

export type Guard = ReturnType<typeof guard>;

/** `guard` for a tool that waits on something (the provider): the same ACL check and refusals. */
export const guardAsync =
  (ctx: ToolContext) =>
  <A>(tool: TeamTool, run: (args: A) => Promise<CallToolResult>) =>
  async (args: A): Promise<CallToolResult> => {
    const { agent } = ctx.caller;
    if (!mayCall(agent.role, tool)) {
      return refused(`Your role (${agent.role}) may not call ${tool}`);
    }
    try {
      return await run(args);
    } catch (error) {
      if (isHqError(error)) return refused(error.message, error.fix);
      throw error;
    }
  };
