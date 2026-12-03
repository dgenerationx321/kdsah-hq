import type { ProposeTeamInput, RoleId } from "@kdsah-hq/shared";

export interface TeamProblem {
  code:
    | "lead-proposed"
    | "role-not-covered"
    | "too-many-agents"
    | "too-many-for-account"
    | "parallel-too-high"
    | "unknown-join-milestone"
    | "estimate-mismatch"
    | "duplicate-role";
  message: string;
}

export interface TeamCheck {
  /** Refusals: the lead fixes these before the user sees the proposal. */
  problems: TeamProblem[];
  /** Roles outside the catalog: allowed, shown to the user as custom (§1.9). */
  customRoles: string[];
  /** Notes for the user's approval card (budget, estimate); they never block. */
  notes: string[];
}

export interface TeamInput {
  proposal: ProposeTeamInput;
  /** The role catalog (the seven v1 roles, plus project roles later). */
  catalog: readonly string[];
  /** Roles the plan's tasks need (draft and approved, still to do). */
  planRoles: ReadonlySet<string>;
  /** Milestone ids of the plan (draft and approved). */
  milestones: ReadonlySet<string>;
  /** How many agents this machine runs at once (§1.17 suggestion, or the user's setting). */
  machineMax: number;
  /** Per CLI, how many agents its connected accounts allow; absent: no known limit. */
  accountMax?: Partial<Record<"claude" | "codex", number>>;
  /**
   * The lead, always on the team: counted against the machine and against its own CLI's accounts.
   * Required, so a caller can never leave the lead uncounted by omission; `null` only when there is none.
   */
  lead: { cli: "claude" | "codex" } | null;
  dailyBudgetUsd?: number;
}

/**
 * Checks a team proposal before the user sees it (§1.9 "Validation"; ADR 0026): catalog roles (others
 * flagged custom), the roles the plan needs, machine and account limits, `joinAt` and the estimate.
 */
export const validateTeam = (input: TeamInput): TeamCheck => {
  const { proposal } = input;
  const problems: TeamProblem[] = [];
  const notes: string[] = [];
  const customRoles = [
    ...new Set(proposal.agents.map((a) => a.role).filter((r) => !input.catalog.includes(r))),
  ];

  const seen = new Set<string>();
  for (const a of proposal.agents) {
    if (seen.has(a.role)) {
      problems.push({
        code: "duplicate-role",
        message: `${a.role} is listed twice; give each role one line and use count`,
      });
    }
    seen.add(a.role);
  }
  if (proposal.agents.some((a) => a.role === ("lead" satisfies RoleId))) {
    problems.push({
      code: "lead-proposed",
      message: "The lead is always on the team; do not propose it",
    });
  }
  const proposed = new Set(proposal.agents.map((a) => a.role));
  for (const role of input.planRoles) {
    if (!proposed.has(role)) {
      problems.push({
        code: "role-not-covered",
        message: `The plan has ${role} tasks but the team has no ${role}; add one or change those tasks`,
      });
    }
  }

  const total =
    proposal.agents.reduce((sum, a) => sum + a.count, 0) + (input.lead === null ? 0 : 1);
  if (total > input.machineMax) {
    problems.push({
      code: "too-many-agents",
      message: `The team has ${String(total)} agents (with the lead) but this machine allows ${String(input.machineMax)}; propose fewer agents`,
    });
  }
  for (const cli of ["claude", "codex"] as const) {
    const max = input.accountMax?.[cli];
    if (max === undefined) continue;
    const lead = input.lead?.cli === cli ? 1 : 0;
    const wanted =
      proposal.agents.filter((a) => a.cli === cli).reduce((s, a) => s + a.count, 0) + lead;
    if (wanted > max) {
      problems.push({
        code: "too-many-for-account",
        message: `The team asks for ${String(wanted)} ${cli} agents but the connected ${cli} accounts allow ${String(max)}; reduce count or switch some to another CLI`,
      });
    }
  }
  // Agents whose role owns tasks in the plan (gates own tasks too when the plan gives them some).
  const workers = proposal.agents
    .filter((a) => input.planRoles.has(a.role))
    .reduce((s, a) => s + a.count, 0);
  if (proposal.parallelMax > Math.max(workers, 1)) {
    problems.push({
      code: "parallel-too-high",
      message: `parallelMax is ${String(proposal.parallelMax)} but only ${String(workers)} agents take tasks; lower parallelMax`,
    });
  } else if (proposal.parallelMax > input.machineMax) {
    problems.push({
      code: "parallel-too-high",
      message: `parallelMax is ${String(proposal.parallelMax)} but this machine allows ${String(input.machineMax)} agents; lower parallelMax`,
    });
  }
  for (const agent of proposal.agents) {
    if (agent.joinAt !== undefined && !input.milestones.has(agent.joinAt)) {
      problems.push({
        code: "unknown-join-milestone",
        message: `joinAt ${agent.joinAt} (${agent.role}) names no milestone in the plan; use a milestone id from the plan`,
      });
    }
  }
  if (proposal.estimate.tokensByMilestone.length !== proposal.estimate.milestones) {
    problems.push({
      code: "estimate-mismatch",
      message: `The estimate names ${String(proposal.estimate.milestones)} milestones but gives ${String(proposal.estimate.tokensByMilestone.length)} token levels; give one per milestone`,
    });
  }
  if (proposal.estimate.milestones !== input.milestones.size) {
    notes.push(
      `The estimate covers ${String(proposal.estimate.milestones)} milestones; the plan has ${String(input.milestones.size)}.`,
    );
  }
  if (input.dailyBudgetUsd !== undefined) {
    const high = proposal.estimate.tokensByMilestone.filter((l) => l === "high").length;
    notes.push(
      `Daily budget: $${String(input.dailyBudgetUsd)}. Estimated usage per milestone: ${proposal.estimate.tokensByMilestone.join(", ")}${high > 0 ? ` (${String(high)} high)` : ""}.`,
    );
  }
  for (const role of customRoles) {
    notes.push(`${role} is not in the role catalog; review it as a custom role.`);
  }
  return { problems, customRoles, notes };
};
