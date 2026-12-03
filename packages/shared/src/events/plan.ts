import { z } from "zod";
import { MilestoneIdSchema, TaskIdSchema } from "../ids.js";
import {
  AcceptanceSchema,
  ChangeReasonSchema,
  ImplementsSchema,
  MilestoneGoalSchema,
  MilestoneTitleSchema,
  SharedFilesSchema,
  SizeReasonSchema,
  TaskBodySchema,
  TaskFilesSchema,
  TaskTitleSchema,
  WorkerRoleSchema,
} from "../plan-fields.js";
import { SizeSchema } from "../states.js";
import { defineEvent } from "./common.js";

/**
 * The lead's draft plan (P2-01, ADR 0025). Planner tools write these while the lead plans; nothing is
 * scheduled from a draft. When the user approves team + plan (§1.9 approval 2), HQ turns the draft into
 * `plan.created` and `task.created` events. A sent-back plan stays a draft the lead keeps editing.
 * Field limits are the planner tools' own (`plan-fields.ts`).
 */

/** Drafting a milestone that is already in the draft replaces it (that is how a milestone is revised). */
export const PlanMilestoneDrafted = defineEvent("plan.milestone.drafted", {
  milestoneId: MilestoneIdSchema,
  title: MilestoneTitleSchema,
  goal: MilestoneGoalSchema,
  acceptance: AcceptanceSchema,
  position: z.number().int().nonnegative(),
});

/** Only a milestone with no draft tasks left can be removed (the tool checks it first). */
export const PlanMilestoneRemoved = defineEvent("plan.milestone.removed", {
  milestoneId: MilestoneIdSchema,
  reason: ChangeReasonSchema,
});

/**
 * HQ numbers the task `M<n>-T<nn>`: one more than the highest number ever drafted or created in that
 * milestone, never reused (ADR 0025). The rest is the lead's `create_task` input, validated.
 */
export const PlanTaskDrafted = defineEvent("plan.task.drafted", {
  taskId: TaskIdSchema,
  milestoneId: MilestoneIdSchema,
  title: TaskTitleSchema,
  body: TaskBodySchema,
  role: WorkerRoleSchema,
  files: TaskFilesSchema,
  needs: z.array(TaskIdSchema),
  size: SizeSchema,
  acceptance: AcceptanceSchema,
  shared: SharedFilesSchema,
  implements: ImplementsSchema.optional(),
  sizeReason: SizeReasonSchema.optional(),
});

/** The fields a task change may set (drafts and approved `todo` tasks alike); at least one. */
export const TaskChangesSchema = z
  .strictObject({
    title: TaskTitleSchema.optional(),
    body: TaskBodySchema.optional(),
    role: WorkerRoleSchema.optional(),
    files: TaskFilesSchema.optional(),
    needs: z.array(TaskIdSchema).optional(),
    size: SizeSchema.optional(),
    acceptance: AcceptanceSchema.optional(),
    shared: SharedFilesSchema.optional(),
    implements: ImplementsSchema.optional(),
    sizeReason: SizeReasonSchema.optional(),
  })
  .refine((changes) => Object.values(changes).some((v) => v !== undefined), {
    error: "must change at least one field",
  });
export type TaskChanges = z.infer<typeof TaskChangesSchema>;

/**
 * A change to an approved task that has not started, waiting for the plan-change approval (ADR 0025 §5,
 * ADR 0036). Drafting again merges the fields; approval records `task.revised`.
 */
export const PlanChangeDrafted = defineEvent("plan.change.drafted", {
  taskId: TaskIdSchema,
  changes: TaskChangesSchema,
  reason: ChangeReasonSchema,
});

/** The lead withdraws a pending change or cancellation; the task is no longer held (ADR 0036). */
export const PlanChangeDiscarded = defineEvent("plan.change.discarded", {
  taskId: TaskIdSchema,
  reason: ChangeReasonSchema,
});

/** Cancelling an approved task that has not started, waiting for the plan-change approval (ADR 0036). */
export const PlanCancelDrafted = defineEvent("plan.cancel.drafted", {
  taskId: TaskIdSchema,
  reason: ChangeReasonSchema,
});

/** A change to a drafted task: only the fields given change; a task moves milestones by remove + create. */
export const PlanTaskRevised = defineEvent("plan.task.revised", {
  taskId: TaskIdSchema,
  changes: z
    .strictObject({
      title: TaskTitleSchema.optional(),
      body: TaskBodySchema.optional(),
      role: WorkerRoleSchema.optional(),
      files: TaskFilesSchema.optional(),
      needs: z.array(TaskIdSchema).optional(),
      size: SizeSchema.optional(),
      acceptance: AcceptanceSchema.optional(),
      shared: SharedFilesSchema.optional(),
      implements: ImplementsSchema.optional(),
      sizeReason: SizeReasonSchema.optional(),
    })
    .refine((changes) => Object.values(changes).some((v) => v !== undefined), {
      error: "must change at least one field",
    }),
  reason: ChangeReasonSchema,
});

export const PlanTaskRemoved = defineEvent("plan.task.removed", {
  taskId: TaskIdSchema,
  reason: ChangeReasonSchema,
});

/**
 * The lead's order for ready tasks (`set_priority`, §1.8; ADR 0027): highest first. The scheduler still
 * does the assigning; tasks not listed keep their natural order after the listed ones.
 */
export const TasksPrioritized = defineEvent("tasks.prioritized", {
  taskIds: z
    .array(TaskIdSchema)
    .min(1)
    .max(200)
    .refine((ids) => new Set(ids).size === ids.length, { error: "lists a task more than once" }),
});

export const planEvents = [
  PlanMilestoneDrafted,
  PlanMilestoneRemoved,
  PlanTaskDrafted,
  PlanTaskRevised,
  PlanTaskRemoved,
  TasksPrioritized,
  PlanChangeDrafted,
  PlanCancelDrafted,
  PlanChangeDiscarded,
] as const;
