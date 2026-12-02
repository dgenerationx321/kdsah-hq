import { randomBytes } from "node:crypto";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { evaluateReport, type GateRoleRules } from "@kdsah-hq/core";
import {
  submitGateReport,
  type IdGen,
  type RoleId,
  type SubmitGateReportInput,
} from "@kdsah-hq/shared";
import { loadRole, V1_ROLES } from "@kdsah-hq/skills";
import { ok, refused, type Guard, type ToolContext } from "./common.js";

const ids: IdGen = { next: () => `hq_${randomBytes(9).toString("base64url")}` };

/** The project's default when `project.json` sets none (§2.6). */
const DEFAULT_MAX_ROUNDS = 3;

/** A gate role's blocking rules from its role file (§1.10) and the project's round limit (ADR 0030). */
export const gateRules = (role: string, projectMaxRounds: number | undefined): GateRoleRules => {
  const file = (V1_ROLES as readonly string[]).includes(role)
    ? loadRole(role as RoleId)
    : undefined;
  const roleMax = file?.escalation?.max_rounds ?? DEFAULT_MAX_ROUNDS;
  return {
    canBlock: file?.gate?.can_block ?? false,
    blockOn: file?.gate?.block_on ?? [],
    maxRounds: Math.min(roleMax, projectMaxRounds ?? DEFAULT_MAX_ROUNDS),
  };
};

/** `submit_gate_report` (§1.8, ADR 0030): a gate agent's pass or fail for the PR HQ asked it to review. */
export const registerGateTools = (server: McpServer, ctx: ToolContext, guarded: Guard): void => {
  const { caller } = ctx;
  const { agent, runtime } = caller;

  server.registerTool(
    "submit_gate_report",
    {
      description:
        "Files your gate report for the PR HQ asked you to review: pass or fail, with findings (severity, file, line, message, fix).",
      inputSchema: submitGateReport.shape,
    },
    guarded("submit_gate_report", (args: SubmitGateReportInput) => {
      const report = submitGateReport.parse(args);
      const engine = runtime.engine;
      const pr = engine.state("pullRequests")[String(report.prNumber)];
      const task = Object.values(engine.state("tasks")).find((t) => t.prNumber === report.prNumber);
      const outcome = evaluateReport({
        agentId: agent.id,
        role: agent.role,
        report,
        task,
        pr,
        runs: engine.state("gateRuns"),
        actions: engine.state("actions"),
        rules: gateRules(agent.role, ctx.config?.()?.limits.maxGateRounds),
        ids,
      });
      if ("refused" in outcome) return refused(outcome.refused);
      runtime.store.appendMany(outcome.events, { actor: agent.id });
      // The author (and the lead, when told) read the findings at once if they are idle.
      for (const event of outcome.events) {
        if (event.type !== "message.sent") continue;
        if (event.toId !== "lead") {
          ctx.wake(event.toId);
          continue;
        }
        const lead = Object.values(engine.state("agents")).find(
          (a) => a.role === "lead" && a.status !== "stopped",
        );
        if (lead !== undefined) ctx.wake(lead.id);
      }
      return ok({
        recorded: report.verdict,
        prNumber: report.prNumber,
        message:
          report.verdict === "pass"
            ? "Recorded. HQ opens the merge item once every gate has passed."
            : "Recorded. The PR goes back to its author with your findings.",
      });
    }),
  );
};
