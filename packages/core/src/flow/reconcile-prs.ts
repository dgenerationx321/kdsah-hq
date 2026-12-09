import {
  TaskIdSchema,
  type ActionsState,
  type HqEvent,
  type PR,
  type PullRequestsState,
  type TaskId,
  type TaskStatus,
  type TasksState,
} from "@kdsah-hq/shared";

export interface ReconcileState {
  tasks: TasksState;
  pullRequests: PullRequestsState;
  actions: ActionsState;
}

/** `[M1-T07] Cart page` → `M1-T07` (§1.11: HQ links a PR to its task by the title). */
export const taskIdFromTitle = (title: string): TaskId | undefined => {
  const match = /^\[(M\d+-T\d+)\]/.exec(title.trim());
  const parsed = TaskIdSchema.safeParse(match?.[1]);
  return parsed.success ? parsed.data : undefined;
};

/**
 * Brings HQ's PR and task state in line with the git provider, which is the truth for PRs (§2.5).
 * Pure and idempotent: the same provider list applied twice yields no new events.
 *
 * - a new PR, or a new push to an open one → `pr.opened` (with the new head);
 * - an **open** PR whose current head has not been checked → its task goes (back) to `checks`,
 *   whichever state it was in, so no unchecked code ever reaches the merge item;
 * - a PR merged on the provider → `pr.merged`; a task in `ready_to_merge` becomes `done`, and an open
 *   merge item for that PR is resolved (the merge already happened, e.g. on GitHub).
 */
export const reconcilePrs = (
  state: ReconcileState,
  prs: readonly PR[],
  /** PRs Autopilot just merged (OQ-37, ADR 0086): recorded as its merges, not the user's. */
  autoMerged: ReadonlySet<number> = new Set(),
): HqEvent[] => {
  const events: HqEvent[] = [];
  const status = new Map<string, TaskStatus>(
    Object.values(state.tasks).map((task) => [task.id, task.status]),
  );
  const move = (taskId: TaskId, from: TaskStatus, to: TaskStatus, reason?: string): void => {
    events.push({
      type: "task.status",
      taskId,
      from,
      to,
      ...(reason === undefined ? {} : { reason }),
    });
    status.set(taskId, to);
  };

  for (const pr of [...prs].sort((a, b) => a.number - b.number)) {
    if (pr.state === "closed") continue; // closing without merge is a Phase 2 flow
    const taskId = taskIdFromTitle(pr.title);
    const linked = taskId !== undefined && state.tasks[taskId] !== undefined ? taskId : undefined;
    const known = state.pullRequests[String(pr.number)];
    const newHead = known === undefined || (known.state === "open" && pr.headSha !== known.headSha);

    if (newHead) {
      events.push({
        type: "pr.opened",
        prNumber: pr.number,
        ...(linked === undefined ? {} : { taskId: linked }),
        branch: pr.branch,
        title: pr.title,
        headSha: pr.headSha,
      });
    }

    if (pr.state === "open" && linked !== undefined && pr.headSha !== known?.checkedSha) {
      const current = status.get(linked);
      if (current === "checks" || current === "gates" || current === "ready_to_merge") {
        if (newHead && known !== undefined) move(linked, current, "in_progress", "new push");
      }
      if (status.get(linked) === "in_progress") move(linked, "in_progress", "checks");
    }

    if (pr.state === "merged" && known?.state !== "merged") {
      events.push({
        type: "pr.merged",
        prNumber: pr.number,
        ...(linked === undefined ? {} : { taskId: linked }),
        mergeSha: pr.mergeSha ?? pr.headSha,
        by: autoMerged.has(pr.number) ? "auto" : "user",
      });
      if (linked !== undefined && status.get(linked) === "ready_to_merge") {
        move(linked, "ready_to_merge", "done");
      }
      for (const action of Object.values(state.actions)) {
        if (action.kind === "merge" && action.status === "open" && action.prNumber === pr.number) {
          events.push({
            type: "action.resolved",
            actionId: action.id,
            resolution: "approved",
            by: autoMerged.has(pr.number) ? "autopilot" : "user",
          });
        }
      }
    }
  }
  return events;
};
