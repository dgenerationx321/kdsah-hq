import type {
  ActionsState,
  CheckResult,
  GateKind,
  HqEvent,
  IdGen,
  TaskRow,
} from "@kdsah-hq/shared";

/**
 * Events for a task in `checks` once HQ's own checks have run (§1.12 "verification before gates",
 * §2.5 gate pipeline). Failed checks are recorded as gate `checks` (P0-02 D1) and send the task back to
 * its author; passing checks move it on to the gates.
 */
export const eventsForChecks = (
  task: TaskRow,
  prNumber: number,
  result: CheckResult,
  ids: IdGen,
): HqEvent[] => {
  const run = { prNumber, gate: "checks" as const, runId: ids.next(), round: task.rounds + 1 };
  const events: HqEvent[] = [
    { type: "gate.started", ...run },
    { type: result.ok ? "gate.passed" : "gate.failed", ...run, report: result.report },
    {
      type: "task.status",
      taskId: task.id,
      from: "checks",
      to: result.ok ? "gates" : "in_progress",
    },
  ];
  if (!result.ok && task.assignee !== undefined) {
    // Red goes back to the author with the output (§2.5), so it can fix the PR without a gate.
    events.push({
      type: "message.sent",
      messageId: ids.next(),
      threadId: ids.next(),
      fromId: "hq",
      toId: task.assignee,
      kind: "info",
      body: checksFailedMessage(task, prNumber, result),
    });
  }
  return events;
};

/** What the author reads after a red run: the failing check and the end of its output (≤ 4000). */
export const checksFailedMessage = (
  task: TaskRow,
  prNumber: number,
  result: CheckResult,
): string => {
  const head = `HQ's checks failed on your PR #${String(prNumber)} (task ${task.id}). Fix it and push again:\n\n`;
  const detail = result.report.findings.map((f) => f.message).join("\n\n");
  if (head.length + detail.length <= 4000) return head + detail;
  // Too long: keep the first line (which check failed) and as much of the output's end as fits.
  const newline = detail.indexOf("\n");
  const first = (newline === -1 ? detail : detail.slice(0, newline)).slice(0, 500);
  const rest = newline === -1 ? "" : detail.slice(newline);
  const room = 4000 - head.length - first.length - 2;
  const end = Array.from(rest).slice(-Math.max(room, 0)).join(""); // never splits a character
  return `${head}${first}\n…${end}`.slice(0, 4000);
};

/** Whether the task's PR already has an open merge item in the Inbox. */
const hasOpenMergeAction = (actions: ActionsState, task: TaskRow): boolean =>
  Object.values(actions).some(
    (action) =>
      action.kind === "merge" &&
      action.status === "open" &&
      action.taskId === task.id &&
      action.prNumber === task.prNumber,
  );

/**
 * Moves a task through the gate stage. With no gates required (Phase 0, OQ-2) a task in `gates` goes
 * straight to `ready_to_merge`; a task ready to merge always has exactly one open merge item for its
 * PR (the user merges, §1.9). Safe to call again after a crash.
 */
export const eventsForGates = (
  task: TaskRow,
  requiredGates: readonly GateKind[],
  actions: ActionsState,
  ids: IdGen,
): HqEvent[] => {
  if (task.prNumber === undefined) return [];
  const events: HqEvent[] = [];
  let status = task.status;
  if (status === "gates" && requiredGates.length === 0) {
    events.push({ type: "task.status", taskId: task.id, from: "gates", to: "ready_to_merge" });
    status = "ready_to_merge";
  }
  if (status === "ready_to_merge" && !hasOpenMergeAction(actions, task)) {
    events.push({
      type: "action.created",
      actionId: ids.next(),
      kind: "merge",
      title: `Merge [${task.id}] ${task.title}`.slice(0, 200),
      taskId: task.id,
      prNumber: task.prNumber,
      ...(task.assignee === undefined ? {} : { agentId: task.assignee }),
    });
  }
  return events;
};
