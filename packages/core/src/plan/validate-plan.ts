import type {
  DraftMilestonesState,
  DraftTask,
  DraftTasksState,
  MilestonesState,
  PlanChangesState,
  TaskRow,
  TasksState,
} from "@kdsah-hq/shared";
import { firstOverlap } from "./overlap.js";

/** Why a plan cannot be proposed yet; `message` is the plain sentence the lead reads (§2.4). */
export interface PlanProblem {
  code:
    | "unknown-milestone"
    | "unknown-need"
    | "cancelled-need"
    | "need-later-milestone"
    | "cycle"
    | "size-l"
    | "overlap"
    | "overlap-running"
    | "empty-milestone"
    | "completed-milestone";
  taskId?: string;
  milestoneId?: string;
  message: string;
}

export interface PlanInput {
  draftMilestones: DraftMilestonesState;
  draftTasks: DraftTasksState;
  milestones: MilestonesState;
  tasks: TasksState;
  /** Changes to approved todo tasks waiting for approval (ADR 0036): checked as if applied. */
  planChanges?: PlanChangesState;
}

/** Approved tasks that still run or wait to run (not finished or abandoned). */
const LIVE: ReadonlySet<TaskRow["status"]> = new Set([
  "todo",
  "assigned",
  "in_progress",
  "checks",
  "gates",
  "ready_to_merge",
  "blocked",
]);

interface Node {
  id: string;
  milestoneId: string;
  needs: readonly string[];
  files: readonly string[];
  shared: readonly string[];
}

/**
 * Checks the lead's draft plan before it reaches the user (§1.10.1 "HQ validation that rejects a bad
 * plan with reasons"; ADR 0026). Pure: the planner tools call it, nothing else. Every problem says what
 * is wrong and what to do, in the words the lead's skills expect.
 */
export const validatePlan = (input: PlanInput): PlanProblem[] => {
  const problems: PlanProblem[] = [];
  const positions = new Map<string, number>();
  for (const m of Object.values(input.milestones)) positions.set(m.id, m.position);
  for (const m of Object.values(input.draftMilestones)) positions.set(m.id, m.position);

  // An approved todo task with a pending change is checked as the changed task, like a draft; one
  // pending cancellation is checked as cancelled (ADR 0036).
  const changes = input.planChanges ?? {};
  const cancelling = (id: string): boolean => changes[id]?.cancel === true;
  const changed: DraftTask[] = Object.values(changes).flatMap((change) => {
    const task = input.tasks[change.taskId];
    if (task === undefined || change.cancel === true) return [];
    const c = change.changes;
    const sizeReason = c.sizeReason ?? task.sizeReason;
    const draft: DraftTask = {
      id: task.id,
      milestoneId: task.milestoneId,
      title: c.title ?? task.title,
      body: c.body ?? task.body,
      role: c.role ?? (task.role as DraftTask["role"]),
      files: c.files ?? task.files,
      needs: c.needs ?? task.needs,
      size: c.size ?? task.size,
      acceptance: c.acceptance ?? task.acceptance,
      shared: c.shared ?? task.shared,
      implements: c.implements ?? task.implements ?? [],
      ...(sizeReason === undefined ? {} : { sizeReason }),
    };
    return [draft];
  });
  const drafts = [...Object.values(input.draftTasks), ...changed];
  const live = Object.values(input.tasks).filter(
    (t) => LIVE.has(t.status) && changes[t.id] === undefined,
  );
  const nodes = new Map<string, Node>();
  for (const t of live) nodes.set(t.id, t);
  for (const t of drafts) nodes.set(t.id, t);
  const known = (id: string): boolean => nodes.has(id) || input.tasks[id] !== undefined;

  for (const task of live) {
    for (const need of task.needs) {
      if (cancelling(need)) {
        problems.push({
          code: "cancelled-need",
          taskId: task.id,
          message: `Task ${task.id} needs ${need}, which this plan change cancels; change ${task.id}'s needs too`,
        });
      }
    }
  }

  for (const task of drafts) {
    if (input.milestones[task.milestoneId]?.status === "completed") {
      problems.push({
        code: "completed-milestone",
        taskId: task.id,
        message: `Task ${task.id} is in milestone ${task.milestoneId}, which is completed; remove it and create it in an open milestone`,
      });
    }
    if (!positions.has(task.milestoneId)) {
      problems.push({
        code: "unknown-milestone",
        taskId: task.id,
        message: `Task ${task.id} is in milestone ${task.milestoneId}, which is not in the plan; create the milestone first`,
      });
    }
    for (const need of task.needs) {
      if (input.tasks[need]?.status === "cancelled" || cancelling(need)) {
        problems.push({
          code: "cancelled-need",
          taskId: task.id,
          message: `Task ${task.id} needs ${need}, which was cancelled; drop the need`,
        });
        continue;
      }
      if (!known(need)) {
        problems.push({
          code: "unknown-need",
          taskId: task.id,
          message: `Task ${task.id} needs ${need}, which is not in the plan; fix the id or create that task`,
        });
        continue;
      }
      const needMilestone = nodes.get(need)?.milestoneId ?? input.tasks[need]?.milestoneId;
      const here = positions.get(task.milestoneId);
      const there = needMilestone === undefined ? undefined : positions.get(needMilestone);
      if (here !== undefined && there !== undefined && there > here) {
        problems.push({
          code: "need-later-milestone",
          taskId: task.id,
          message: `Task ${task.id} needs ${need} from a later milestone (${String(needMilestone)}); reorder the tasks or the milestones`,
        });
      }
    }
    if (task.size === "L" && task.sizeReason === undefined) {
      problems.push({
        code: "size-l",
        taskId: task.id,
        message: `Task ${task.id} has size L; split it or add a reason`,
      });
    }
  }

  problems.push(...cycles(drafts, nodes));

  const reach = reachability(nodes);
  const related = (a: string, b: string): boolean =>
    reach.get(a)?.has(b) === true || reach.get(b)?.has(a) === true;
  /**
   * Agents write `files ∪ shared` (the guard allows both), so both are compared. A pair both tasks list
   * as shared is serialised by the locks (§2.5 locks `shared`); every other pair is a conflict.
   */
  const conflict = (a: Node, b: Node): { a: string; b: string } | undefined =>
    firstOverlap(
      [...a.files, ...a.shared],
      [...b.files, ...b.shared],
      (pair) => a.shared.includes(pair.a) && b.shared.includes(pair.b),
    );

  for (const [i, a] of drafts.entries()) {
    for (const b of drafts.slice(i + 1)) {
      if (related(a.id, b.id)) continue;
      const hit = conflict(a, b);
      if (hit !== undefined) {
        problems.push({
          code: "overlap",
          taskId: b.id,
          message: `Tasks ${a.id} and ${b.id} can run at the same time but both change ${hit.a === hit.b ? hit.a : `${hit.a} / ${hit.b}`}; add a need between them, or list the path in both tasks' shared`,
        });
      }
    }
    for (const running of live) {
      if (related(a.id, running.id)) continue;
      const hit = conflict(a, running);
      if (hit !== undefined) {
        problems.push({
          code: "overlap-running",
          taskId: a.id,
          message: `Task ${a.id}'s files overlap with approved task ${running.id} (${hit.a}); add a need on ${running.id} or move the shared part into its own task`,
        });
      }
    }
  }

  // The milestone being planned now (the earliest draft one) must have its tasks.
  const current = Object.values(input.draftMilestones).sort((x, y) => x.position - y.position)[0];
  if (current !== undefined && !drafts.some((t) => t.milestoneId === current.id)) {
    const approved = Object.values(input.tasks).some((t) => t.milestoneId === current.id);
    if (!approved) {
      problems.push({
        code: "empty-milestone",
        milestoneId: current.id,
        message: `Milestone ${current.id} has no tasks; add its tasks before proposing the team`,
      });
    }
  }
  return problems;
};

/** Each cycle among the draft tasks' needs, once, with its path. */
const cycles = (drafts: readonly DraftTask[], nodes: ReadonlyMap<string, Node>): PlanProblem[] => {
  const problems: PlanProblem[] = [];
  const state = new Map<string, "visiting" | "done">();
  const seen = new Set<string>();
  const visit = (id: string, path: string[]): void => {
    const mark = state.get(id);
    if (mark === "done") return;
    if (mark === "visiting") {
      const loop = [...path.slice(path.indexOf(id)), id];
      const key = [...loop.slice(0, -1)].sort().join(",");
      if (!seen.has(key)) {
        seen.add(key);
        problems.push({
          code: "cycle",
          taskId: id,
          message: `Task ${id}: needs creates a cycle (${loop.join(" → ")}); reorder the needs`,
        });
      }
      return;
    }
    state.set(id, "visiting");
    for (const need of nodes.get(id)?.needs ?? []) visit(need, [...path, id]);
    state.set(id, "done");
  };
  for (const task of drafts) visit(task.id, []);
  return problems;
};

/** For every task, every task it needs directly or through others. */
const reachability = (nodes: ReadonlyMap<string, Node>): Map<string, Set<string>> => {
  const memo = new Map<string, Set<string>>();
  const of = (id: string, stack: Set<string>): Set<string> => {
    const cached = memo.get(id);
    if (cached !== undefined) return cached;
    const all = new Set<string>();
    if (stack.has(id)) return all; // a cycle is reported elsewhere
    stack.add(id);
    for (const need of nodes.get(id)?.needs ?? []) {
      all.add(need);
      for (const deeper of of(need, stack)) all.add(deeper);
    }
    stack.delete(id);
    memo.set(id, all);
    return all;
  };
  for (const id of nodes.keys()) of(id, new Set());
  return memo;
};
