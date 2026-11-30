import {
  TaskIdSchema,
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
 * - a new PR → `pr.opened`, and its task moves `in_progress → checks`;
 * - a new push to an open PR → `pr.opened` again, and a task past `in_progress` goes back through
 *   checks (the new code must be checked again);
 * - a PR merged on the provider → `pr.merged`, and a task in `ready_to_merge` becomes `done`.
 */
export const reconcilePrs = (state: ReconcileState, prs: readonly PR[]): HqEvent[] => {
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
    const task = taskId === undefined ? undefined : state.tasks[taskId];
    const linked = task === undefined ? undefined : task.id;
    const known = state.pullRequests[String(pr.number)];

    const opened: HqEvent = {
      type: "pr.opened",
      prNumber: pr.number,
      ...(linked === undefined ? {} : { taskId: linked }),
      branch: pr.branch,
      title: pr.title,
      headSha: pr.headSha,
    };

    if (known === undefined) {
      events.push(opened);
      if (linked !== undefined && status.get(linked) === "in_progress")
        move(linked, "in_progress", "checks");
    } else if (known.state === "open" && pr.state === "open" && pr.headSha !== known.headSha) {
      events.push(opened);
      if (linked !== undefined) {
        const current = status.get(linked);
        if (current === "checks" || current === "gates" || current === "ready_to_merge") {
          move(linked, current, "in_progress", "new push");
        }
        if (status.get(linked) === "in_progress") move(linked, "in_progress", "checks");
      }
    }

    if (pr.state === "merged" && known?.state !== "merged") {
      events.push({
        type: "pr.merged",
        prNumber: pr.number,
        ...(linked === undefined ? {} : { taskId: linked }),
        mergeSha: pr.mergeSha ?? pr.headSha,
        by: "user",
      });
      if (linked !== undefined && status.get(linked) === "ready_to_merge") {
        move(linked, "ready_to_merge", "done");
      }
    }
  }
  return events;
};
