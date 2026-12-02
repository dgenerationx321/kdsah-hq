import { z } from "zod";
import { MilestoneIdSchema, RelPathSchema, TaskIdSchema } from "../ids.js";
import { SizeSchema } from "../states.js";
import { defineEvent } from "./common.js";

/**
 * The lead's draft plan (P2-01, ADR 0025). Planner tools write these while the lead plans; nothing is
 * scheduled from a draft. When the user approves team + plan (§1.9 approval 2), HQ turns the draft into
 * `plan.created` and `task.created` events. A sent-back plan stays a draft the lead keeps editing.
 */

const WorkerRoleSchema = z.enum([
  "frontend-dev",
  "backend-dev",
  "qa",
  "security-engineer",
  "reviewer",
]);

export const PlanMilestoneDrafted = defineEvent("plan.milestone.drafted", {
  milestoneId: MilestoneIdSchema,
  title: z.string().min(5).max(80),
  goal: z.string().min(10).max(2000),
  acceptance: z.array(z.string().min(5)).min(1),
  position: z.number().int().nonnegative(),
});

/** HQ numbers the task (`M<n>-T<nn>`); the rest is the lead's `create_task` input, validated. */
export const PlanTaskDrafted = defineEvent("plan.task.drafted", {
  taskId: TaskIdSchema,
  milestoneId: MilestoneIdSchema,
  title: z.string().min(5).max(80),
  body: z.string().min(20),
  role: WorkerRoleSchema,
  files: z.array(RelPathSchema).min(1),
  needs: z.array(TaskIdSchema),
  size: SizeSchema,
  acceptance: z.array(z.string().min(5)).min(1),
  shared: z.array(RelPathSchema),
  /** The design sections the task implements, when the user gave an HLD/LLD (ADR 0025). */
  implements: z.array(z.string().min(1).max(200)).optional(),
  /** Why an L task is not split (§2.4: "L must be split unless justified"). */
  sizeReason: z.string().min(10).max(500).optional(),
});

/** A change to a drafted task: only the fields given change. */
export const PlanTaskRevised = defineEvent("plan.task.revised", {
  taskId: TaskIdSchema,
  changes: z.strictObject({
    title: z.string().min(5).max(80).optional(),
    body: z.string().min(20).optional(),
    role: WorkerRoleSchema.optional(),
    files: z.array(RelPathSchema).min(1).optional(),
    needs: z.array(TaskIdSchema).optional(),
    size: SizeSchema.optional(),
    acceptance: z.array(z.string().min(5)).min(1).optional(),
    shared: z.array(RelPathSchema).optional(),
    implements: z.array(z.string().min(1).max(200)).optional(),
    sizeReason: z.string().min(10).max(500).optional(),
  }),
  reason: z.string().min(5).max(500),
});

export const PlanTaskRemoved = defineEvent("plan.task.removed", {
  taskId: TaskIdSchema,
  reason: z.string().min(5).max(500),
});

export const planEvents = [
  PlanMilestoneDrafted,
  PlanTaskDrafted,
  PlanTaskRevised,
  PlanTaskRemoved,
] as const;
