import {
  RoleIdSchema,
  type AgentRow,
  type AgentsState,
  type ApprovedTeamRow,
  type MilestonesState,
  type RoleId,
  type TasksState,
} from "@kdsah-hq/shared";
import { HOLDING } from "./tick.js";

/** An agent to hire now (ADR 0037); the daemon adds the token and the sandbox mode. */
export interface Hire {
  agentId: string;
  name: string;
  role: RoleId;
  cli: "claude-code" | "codex";
  modelTier?: "small" | "medium" | "large";
  accountId?: string;
}

export interface HiringInput {
  team: ApprovedTeamRow | undefined;
  agents: AgentsState;
  tasks: TasksState;
  milestones: MilestonesState;
  /** Connected AI accounts by CLI; each hire goes to the one with the fewest active agents. */
  accounts?: readonly { id: string; cli: "claude-code" | "codex" }[];
}

export interface HiringPlan {
  hires: Hire[];
  /** Idle agents with no task, beyond what the team now asks for (§1.9 "retire an idle dev"). */
  retire: string[];
  /** Approved roles HQ cannot hire yet (not in the role catalog). */
  unsupported: string[];
}

/**
 * Names HQ gives agents the user did not name (ADR 0037): short, distinct, easy to tell apart in the
 * office and in messages. The first unused one is taken; past the list, a number is added.
 */
export const AGENT_NAMES: readonly string[] = [
  "Meera",
  "Ravi",
  "Asha",
  "Kabir",
  "Nisha",
  "Arjun",
  "Tara",
  "Vikram",
  "Isha",
  "Rohan",
  "Anya",
  "Dev",
  "Priya",
  "Sameer",
  "Zoya",
  "Neel",
  "Kiran",
  "Maya",
  "Aarav",
  "Leela",
  "Omar",
  "Sana",
  "Jai",
  "Rhea",
  "Imran",
  "Naina",
  "Kunal",
  "Diya",
  "Farhan",
  "Pooja",
];

/** `Meera Shah` → `meera-shah`: an agent id (2–32 lowercase letters, digits or dashes, a letter first). */
const slug = (name: string): string => {
  const base = name
    .toLowerCase()
    .normalize("NFKD")
    .replaceAll(/[^a-z0-9]+/gu, "-")
    .replaceAll(/^-+|-+$/gu, "")
    .slice(0, 28)
    .replace(/-+$/u, "");
  return /^[a-z][a-z0-9-]+$/u.test(base) ? base : `agent-${base}`.slice(0, 28).replace(/-+$/u, "");
};

const ACTIVE = (a: AgentRow): boolean => a.status !== "stopped";

/** A milestone has started when it is approved and every milestone before it is completed. */
const started = (milestones: MilestonesState, id: string): boolean => {
  const m = milestones[id];
  if (m === undefined) return false;
  return Object.values(milestones).every(
    (o) => o.position >= m.position || o.status === "completed",
  );
};

/**
 * Hiring (P2-09, ADR 0037), pure: the agents to hire and retire so the team matches the last approved
 * one. A line with `joinAt` counts only once its milestone has started. Agents are never swapped: a
 * role short of its count gets new agents (the user's names first, then HQ's), and a role over its count
 * (or dropped) retires idle agents with no task, newest first — busy ones stay until they are idle. The
 * lead is never hired or retired here.
 */
export const reconcileTeam = (input: HiringInput): HiringPlan => {
  const plan: HiringPlan = { hires: [], retire: [], unsupported: [] };
  const team = input.team;
  if (team === undefined) return plan;
  const all = Object.values(input.agents);
  const takenIds = new Set<string>(all.map((a) => a.id));
  const takenNames = new Set<string>(all.map((a) => a.name.toLowerCase()));
  const busy = new Set(
    Object.values(input.tasks)
      .filter((t) => t.assignee !== undefined && HOLDING.has(t.status))
      .map((t) => t.assignee as string),
  );
  const load = new Map<string, number>();
  for (const a of all.filter(ACTIVE)) {
    if (a.accountId !== undefined) load.set(a.accountId, (load.get(a.accountId) ?? 0) + 1);
  }

  const nextName = (wanted: string | undefined): string => {
    const candidates = wanted === undefined ? AGENT_NAMES : [wanted, ...AGENT_NAMES];
    for (const name of candidates) {
      if (!takenNames.has(name.toLowerCase()) && !takenIds.has(slug(name))) return name;
    }
    for (let i = 2; ; i += 1) {
      const name = `${AGENT_NAMES[0] ?? "Agent"} ${String(i)}`;
      if (!takenNames.has(name.toLowerCase()) && !takenIds.has(slug(name))) return name;
    }
  };

  const wantedByRole = new Map<string, number>();
  for (const line of team.agents) {
    const role = RoleIdSchema.safeParse(line.role);
    if (!role.success || role.data === "lead") {
      if (!role.success) plan.unsupported.push(line.role);
      continue;
    }
    const target =
      line.joinAt === undefined || started(input.milestones, line.joinAt) ? line.count : 0;
    wantedByRole.set(role.data, (wantedByRole.get(role.data) ?? 0) + target);
    const active = all.filter((a) => a.role === role.data && ACTIVE(a)).length;
    const cli = line.cli === "codex" ? "codex" : "claude-code";
    for (let i = active; i < target; i += 1) {
      const name = nextName(line.names?.[i]);
      const agentId = slug(name);
      takenNames.add(name.toLowerCase());
      takenIds.add(agentId);
      const account = (input.accounts ?? [])
        .filter((acc) => acc.cli === cli)
        .sort(
          (a, b) => (load.get(a.id) ?? 0) - (load.get(b.id) ?? 0) || a.id.localeCompare(b.id),
        )[0];
      if (account !== undefined) load.set(account.id, (load.get(account.id) ?? 0) + 1);
      plan.hires.push({
        agentId,
        name,
        role: role.data,
        cli,
        ...(line.modelTier === undefined ? {} : { modelTier: line.modelTier }),
        ...(account === undefined ? {} : { accountId: account.id }),
      });
    }
  }

  // Over the count (or a role the team no longer has): retire idle agents with no task, newest first.
  const byRole = new Map<string, AgentRow[]>();
  for (const a of all.filter((x) => ACTIVE(x) && x.role !== "lead")) {
    byRole.set(a.role, [...(byRole.get(a.role) ?? []), a]);
  }
  for (const [role, agents] of byRole) {
    const excess = agents.length - (wantedByRole.get(role) ?? 0);
    if (excess <= 0) continue;
    const idle = agents
      .filter((a) => a.status === "idle" && !busy.has(a.id))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
    plan.retire.push(...idle.slice(0, excess).map((a) => a.id));
  }
  return plan;
};
