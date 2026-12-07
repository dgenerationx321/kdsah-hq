import {
  AgentIdSchema,
  RoleIdSchema,
  type GateRunsState,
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
  /** Gate runs: an agent holding a running review is busy, never retired mid-review. */
  gateRuns?: GateRunsState;
  /** Connected AI accounts by CLI; each hire goes to the one with the fewest active agents. */
  accounts?: readonly { id: string; cli: "claude-code" | "codex" }[];
  /** The project has an input (ADR 0039): it needs a lead, hired before any team. */
  leadWanted?: boolean;
  /**
   * Varies the order HQ's names are given in (ADR 0071): the project id, so each project's team has
   * its own names while staying the same on every pass. Absent: the list's own order.
   */
  nameSeed?: string;
}

export interface HiringPlan {
  hires: Hire[];
  /** Idle agents with no task, beyond what the team now asks for (§1.9 "retire an idle dev"). */
  retire: string[];
  /** Approved roles HQ cannot hire yet (not in the role catalog). */
  unsupported: string[];
  /** Team agents whose start failed (offline, no task): the daemon restarts them with back-off. */
  restart: string[];
}

/** The lead's name in every project (ADR 0071, the user's choice); its id is `deepak`. */
export const LEAD_NAME = "Deepak";

/**
 * Names HQ gives agents the user did not name (ADR 0037): short, distinct, easy to tell apart in the
 * office and in messages. The first unused one in the project's order (`nameSeed`, ADR 0071) is taken;
 * past the list, a number is added.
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

/** FNV-1a of a string: a small, stable number for seeding (pure, no crypto needed). */
const hash = (text: string): number => {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
};

/**
 * HQ's names in a project's own order (ADR 0071): a Fisher–Yates shuffle driven by a small PRNG
 * (mulberry32) seeded from the project id — the same order on every pass, a different one per project.
 */
export const namesFor = (seed: string | undefined): readonly string[] => {
  if (seed === undefined) return AGENT_NAMES;
  let state = hash(seed);
  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
  const names = [...AGENT_NAMES];
  for (let i = names.length - 1; i > 0; i -= 1) {
    const j = Math.floor(next() * (i + 1));
    const a = names[i] ?? "";
    names[i] = names[j] ?? "";
    names[j] = a;
  }
  return names;
};

/**
 * `Meera Shah` → `meera-shah`, `Renée` → `renee`: the id HQ would like for a name, or undefined when the
 * name gives none (another script, a reserved id like `lead`). The display name is kept either way.
 */
const slug = (name: string): string | undefined => {
  const base = name
    .normalize("NFKD")
    .replaceAll(/\p{M}/gu, "")
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/gu, "-")
    .replaceAll(/^-+|-+$/gu, "")
    .slice(0, 28)
    .replace(/-+$/u, "");
  return AgentIdSchema.safeParse(base).success ? base : undefined;
};

const ACTIVE = (a: AgentRow): boolean => a.status !== "stopped";

/** Stopped by the user (not retired by a team change) after the team was approved. */
const stoppedByUser = (a: AgentRow, approvedAt: string): boolean =>
  a.status === "stopped" &&
  a.reason === "user" &&
  a.stoppedAt !== undefined &&
  a.stoppedAt >= approvedAt;

/** A start that failed: the agent never ran (or lost its session) and holds no task. */
const failedStart = (a: AgentRow): boolean => a.status === "offline" && a.reason === "session_lost";

/**
 * A milestone has started when it is approved and every milestone before it in the plan is approved and
 * completed (`position` counts from 0, so any gap is an earlier milestone not approved yet).
 */
const started = (milestones: MilestonesState, id: string): boolean => {
  const m = milestones[id];
  if (m === undefined) return false;
  const earlier = Object.values(milestones).filter((o) => o.position < m.position);
  return earlier.length === m.position && earlier.every((o) => o.status === "completed");
};

/**
 * Hiring (P2-09, ADR 0037), pure: the agents to hire and retire so the team matches the last approved
 * one. A line with `joinAt` counts only once its milestone has started. Agents are never swapped: a
 * role short of its count gets new agents (the user's names first, then HQ's), and a role over its count
 * (or dropped) retires idle agents with no task, newest first — busy ones stay until they are idle. The
 * lead is hired once the project has an input (ADR 0039) and is never retired here.
 */
export const reconcileTeam = (input: HiringInput): HiringPlan => {
  const plan: HiringPlan = { hires: [], retire: [], unsupported: [], restart: [] };
  const team = input.team;
  const all = Object.values(input.agents);
  const takenIds = new Set<string>(all.map((a) => a.id));
  const takenNames = new Set<string>(all.map((a) => a.name.toLowerCase()));
  const busy = new Set([
    ...Object.values(input.tasks)
      .filter((t) => t.assignee !== undefined && HOLDING.has(t.status))
      .map((t) => t.assignee as string),
    ...Object.values(input.gateRuns ?? {})
      .filter((r) => r.status === "running" && r.agentId !== undefined)
      .map((r) => r.agentId as string),
  ]);
  const load = new Map<string, number>();
  for (const a of all.filter(ACTIVE)) {
    if (a.accountId !== undefined) load.set(a.accountId, (load.get(a.accountId) ?? 0) + 1);
  }

  /** A free id: the name's own slug when it gives a valid, unused one, else `agent-<n>`. */
  const idFor = (name: string): string => {
    const own = slug(name);
    if (own !== undefined && !takenIds.has(own)) return own;
    for (let i = 1; ; i += 1) {
      const id = `agent-${String(i)}`;
      if (!takenIds.has(id)) return id;
    }
  };
  const pool = namesFor(input.nameSeed);
  /** The user's name when it is free (any script), else the first free name in the project's order. */
  const nextName = (wanted: string | undefined): string => {
    if (wanted !== undefined && !takenNames.has(wanted.toLowerCase())) return wanted;
    for (const name of pool) {
      if (!takenNames.has(name.toLowerCase())) return name;
    }
    for (let i = 2; ; i += 1) {
      const name = `${pool[0] ?? "Agent"} ${String(i)}`;
      if (!takenNames.has(name.toLowerCase())) return name;
    }
  };

  /** The connected account of a CLI with the fewest active agents (counted as it is chosen). */
  const accountFor = (cli: "claude-code" | "codex"): string | undefined => {
    const account = (input.accounts ?? [])
      .filter((acc) => acc.cli === cli)
      .sort((a, b) => (load.get(a.id) ?? 0) - (load.get(b.id) ?? 0) || a.id.localeCompare(b.id))[0];
    if (account !== undefined) load.set(account.id, (load.get(account.id) ?? 0) + 1);
    return account?.id;
  };

  // The lead (ADR 0039): hired once the project has an input, on the CLI of the first connected AI
  // account (Claude Code when none); a lead whose start failed is started again.
  const lead = all.find((a) => a.role === "lead" && ACTIVE(a));
  if (lead === undefined && input.leadWanted === true) {
    const cli = input.accounts?.[0]?.cli ?? "claude-code";
    const name = nextName(LEAD_NAME);
    const agentId = idFor(name);
    takenNames.add(name.toLowerCase());
    takenIds.add(agentId);
    const accountId = accountFor(cli);
    plan.hires.push({
      agentId,
      name,
      role: "lead",
      cli,
      ...(accountId === undefined ? {} : { accountId }),
    });
  }
  if (lead !== undefined && failedStart(lead)) plan.restart.push(lead.id);
  if (team === undefined) return plan;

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
    // An agent the user stopped since this team was approved keeps its slot empty (OQ-30, ADR 0044):
    // hiring a replacement would undo the stop; the next approved team change fills it again.
    const active = all.filter(
      (a) => a.role === role.data && (ACTIVE(a) || stoppedByUser(a, team.approvedAt)),
    ).length;
    const cli = line.cli === "codex" ? "codex" : "claude-code";
    for (let i = active; i < target; i += 1) {
      const name = nextName(line.names?.[i]);
      const agentId = idFor(name);
      takenNames.add(name.toLowerCase());
      takenIds.add(agentId);
      const accountId = accountFor(cli);
      plan.hires.push({
        agentId,
        name,
        role: role.data,
        cli,
        ...(line.modelTier === undefined ? {} : { modelTier: line.modelTier }),
        ...(accountId === undefined ? {} : { accountId }),
      });
    }
  }

  // Over the count (or a role the team no longer has): retire agents with no task and no review,
  // those whose start failed first, then idle ones, newest first. Busy ones stay until a later pass.
  const byRole = new Map<string, AgentRow[]>();
  for (const a of all.filter((x) => ACTIVE(x) && x.role !== "lead")) {
    byRole.set(a.role, [...(byRole.get(a.role) ?? []), a]);
  }
  for (const [role, agents] of byRole) {
    const excess = agents.length - (wantedByRole.get(role) ?? 0);
    const free = agents.filter((a) => !busy.has(a.id) && (a.status === "idle" || failedStart(a)));
    const retired = new Set(
      excess <= 0
        ? []
        : free
            .sort(
              (a, b) =>
                Number(failedStart(b)) - Number(failedStart(a)) ||
                b.createdAt.localeCompare(a.createdAt) ||
                b.id.localeCompare(a.id),
            )
            .slice(0, excess)
            .map((a) => a.id),
    );
    plan.retire.push(...retired);
    // Kept agents whose start failed are started again (the daemon backs off between tries).
    plan.restart.push(...free.filter((a) => failedStart(a) && !retired.has(a.id)).map((a) => a.id));
  }
  return plan;
};
