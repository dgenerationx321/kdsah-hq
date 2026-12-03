import { currentPosition } from "../plan/milestones.js";
import {
  SIZE_WEIGHT,
  type AgentId,
  type AgentRow,
  type AgentsState,
  type MilestonesState,
  type PrioritiesState,
  type TaskId,
  type TaskRow,
  type TaskStatus,
  type TasksState,
} from "@kdsah-hq/shared";
import { patternsOverlap } from "../plan/overlap.js";

/** Task states that hold their paths (ADR 0023): from assignment until merged or abandoned. */
export const HOLDING: ReadonlySet<TaskStatus> = new Set<TaskStatus>([
  "assigned",
  "in_progress",
  "checks",
  "gates",
  "ready_to_merge",
  "blocked",
]);

/** Task states an agent is actively working in (they use a parallel slot). */
export const WORKING: ReadonlySet<TaskStatus> = new Set<TaskStatus>([
  "assigned",
  "in_progress",
  "checks",
  "gates",
]);

export interface SchedulerLimits {
  /** Agents the machine can still run, after every project's running work (§2.5 globalMachineFree). */
  machineFree: number;
  /** The project's `limits.maxParallel`. */
  projectMaxParallel: number;
  /** Per connected account (id), how many more of its agents may work; absent: no known limit. */
  accountFree?: Readonly<Record<string, number>>;
}

export interface SchedulerInput {
  /** Project paused, emergency stop, or budget pause (§2.5: nothing is assigned). */
  paused: boolean;
  tasks: TasksState;
  agents: AgentsState;
  milestones: MilestonesState;
  priorities: PrioritiesState;
  limits: SchedulerLimits;
  /** Tasks held while a change to them waits for the plan-change approval (ADR 0036). */
  held?: ReadonlySet<string>;
}

export interface Assignment {
  taskId: TaskId;
  agentId: AgentId;
  branch: string;
}

/** `cart page with qty` → `cart-page-with-qty` (§1.11 branch slug), at most 40 characters. */
export const branchSlug = (title: string): string =>
  title
    .toLowerCase()
    .normalize("NFKD")
    .replaceAll(/[^a-z0-9]+/gu, "-")
    .replaceAll(/^-+|-+$/gu, "")
    .slice(0, 40)
    .replace(/-+$/u, "");

export const branchFor = (agentId: string, task: Pick<TaskRow, "id" | "title">): string => {
  const slug = branchSlug(task.title);
  return slug === "" ? `${agentId}/${task.id}` : `${agentId}/${task.id}-${slug}`;
};

const pathsOf = (task: TaskRow): string[] => [...task.files, ...task.shared];

/**
 * One scheduler tick (§2.5, ADR 0027), pure: which ready tasks go to which free agents now. A task is
 * ready when it is `todo`, every need is `done`, and none of its paths (`files ∪ shared`) overlaps a path
 * held by another task. Ready tasks go in order — milestone, the lead's priority, size (S < M < L),
 * creation — each to an idle, signed-in agent of its role with no other task, preferring the agent that
 * did one of its needs (warm context). Slots: the machine's free agents, the project's parallel limit
 * minus its working tasks, and each account's free agents. The daemon records `task.assigned` for each.
 */
export const tick = (input: SchedulerInput): Assignment[] => {
  if (input.paused) return [];
  const tasks = Object.values(input.tasks);
  const working = tasks.filter((t) => WORKING.has(t.status)).length;
  let slots = Math.min(input.limits.machineFree, input.limits.projectMaxParallel - working);
  if (slots <= 0) return [];

  const held: TaskRow[] = tasks.filter((t) => HOLDING.has(t.status));
  const busy = new Set(
    tasks.filter((t) => t.assignee !== undefined && HOLDING.has(t.status)).map((t) => t.assignee),
  );
  const accountFree = new Map(Object.entries(input.limits.accountFree ?? {}));
  const position = (task: TaskRow): number =>
    input.milestones[task.milestoneId]?.position ?? Number.MAX_SAFE_INTEGER;
  const upTo = currentPosition(input.milestones);
  const rank = (task: TaskRow): number =>
    input.priorities[task.id]?.rank ?? Number.MAX_SAFE_INTEGER;

  const ready = tasks
    .filter((t) => t.status === "todo" && input.held?.has(t.id) !== true)
    // A reverted task waits until its revert PR is merged (ADR 0042, OQ-23).
    .filter((t) => t.revertPr === undefined)
    // A later milestone waits until every earlier one is reviewed and approved (approval 4, ADR 0040).
    // (A task whose milestone is unknown — older data — is not held; it sorts last.)
    .filter((t) => position(t) <= upTo || input.milestones[t.milestoneId] === undefined)
    .filter((t) => t.needs.every((need) => input.tasks[need]?.status === "done"))
    .sort(
      (a, b) =>
        position(a) - position(b) ||
        rank(a) - rank(b) ||
        SIZE_WEIGHT[a.size] - SIZE_WEIGHT[b.size] ||
        a.createdAt.localeCompare(b.createdAt) ||
        a.id.localeCompare(b.id),
    );
  const agents = Object.values(input.agents).sort(
    (a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id),
  );
  const eligible = (agent: AgentRow, task: TaskRow): boolean =>
    agent.role === task.role &&
    agent.status === "idle" &&
    !busy.has(agent.id) &&
    (agent.accountId === undefined || (accountFree.get(agent.accountId) ?? 1) > 0);

  const assignments: Assignment[] = [];
  for (const task of ready) {
    if (slots <= 0) break;
    const paths = pathsOf(task);
    const locked = held.some(
      (other) =>
        other.id !== task.id &&
        pathsOf(other).some((p) => paths.some((q) => patternsOverlap(p, q))),
    );
    if (locked) continue;
    const candidates = agents.filter((agent) => eligible(agent, task));
    const warm = candidates.find((agent) =>
      task.needs.some((need) => input.tasks[need]?.assignee === agent.id),
    );
    const agent = warm ?? candidates[0];
    if (agent === undefined) continue;
    assignments.push({ taskId: task.id, agentId: agent.id, branch: branchFor(agent.id, task) });
    // Within this tick the task now holds its paths, its agent is busy and a slot is used.
    held.push({ ...task, status: "assigned", assignee: agent.id });
    busy.add(agent.id);
    if (agent.accountId !== undefined && accountFree.has(agent.accountId)) {
      accountFree.set(agent.accountId, (accountFree.get(agent.accountId) ?? 0) - 1);
    }
    slots -= 1;
  }
  return assignments;
};
