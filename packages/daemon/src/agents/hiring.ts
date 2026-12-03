import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { reconcileTeam, type Hire } from "@kdsah-hq/core";
import { AgentIdSchema, parseSettingsJson, type HqEvent, type SandboxMode } from "@kdsah-hq/shared";
import type { HqHome } from "../home.js";
import type { ProjectRuntime } from "../projects/runtime.js";
import { mintAgentToken } from "./tokens.js";

/**
 * This machine's sandbox mode from `~/.kdsah-hq/settings.json`: undefined until the user chooses, and
 * `{ error }` when the file cannot be read or is not valid (hiring then waits; nothing else stops).
 */
export const sandboxModeOf = (home: HqHome): SandboxMode | undefined | { error: string } => {
  const path = join(home.root, "settings.json");
  if (!existsSync(path)) return undefined;
  try {
    return parseSettingsJson(readFileSync(path, "utf8")).sandboxMode;
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
};

/** The words HQ sends the user once while hiring waits for a sandbox mode. */
export const SANDBOX_NEEDED =
  "HQ cannot hire the approved team until you choose where agents run: run `kdsah-hq sandbox sbx` (an isolated sandbox per agent) or `kdsah-hq sandbox lite` (local processes, for your own trusted repos).";

export interface HiringStep {
  events: HqEvent[];
  hires: Hire[];
  retire: string[];
  unsupported: string[];
  /** Team agents whose start failed, to start again (with back-off). */
  restart: string[];
  /** Hires wait: no sandbox mode is chosen yet, or settings.json is not valid (the caller tells the user once). */
  needsSandbox?: true;
  settingsError?: string;
}

/**
 * One hiring pass for a project (P2-09, ADR 0037): reconcile the agents with the last approved team.
 * Hires wait for a sandbox mode; retirements do not.
 */
export const hiringStep = (
  project: ProjectRuntime,
  home: HqHome,
  accounts: readonly { id: string; cli: "claude-code" | "codex" }[],
): HiringStep => {
  const engine = project.engine;
  const plan = reconcileTeam({
    team: engine.state("approvedTeam").current,
    agents: engine.state("agents"),
    tasks: engine.state("tasks"),
    milestones: engine.state("milestones"),
    gateRuns: engine.state("gateRuns"),
    accounts,
  });
  const events: HqEvent[] = plan.retire.map((agentId) => ({
    type: "agent.state",
    agentId: AgentIdSchema.parse(agentId),
    status: "stopped",
    reason: "retired",
  }));
  const done = {
    hires: [],
    retire: plan.retire,
    unsupported: plan.unsupported,
    restart: plan.restart,
  };
  if (plan.hires.length === 0) return { events, ...done };
  const mode = sandboxModeOf(home);
  if (mode === undefined) return { events, ...done, needsSandbox: true };
  if (typeof mode === "object")
    return { events, ...done, needsSandbox: true, settingsError: mode.error };
  for (const hire of plan.hires) {
    events.push({
      type: "agent.hired",
      agentId: AgentIdSchema.parse(hire.agentId),
      name: hire.name,
      role: hire.role,
      cli: hire.cli,
      ...(hire.modelTier === undefined ? {} : { modelTier: hire.modelTier }),
      sandboxMode: mode,
      ...(hire.accountId === undefined ? {} : { accountId: hire.accountId }),
      // A placeholder: every start mints the agent's real token (§1.6).
      tokenHash: mintAgentToken().tokenHash,
    });
  }
  return { events, ...done, hires: plan.hires };
};
