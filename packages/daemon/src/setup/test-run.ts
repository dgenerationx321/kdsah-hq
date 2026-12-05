import {
  HqError,
  MilestoneIdSchema,
  TaskIdSchema,
  type HqEvent,
  type TaskRow,
  type ActionsState,
  type TaskNumbersState,
  type TasksState,
} from "@kdsah-hq/shared";
import { nextTaskId } from "@kdsah-hq/core";
import { newOpaqueId } from "../crypto.js";

/** The default line the wizard proposes (the user edits it before starting). */
export const DEFAULT_TEST_RUN_LINE = "Built with KDSah-HQ.";

/** Test-run tasks are numbered in a milestone of their own that the plan never uses. */
const TEST_RUN_MILESTONE = "M0";

const testRunTasks = (tasks: TasksState): TaskRow[] =>
  Object.values(tasks)
    .filter((t) => t.origin === "setup-test-run")
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));

/** The newest test-run task, if any (the wizard shows it). */
export const latestTestRun = (tasks: TasksState): TaskRow | undefined => testRunTasks(tasks).at(-1);

/** A test-run task still in progress (not merged, not cancelled). */
export const openTestRun = (tasks: TasksState): TaskRow | undefined =>
  testRunTasks(tasks).find(
    (t) => t.status !== "done" && t.status !== "cancelled" && t.revertPr === undefined,
  );

/** The prompt a lead starts with while its test-run task is open. */
export const TEST_RUN_PROMPT =
  "First, the setup test run: call get_my_task, add exactly the line it names to README.md (the only file you may change), commit it with HQ-Task: <task id>, push the branch, and call open_pr. The user merges it with their passkey. Then go on with what follows.";

/**
 * The setup test run (§1.17, OQ-32, ADR 0067): one task for the lead — add a line the user chose to
 * README.md through a pull request — so the whole loop (task, branch, PR, HQ's checks, merge with the
 * passkey) is proven before the PRD. Not a plan task: no milestone row, no team, no approvals 1 or 2.
 */
export const testRunEvents = (
  tasks: TasksState,
  numbers: TaskNumbersState,
  line: string,
): HqEvent[] => {
  if (openTestRun(tasks) !== undefined) {
    throw new HqError("CONFLICT", "A test run is already under way", {
      fix: "Wait for its pull request (merge it from the Inbox), then start another if you like.",
    });
  }
  const taskId = TaskIdSchema.parse(
    nextTaskId(numbers, MilestoneIdSchema.parse(TEST_RUN_MILESTONE)),
  );
  return [
    {
      type: "task.created",
      taskId,
      milestoneId: MilestoneIdSchema.parse(TEST_RUN_MILESTONE),
      title: "Add a line to the README (setup test run)",
      body: `The setup test run: add this exact line to the end of README.md, and nothing else.\n\n${line}`,
      role: "lead",
      origin: "setup-test-run",
      files: ["README.md"],
      needs: [],
      shared: [],
      size: "S",
      acceptance: [`README.md ends with the line: ${line}`, "No other file changes."],
    },
    {
      type: "message.sent",
      messageId: newOpaqueId("msg"),
      threadId: newOpaqueId("thr"),
      fromId: "hq",
      toId: "lead",
      kind: "info",
      body: `The user started the setup test run: task ${taskId}. Call get_my_task and do it first.`,
    },
  ];
};

/**
 * Cancelling a started test run (OQ-33, answered): the task is cancelled, its open merge item closed, and
 * the lead told to stop. No passkey: it only stops work. Its PR, if one was opened, stays on the provider
 * for the user to close.
 */
export const cancelTestRunEvents = (tasks: TasksState, actions: ActionsState): HqEvent[] => {
  const run = openTestRun(tasks);
  if (run === undefined) {
    throw new HqError("CONFLICT", "No test run is under way", {
      fix: "Start one from the wizard's Test run step.",
    });
  }
  const items = Object.values(actions).filter((a) => a.status === "open" && a.taskId === run.id);
  return [
    ...items.map((a): HqEvent => ({
      type: "action.resolved",
      actionId: a.id,
      resolution: "denied",
      by: "user",
    })),
    { type: "task.status", taskId: run.id, from: run.status, to: "cancelled" },
    {
      type: "message.sent",
      messageId: newOpaqueId("msg"),
      threadId: newOpaqueId("thr"),
      fromId: "hq",
      toId: "lead",
      kind: "info",
      body: `The user cancelled the setup test run (${run.id}). Stop work on it and change nothing more; call check_inbox and carry on.`,
    },
  ];
};
