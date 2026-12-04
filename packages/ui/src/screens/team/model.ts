import { HOLDING } from "@kdsah-hq/core";
import type { AgentView, CostRow, TaskRow } from "@kdsah-hq/shared";
import type { ProjectState } from "../../data/selectors.js";

/** Pure reads for the Team screen and the agent drawer (P3-07). */

/** Roles in the order the Team screen groups them: the lead, the builders, then the gates. */
const ROLE_RANK: Readonly<Record<string, number>> = {
  lead: 0,
  "frontend-dev": 1,
  "backend-dev": 2,
  qa: 10,
  "security-engineer": 11,
  reviewer: 12,
};
const rank = (role: string): number => ROLE_RANK[role] ?? 5;

/** The team grouped by role (stopped agents left out), each group in hiring order. */
export const teamByRole = (state: ProjectState): { role: string; agents: AgentView[] }[] => {
  const groups = new Map<string, AgentView[]>();
  for (const agent of Object.values(state.agents)) {
    if (agent.status === "stopped") continue;
    groups.set(agent.role, [...(groups.get(agent.role) ?? []), agent]);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b))
    .map(([role, agents]) => ({
      role,
      agents: agents.sort(
        (a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id),
      ),
    }));
};

/** Roles of the approved team (ADR 0035) with fewer agents than approved: still to hire. */
export const toHire = (state: ProjectState): { role: string; missing: number }[] => {
  const approved = state.approvedTeam.current;
  if (approved === undefined) return [];
  const have = new Map<string, number>();
  for (const agent of Object.values(state.agents)) {
    if (agent.status !== "stopped") have.set(agent.role, (have.get(agent.role) ?? 0) + 1);
  }
  return approved.agents
    .map((a) => ({ role: a.role, missing: a.count - (have.get(a.role) ?? 0) }))
    .filter((r) => r.missing > 0);
};

/** The agent's spend (ADR 0032), when it has used any. */
export const agentCost = (state: ProjectState, agentId: string): CostRow | undefined =>
  state.costs[`agent:${agentId}`];

/** The task the agent holds now (assigned through ready to merge), if any. */
export const currentTask = (state: ProjectState, agentId: string): TaskRow | undefined =>
  Object.values(state.tasks).find((t) => t.assignee === agentId && HOLDING.has(t.status));

/** Being hired: its sandbox and CLI are being set up, or it waits to sign in (§1.6, §2.1). */
export const isHiring = (agent: AgentView): boolean =>
  agent.status === "provisioning" || agent.status === "signing_in";
