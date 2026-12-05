import type {
  CreateMilestoneInput,
  CreateTaskInput,
  DraftMilestonesState,
  DraftTasksState,
  HqEvent,
  MilestoneId,
  MilestonesState,
  SetPriorityInput,
  TaskId,
  TaskNumbersState,
  TaskRow,
  TasksState,
  TeamProposalsState,
  PlanChangesState,
  SpecState,
  UpdateTaskInput,
} from "@kdsah-hq/shared";

/** The plan as the planner tools see it: approved and draft parts, and the numbers handed out. */
export interface PlannerState {
  milestones: MilestonesState;
  draftMilestones: DraftMilestonesState;
  tasks: TasksState;
  draftTasks: DraftTasksState;
  taskNumbers: TaskNumbersState;
  /** An open proposal freezes the draft: the user approves exactly what they were shown (ADR 0035). */
  teamProposals: TeamProposalsState;
  /** Changes to approved todo tasks waiting for approval (ADR 0036). */
  planChanges: PlanChangesState;
  /** The project's input and spec (ADR 0039): with an input, planning waits for approval 1. */
  spec?: SpecState;
}

/** Why the lead cannot plan yet: the user gave an input and has not approved its spec. */
export const specPending = (
  state: Pick<PlannerState, "spec">,
): { refused: string; fix: string } | undefined => {
  const spec = state.spec?.current;
  if (spec === undefined || spec.inputs.length === 0 || spec.status === "approved")
    return undefined;
  return {
    refused: "The spec is not approved yet, so the plan cannot start",
    fix:
      spec.status === "waiting"
        ? "Wait for the user to approve the spec (approval 1); their answers come as a message."
        : "Write the spec from the input and send it with submit_spec.",
  };
};

/**
 * Work on a task has started when it left `todo`, or when it is `todo` again with a branch, a PR or gate
 * rounds from an earlier attempt (an agent lost, §2.1). Such a task changes only through its PR.
 */
export const hasStarted = (task: TaskRow): boolean =>
  task.status !== "todo" ||
  task.branch !== undefined ||
  task.prNumber !== undefined ||
  task.rounds > 0;

/** Why the draft cannot change now: the spec is not approved, or a team proposal waits for the user. */
const frozen = (state: PlannerState): { refused: string; fix: string } | undefined =>
  specPending(state) ??
  (Object.values(state.teamProposals).some((p) => p.status === "open")
    ? {
        refused: "The plan is waiting for the user's approval, so it cannot change now",
        fix: "Wait for the decision; if the user sends it back, change the plan and call propose_team again.",
      }
    : undefined);

/** A planner call's result: the events to record, or why nothing is recorded (a plain sentence). */
export type PlannerOutcome =
  { events: HqEvent[]; taskId?: TaskId } | { refused: string; fix?: string };

/**
 * `create_milestone` (ADR 0025, 0034): drafts a milestone, re-drafts it (same position), or removes a
 * draft milestone with no draft tasks left. Approved milestones are never redrafted.
 */
export const draftMilestone = (
  state: PlannerState,
  input: CreateMilestoneInput,
): PlannerOutcome => {
  const wait = frozen(state);
  if (wait !== undefined) return wait;
  const id = input.milestoneId;
  if (id === "M0") {
    return {
      refused: "M0 is reserved for the setup test run",
      fix: "Number the plan's milestones from M1.",
    };
  }
  if (state.milestones[id] !== undefined) {
    return {
      refused: `Milestone ${id} is already approved, so the draft cannot change it`,
      fix: "Plan new work in a new milestone id, or add tasks to it with create_task.",
    };
  }
  const existing = state.draftMilestones[id];
  if (input.remove) {
    if (existing === undefined) {
      return {
        refused: `Milestone ${id} is not in the draft plan`,
        fix: "Call read_plan to see the draft milestones.",
      };
    }
    const left = Object.values(state.draftTasks)
      .filter((t) => t.milestoneId === id)
      .map((t) => t.id);
    if (left.length > 0) {
      return {
        refused: `Milestone ${id} still has draft tasks (${left.join(", ")})`,
        fix: "Remove or move those tasks with update_task first.",
      };
    }
    if (input.reason === undefined) return { refused: "Removing a milestone needs a reason" };
    return { events: [{ type: "plan.milestone.removed", milestoneId: id, reason: input.reason }] };
  }
  const { title, goal, acceptance } = input;
  if (title === undefined || goal === undefined || acceptance === undefined) {
    return { refused: "A milestone needs a title, a goal and acceptance criteria" };
  }
  const positions = [
    ...Object.values(state.milestones).map((m) => m.position),
    ...Object.values(state.draftMilestones).map((m) => m.position),
  ];
  const position = existing?.position ?? (positions.length === 0 ? 0 : Math.max(...positions) + 1);
  return {
    events: [
      { type: "plan.milestone.drafted", milestoneId: id, title, goal, acceptance, position },
    ],
  };
};

/** The id the next task of a milestone gets: one more than the highest ever (`M2-T07`). */
export const nextTaskId = (numbers: TaskNumbersState, milestoneId: MilestoneId): TaskId => {
  const next = (numbers[milestoneId]?.highest ?? 0) + 1;
  return `${milestoneId}-T${String(next).padStart(2, "0")}` as TaskId;
};

/**
 * `create_task` (ADR 0025): drafts a task in a draft or open approved milestone. HQ picks the id; the
 * plan-wide rules (needs, overlaps, sizes) are reported by `validatePlan`, not refused here, so the lead
 * can draft tasks in any order.
 */
export const draftTask = (state: PlannerState, input: CreateTaskInput): PlannerOutcome => {
  const wait = frozen(state);
  if (wait !== undefined) return wait;
  const milestoneId = input.milestoneId as MilestoneId;
  const approved = state.milestones[milestoneId];
  if (approved === undefined && state.draftMilestones[milestoneId] === undefined) {
    return {
      refused: `Milestone ${input.milestoneId} is not in the plan`,
      fix: "Create the milestone with create_milestone first.",
    };
  }
  if (approved?.status === "completed") {
    return {
      refused: `Milestone ${milestoneId} is completed, so it takes no new tasks`,
      fix: "Put the task in an open milestone, or create a new one.",
    };
  }
  const taskId = nextTaskId(state.taskNumbers, milestoneId);
  return {
    taskId,
    events: [
      {
        type: "plan.task.drafted",
        taskId,
        milestoneId,
        title: input.title,
        body: input.body,
        role: input.role,
        files: input.files,
        needs: input.needs,
        size: input.size,
        acceptance: input.acceptance,
        shared: input.shared,
        implements: input.implements,
        ...(input.sizeReason === undefined ? {} : { sizeReason: input.sizeReason }),
      },
    ],
  };
};

/**
 * `update_task` (ADR 0025, 0036): revises or removes a draft task; for an approved task that has not
 * started, drafts the change (or the cancellation) for the plan-change approval (ADR 0025 §5).
 */
export const reviseTask = (state: PlannerState, input: UpdateTaskInput): PlannerOutcome => {
  const wait = frozen(state);
  if (wait !== undefined) return wait;
  const { taskId, reason } = input;
  const approved = state.draftTasks[taskId] === undefined ? state.tasks[taskId] : undefined;
  if (state.draftTasks[taskId] === undefined && approved === undefined) {
    return {
      refused: `Task ${taskId} is not in the plan`,
      fix: "Call read_plan to see the tasks and their ids.",
    };
  }
  if (approved?.origin !== undefined) {
    return {
      refused: `Task ${taskId} is the setup test run, not a plan task`,
      fix: "Leave it as the user started it.",
    };
  }
  if (input.discard) {
    return state.planChanges[taskId] === undefined
      ? {
          refused: `Task ${taskId} has no pending change to discard`,
          fix: "discard withdraws a change or cancellation you drafted for an approved task.",
        }
      : { taskId, events: [{ type: "plan.change.discarded", taskId, reason }] };
  }
  if (approved !== undefined && hasStarted(approved)) {
    return {
      refused: `Task ${taskId} has started (${approved.status}${approved.prNumber === undefined ? "" : `, PR #${String(approved.prNumber)}`}); only tasks that have not started can change`,
      fix: "Started work changes only through its PR and the gates.",
    };
  }
  if (input.remove) {
    // An approved task is cancelled once the user approves the plan change (ADR 0036).
    return approved === undefined
      ? { taskId, events: [{ type: "plan.task.removed", taskId, reason }] }
      : { taskId, events: [{ type: "plan.cancel.drafted", taskId, reason }] };
  }
  const changes = {
    ...(input.title === undefined ? {} : { title: input.title }),
    ...(input.body === undefined ? {} : { body: input.body }),
    ...(input.role === undefined ? {} : { role: input.role }),
    ...(input.files === undefined ? {} : { files: input.files }),
    ...(input.needs === undefined ? {} : { needs: input.needs }),
    ...(input.size === undefined ? {} : { size: input.size }),
    ...(input.acceptance === undefined ? {} : { acceptance: input.acceptance }),
    ...(input.shared === undefined ? {} : { shared: input.shared }),
    ...(input.implements === undefined ? {} : { implements: input.implements }),
    ...(input.sizeReason === undefined ? {} : { sizeReason: input.sizeReason }),
  };
  if (approved !== undefined) {
    // Waits for the plan-change approval; the scheduler holds the task meanwhile (ADR 0036).
    return { taskId, events: [{ type: "plan.change.drafted", taskId, changes, reason }] };
  }
  return { taskId, events: [{ type: "plan.task.revised", taskId, changes, reason }] };
};

/**
 * `set_priority` (§1.8, ADR 0027): the lead's order for approved tasks that have not started (`todo`);
 * the scheduler still does the assigning.
 */
export const prioritize = (state: PlannerState, input: SetPriorityInput): PlannerOutcome => {
  for (const id of input.taskIds) {
    const task = state.tasks[id];
    if (task === undefined) {
      return state.draftTasks[id] === undefined
        ? { refused: `Task ${id} does not exist`, fix: "Call read_plan to see the task ids." }
        : {
            refused: `Task ${id} is still a draft; only approved tasks are ordered`,
            fix: "Set the priority after the user approves the plan.",
          };
    }
    if (task.origin !== undefined) {
      return {
        refused: `Task ${id} is the setup test run, not a plan task`,
        fix: "Order only the plan's tasks.",
      };
    }
    if (task.status !== "todo") {
      return {
        refused: `Task ${id} is ${task.status}; only tasks that have not started (todo) are ordered`,
        fix: "Leave started and finished tasks out of the list.",
      };
    }
  }
  return { events: [{ type: "tasks.prioritized", taskIds: input.taskIds }] };
};
