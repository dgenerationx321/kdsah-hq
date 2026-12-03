import type {
  ActionsState,
  DraftTasksState,
  MilestoneReviewsState,
  MilestonesState,
  PlanChangesState,
  TasksState,
} from "@kdsah-hq/shared";

export interface MilestoneInput {
  milestones: MilestonesState;
  tasks: TasksState;
  draftTasks: DraftTasksState;
  planChanges: PlanChangesState;
  milestoneReviews: MilestoneReviewsState;
}

/**
 * Milestones whose review is due (ADR 0040, §1.9 "last task of milestone merged"): approved and open,
 * every approved task finished (done or cancelled) with at least one done, no draft task or pending plan
 * change in it, and not asked for yet. Ordered by position.
 */
export const milestonesDue = (input: MilestoneInput): string[] => {
  const tasks = Object.values(input.tasks);
  return Object.values(input.milestones)
    .filter((m) => m.status === "open" && input.milestoneReviews[m.id] === undefined)
    .filter((m) => {
      const own = tasks.filter((t) => t.milestoneId === m.id);
      if (!own.some((t) => t.status === "done")) return false;
      if (!own.every((t) => t.status === "done" || t.status === "cancelled")) return false;
      if (Object.values(input.draftTasks).some((d) => d.milestoneId === m.id)) return false;
      return !own.some((t) => input.planChanges[t.id] !== undefined);
    })
    .sort((a, b) => a.position - b.position)
    .map((m) => m.id);
};

/**
 * The position work may run up to (ADR 0040): tasks of a milestone wait until every earlier milestone
 * is completed (reviewed and approved, approval 4); the earliest open milestone is the current one.
 */
export const currentPosition = (milestones: MilestonesState): number => {
  const open = Object.values(milestones).filter((m) => m.status === "open");
  return open.length === 0 ? Number.MAX_SAFE_INTEGER : Math.min(...open.map((m) => m.position));
};

/**
 * The summary a lead restarts with after a milestone review (§1.9 "lead restarts with a summary"; ADR
 * 0040): built from events, never from the lead's memory — the plan, what was decided, what is open.
 */
export const leadSummary = (input: MilestoneInput & { actions: ActionsState }): string => {
  const milestones = Object.values(input.milestones).sort((a, b) => a.position - b.position);
  const tasks = Object.values(input.tasks);
  const plan = milestones.map((m) => {
    const own = tasks.filter((t) => t.milestoneId === m.id);
    const done = own.filter((t) => t.status === "done").length;
    const open = own.filter((t) => t.status !== "done" && t.status !== "cancelled");
    return `- ${m.id} ${m.title}: ${m.status === "completed" ? "completed" : "open"}; ${String(done)}/${String(own.length)} tasks done${open.length === 0 ? "" : `; open: ${open.map((t) => `${t.id} (${t.status})`).join(", ")}`}`;
  });
  const decisions = Object.values(input.actions)
    .filter((a) => a.status === "resolved" && a.kind !== "question")
    .slice(-15)
    .map((a) => `- ${a.kind}: ${a.title} → ${a.resolution ?? "resolved"}`);
  const waiting = Object.values(input.actions)
    .filter((a) => a.status === "open")
    .map((a) => `- ${a.kind}: ${a.title}`);
  const stuck = tasks
    .filter((t) => t.status === "blocked" || t.rounds > 0)
    .map(
      (t) =>
        `- ${t.id} ${t.title}: ${t.status}${t.rounds > 0 ? `, ${String(t.rounds)} gate rounds` : ""}`,
    );
  const text = [
    "Summary from HQ (built from events; trust it over your memory).",
    "",
    "Plan:",
    ...plan,
    "",
    "Recent decisions:",
    ...(decisions.length === 0 ? ["- none"] : decisions),
    "",
    "Waiting for the user:",
    ...(waiting.length === 0 ? ["- nothing"] : waiting),
    "",
    "Open issues:",
    ...(stuck.length === 0 ? ["- none"] : stuck),
    "",
    "Next: plan the next milestone's tasks (lead-planning) and propose the team again if it needs other roles.",
  ].join("\n");
  return text.length > 6000 ? `${text.slice(0, 5999)}…` : text;
};
