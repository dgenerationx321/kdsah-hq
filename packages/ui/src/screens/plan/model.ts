import { waitReasons, type WaitReason } from "@kdsah-hq/core";
import type { TaskRow, TaskStatus } from "@kdsah-hq/shared";
import type { ProjectState } from "../../data/selectors.js";

/** Pure reads for the Plan screen (P3-06 part B): the board's columns and the graph's layout. */

/** The board's columns in flow order (§2.1); the last three show only when they hold a task. */
export const BOARD_COLUMNS: readonly TaskStatus[] = [
  "todo",
  "assigned",
  "in_progress",
  "checks",
  "gates",
  "ready_to_merge",
  "done",
  "blocked",
  "cancelled",
  "reverted",
];
const OPTIONAL = new Set<TaskStatus>(["blocked", "cancelled", "reverted"]);

const byMilestoneThenId =
  (state: ProjectState) =>
  (a: TaskRow, b: TaskRow): number =>
    (state.milestones[a.milestoneId]?.position ?? Number.MAX_SAFE_INTEGER) -
      (state.milestones[b.milestoneId]?.position ?? Number.MAX_SAFE_INTEGER) ||
    (state.priorities[a.id]?.rank ?? Number.MAX_SAFE_INTEGER) -
      (state.priorities[b.id]?.rank ?? Number.MAX_SAFE_INTEGER) ||
    a.id.localeCompare(b.id, undefined, { numeric: true });

/** Each shown column with its tasks, in plan order (milestone, the lead's priority, id). */
export const boardColumns = (state: ProjectState): { status: TaskStatus; tasks: TaskRow[] }[] => {
  const tasks = Object.values(state.tasks).sort(byMilestoneThenId(state));
  return BOARD_COLUMNS.map((status) => ({
    status,
    tasks: tasks.filter((t) => t.status === status),
  })).filter((c) => !OPTIONAL.has(c.status) || c.tasks.length > 0);
};

/** Why each waiting task waits (the scheduler's rules, ADR 0052). */
export const reasonsOf = (state: ProjectState): Record<string, WaitReason> =>
  waitReasons({
    tasks: state.tasks,
    milestones: state.milestones,
    held: new Set(Object.keys(state.planChanges)),
  });

/** What the layout needs of a task (approved or draft). */
export interface Laid {
  id: string;
  milestoneId: string;
  needs: readonly string[];
}

/** A node of the graph, placed. */
export interface PlacedNode {
  id: string;
  x: number;
  y: number;
  /** The milestone column it sits in. */
  milestoneId: string;
}

export const NODE_W = 220;
export const NODE_H = 76;
const GAP_X = 40;
const GAP_Y = 20;
const MILESTONE_GAP = 80;

/**
 * A small layered layout (no layout library): milestones as columns in plan order; inside each, tasks by
 * the depth of their `needs` within the milestone (left to right), stacked by id. Needs on tasks of
 * other milestones never move a task inside its own column.
 */
export const layoutGraph = (
  tasks: readonly Laid[],
  milestoneOrder: readonly string[],
): { nodes: PlacedNode[]; columns: { milestoneId: string; x: number; width: number }[] } => {
  const byId = new Map<string, Laid>(tasks.map((t) => [t.id, t]));
  const depth = new Map<string, number>();
  const depthOf = (id: string, seen: Set<string>): number => {
    const known = depth.get(id);
    if (known !== undefined) return known;
    const task = byId.get(id);
    if (task === undefined || seen.has(id)) return 0; // unknown or a cycle (validation refuses those)
    seen.add(id);
    const inside = task.needs
      .map((n) => byId.get(n))
      .filter((n): n is Laid => n?.milestoneId === task.milestoneId);
    const d = inside.length === 0 ? 0 : 1 + Math.max(...inside.map((n) => depthOf(n.id, seen)));
    depth.set(id, d);
    return d;
  };
  const order = [
    ...milestoneOrder,
    ...[...new Set(tasks.map((t) => t.milestoneId))]
      .filter((m) => !milestoneOrder.includes(m))
      .sort(),
  ];
  const nodes: PlacedNode[] = [];
  const columns: { milestoneId: string; x: number; width: number }[] = [];
  let x = 0;
  for (const milestoneId of order) {
    const inMilestone = tasks
      .filter((t) => t.milestoneId === milestoneId)
      .sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));
    if (inMilestone.length === 0) continue;
    const layers = new Map<number, string[]>();
    for (const t of inMilestone) {
      const d = depthOf(t.id, new Set());
      layers.set(d, [...(layers.get(d) ?? []), t.id]);
    }
    const width = Math.max(...layers.keys()) + 1;
    for (const [d, ids] of layers) {
      ids.forEach((id, row) => {
        nodes.push({ id, milestoneId, x: x + d * (NODE_W + GAP_X), y: row * (NODE_H + GAP_Y) });
      });
    }
    const span = width * NODE_W + (width - 1) * GAP_X;
    columns.push({ milestoneId, x, width: span });
    x += span + MILESTONE_GAP;
  }
  return { nodes, columns };
};

/** Lock edges: from each task holding a path to each waiting task it keeps from starting. */
export const lockEdges = (
  reasons: Readonly<Record<string, WaitReason>>,
): { from: string; to: string }[] =>
  Object.entries(reasons).flatMap(([to, reason]) =>
    reason.kind === "locked" ? reason.by.map((from) => ({ from, to })) : [],
  );
