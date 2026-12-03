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
 * Every piece of work in a milestone is finished (ADR 0040): it has approved tasks, each done or
 * cancelled (a milestone whose tasks were all cancelled is finished too — its review says so), and no
 * draft task or pending plan change is waiting to join it.
 */
export const milestoneFinished = (input: MilestoneInput, milestoneId: string): boolean => {
  const own = Object.values(input.tasks).filter((t) => t.milestoneId === milestoneId);
  if (own.length === 0) return false;
  if (!own.every((t) => t.status === "done" || t.status === "cancelled")) return false;
  if (Object.values(input.draftTasks).some((d) => d.milestoneId === milestoneId)) return false;
  return !own.some((t) => input.planChanges[t.id] !== undefined);
};

/**
 * Milestones whose review is due (ADR 0040, §1.9 "last task of milestone merged"): approved, open,
 * finished, and not asked for yet. Ordered by position.
 */
export const milestonesDue = (input: MilestoneInput): string[] =>
  Object.values(input.milestones)
    .filter((m) => m.status === "open" && input.milestoneReviews[m.id] === undefined)
    .filter((m) => milestoneFinished(input, m.id))
    .sort((a, b) => a.position - b.position)
    .map((m) => m.id);

/**
 * The position work may run up to (ADR 0040): tasks of a milestone wait until every earlier milestone
 * is completed (reviewed and approved, approval 4); the earliest open milestone is the current one.
 */
export const currentPosition = (milestones: MilestonesState): number => {
  const open = Object.values(milestones).filter((m) => m.status === "open");
  return open.length === 0 ? Number.MAX_SAFE_INTEGER : Math.min(...open.map((m) => m.position));
};

/** At most `max` lines of a section, then how many more there are. */
const capped = (lines: string[], max: number, none: string): string[] => {
  if (lines.length === 0) return [none];
  if (lines.length <= max) return lines;
  return [...lines.slice(-max), `- …and ${String(lines.length - max)} more`];
};

/**
 * The summary a lead restarts with after a milestone review (§1.9 "lead restarts with a summary"; ADR
 * 0040): built from events, never from the lead's memory — the next step first, then the plan, what was
 * decided, what waits for the user and what is still open; each section capped so all of it fits.
 */
export const leadSummary = (input: MilestoneInput & { actions: ActionsState }): string => {
  const milestones = Object.values(input.milestones).sort((a, b) => a.position - b.position);
  const tasks = Object.values(input.tasks);
  const finished = (status: string): boolean => status === "done" || status === "cancelled";
  const plan = milestones.map((m) => {
    const own = tasks.filter((t) => t.milestoneId === m.id);
    const done = own.filter((t) => t.status === "done").length;
    const open = own.filter((t) => !finished(t.status));
    const openText =
      open.length === 0
        ? ""
        : `; open: ${open
            .slice(0, 8)
            .map((t) => `${t.id} (${t.status})`)
            .join(", ")}${open.length > 8 ? ` and ${String(open.length - 8)} more` : ""}`;
    return `- ${m.id} ${m.title}: ${m.status === "completed" ? "completed" : "open"}; ${String(done)}/${String(own.length)} tasks done${openText}`;
  });
  const decisions = Object.values(input.actions)
    .filter((a) => a.status === "resolved" && a.kind !== "question")
    .map((a) => `- ${a.kind}: ${a.title} → ${a.resolution ?? "resolved"}`);
  const waiting = Object.values(input.actions)
    .filter((a) => a.status === "open")
    .map((a) => `- ${a.kind}: ${a.title}`);
  const stuck = tasks
    .filter((t) => !finished(t.status) && (t.status === "blocked" || t.rounds > 0))
    .map(
      (t) =>
        `- ${t.id} ${t.title}: ${t.status}${t.rounds > 0 ? `, ${String(t.rounds)} gate rounds` : ""}`,
    );
  const text = [
    "Summary from HQ (built from events; trust it over your memory).",
    "Next: plan the next milestone's tasks (lead-planning) and propose the team again if it needs other roles.",
    "",
    "Plan:",
    ...capped(plan, 20, "- no milestones"),
    "",
    "Recent decisions:",
    ...capped(decisions, 15, "- none"),
    "",
    "Waiting for the user:",
    ...capped(waiting, 10, "- nothing"),
    "",
    "Open issues:",
    ...capped(stuck, 15, "- none"),
  ].join("\n");
  return text.length > 6000 ? `${text.slice(0, 5999)}…` : text;
};
