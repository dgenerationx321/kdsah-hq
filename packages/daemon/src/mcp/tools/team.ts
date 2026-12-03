import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { proposeTeamOutcome } from "@kdsah-hq/core";
import { proposeTeam, type ProposeTeamInput } from "@kdsah-hq/shared";
import { autopilotLimits, teamContext } from "../../actions/team.js";
import { defaultMachineMax } from "../../agents/scheduling.js";
import { ok, parseInput, refused, type Guard, type ToolContext } from "./common.js";

/**
 * `propose_team` (lead; §1.8, §1.9, ADR 0035): the team with the draft plan, validated, becomes the
 * team item (approval 2); Autopilot approves it at once inside the user's limits.
 */
export const registerTeamTools = (server: McpServer, ctx: ToolContext, guarded: Guard): void => {
  const { agent, runtime } = ctx.caller;

  server.registerTool(
    "propose_team",
    {
      description:
        "Lead only: proposes the team (roles, counts, CLI, model tier, joinAt, why) together with your draft plan. HQ checks both; the user approves, edits or sends them back.",
      inputSchema: proposeTeam.shape,
    },
    guarded("propose_team", (args: ProposeTeamInput) => {
      const proposal = parseInput(proposeTeam, args, "propose_team");
      const config = ctx.config?.();
      const team = teamContext(runtime, config, ctx.machineMax?.() ?? defaultMachineMax());
      const outcome = proposeTeamOutcome(team, proposal, autopilotLimits(runtime, config));
      if ("refused" in outcome) return refused(outcome.refused, outcome.fix);
      runtime.store.appendMany(outcome.events, { actor: agent.id });
      if (outcome.autoApproved) ctx.wake(agent.id);
      return ok({
        proposalId: outcome.proposalId,
        recorded: outcome.autoApproved ? "approved" : "proposed",
        message: outcome.autoApproved
          ? "Approved by Autopilot within the user's limits; the user is told. HQ hires the team and the scheduler assigns the tasks."
          : "Sent to the user for approval. You get a message when they approve, edit or send it back.",
        ...(outcome.check.customRoles.length === 0
          ? {}
          : { customRoles: outcome.check.customRoles }),
        notes: outcome.check.notes,
      });
    }),
  );
};
