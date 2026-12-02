import { z } from "zod";
import { MilestoneIdSchema, RelPathSchema, TaskIdSchema } from "./ids.js";
import { MessageKindSchema, SizeSchema } from "./states.js";

/**
 * Team MCP tool input schemas. The first group is written in full-project.md §2.4; the inputs §2.4 does
 * not spell out (§1.8's other tools) follow at the end (ADR 0007).
 */

/** `create_milestone` (lead; P2-01, ADR 0025): a milestone of the draft plan. */
export const createMilestone = z.object({
  milestoneId: MilestoneIdSchema,
  title: z
    .string()
    .min(5, { error: "must be at least 5 characters" })
    .max(80, { error: "must be at most 80 characters" }),
  goal: z
    .string()
    .min(10, { error: "must say what the milestone delivers in at least 10 characters" }),
  acceptance: z
    .array(z.string().min(5, { error: "must be at least 5 characters" }))
    .min(1, { error: "must have at least one criterion" }),
});
export type CreateMilestoneInput = z.infer<typeof createMilestone>;

export const createTask = z.object({
  milestoneId: z.string(),
  title: z
    .string()
    .min(5, { error: "must be at least 5 characters" })
    .max(80, { error: "must be at most 80 characters" }),
  body: z.string().min(20, { error: "must explain what and why in at least 20 characters" }),
  role: z.enum(["frontend-dev", "backend-dev", "qa", "security-engineer", "reviewer"]),
  files: z.array(RelPathSchema).min(1, { error: "must list at least one path or glob" }),
  needs: z.array(TaskIdSchema).default([]),
  size: SizeSchema,
  acceptance: z
    .array(z.string().min(5, { error: "must be at least 5 characters" }))
    .min(1, { error: "must have at least one criterion" }),
  shared: z.array(RelPathSchema).default([]),
  /** HLD/LLD sections this task implements, when the user gave a design (ADR 0025). */
  implements: z.array(z.string().min(1).max(200)).default([]),
  /** Why an L task is not split (§2.4: "L must be split unless justified"). */
  sizeReason: z.string().min(10, { error: "must explain in at least 10 characters" }).optional(),
});
export type CreateTaskInput = z.infer<typeof createTask>;

/** `update_task` (lead; ADR 0025): change or remove a task of the draft plan, with a reason. */
export const updateTask = z.object({
  taskId: TaskIdSchema,
  reason: z.string().min(5, { error: "must say why in at least 5 characters" }),
  remove: z.boolean().default(false),
  title: z.string().min(5).max(80).optional(),
  body: z.string().min(20).optional(),
  role: z.enum(["frontend-dev", "backend-dev", "qa", "security-engineer", "reviewer"]).optional(),
  files: z.array(RelPathSchema).min(1).optional(),
  needs: z.array(TaskIdSchema).optional(),
  size: SizeSchema.optional(),
  acceptance: z.array(z.string().min(5)).min(1).optional(),
  shared: z.array(RelPathSchema).optional(),
  implements: z.array(z.string().min(1).max(200)).optional(),
  sizeReason: z.string().min(10).optional(),
});
export type UpdateTaskInput = z.infer<typeof updateTask>;

export const proposeTeam = z.object({
  reason: z.string().min(20, { error: "must be at least 20 characters" }),
  agents: z
    .array(
      z.object({
        role: z.string(),
        count: z.number().int().min(1).max(4).default(1),
        type: z.enum(["always-on", "gate", "on-demand"]).optional(),
        cli: z.enum(["claude", "codex"]),
        modelTier: z.enum(["small", "medium", "large"]).optional(),
        joinAt: z.string().optional(),
        why: z.string().min(10, { error: "must be at least 10 characters" }),
      }),
    )
    .min(1, { error: "must propose at least one agent" }),
  parallelMax: z.number().int().min(1),
  estimate: z.object({
    milestones: z.number().int(),
    tokensByMilestone: z.array(z.enum(["low", "medium", "high"])),
  }),
});
export type ProposeTeamInput = z.infer<typeof proposeTeam>;

export const sendMessage = z.object({
  to: z.string(),
  kind: MessageKindSchema,
  threadId: z.string().optional(),
  body: z.string().min(1).max(4000),
});
export type SendMessageInput = z.infer<typeof sendMessage>;

export const writeHandoff = z.object({
  taskId: TaskIdSchema,
  summary: z.string().min(10, { error: "must be at least 10 characters" }),
  howToTest: z.array(z.string()).min(1, { error: "must list at least one step" }),
  risky: z.array(z.string()).default([]),
  leftOut: z.array(z.string()).default([]),
});
export type WriteHandoffInput = z.infer<typeof writeHandoff>;

export const requestAccess = z.object({
  kind: z.enum(["domain", "secret", "account"]),
  value: z.string(),
  reason: z.string().min(10, { error: "must be at least 10 characters" }),
  taskId: TaskIdSchema.optional(),
});
export type RequestAccessInput = z.infer<typeof requestAccess>;

export const FindingSchema = z.object({
  severity: z.enum(["critical", "high", "medium", "low", "note"]),
  file: RelPathSchema.optional(),
  line: z.number().int().optional(),
  message: z.string(),
  fix: z.string().optional(),
});
export type Finding = z.infer<typeof FindingSchema>;

export const submitGateReport = z.object({
  prNumber: z.number().int(),
  verdict: z.enum(["pass", "fail"]),
  findings: z.array(FindingSchema),
});
export type SubmitGateReportInput = z.infer<typeof submitGateReport>;

/* §1.8 tools whose inputs §2.4 does not define (ADR 0007). */

export const getMyTask = z.object({});
export type GetMyTaskInput = z.infer<typeof getMyTask>;

export const setMyStatus = z.object({
  text: z
    .string()
    .min(1, { error: "must not be empty" })
    .max(120, { error: "must be at most 120 characters" }),
});
export type SetMyStatusInput = z.infer<typeof setMyStatus>;

export const checkInbox = z.object({
  limit: z.number().int().min(1).max(50).default(20),
});
export type CheckInboxInput = z.infer<typeof checkInbox>;

export const askUser = z.object({
  question: z
    .string()
    .min(10, { error: "must be a full question of at least 10 characters" })
    .max(2000, { error: "must be at most 2000 characters" }),
  /** Suggested answers the user can pick; they can always answer in their own words. */
  options: z
    .array(
      z
        .string()
        .min(1, { error: "must not be empty" })
        .max(100, { error: "must be at most 100 characters" }),
    )
    .max(6, { error: "must offer at most 6 options" })
    .default([]),
  taskId: TaskIdSchema.optional(),
});
export type AskUserInput = z.infer<typeof askUser>;

export const readPlan = z.object({
  milestoneId: MilestoneIdSchema.optional(),
});
export type ReadPlanInput = z.infer<typeof readPlan>;

export const listWorkers = z.object({});
export type ListWorkersInput = z.infer<typeof listWorkers>;

export const setPriority = z.object({
  /** Ready tasks, highest priority first; the scheduler still does the assigning (§1.8). */
  taskIds: z
    .array(TaskIdSchema)
    .min(1, { error: "must list at least one task" })
    .max(200)
    .refine((ids) => new Set(ids).size === ids.length, { error: "must not list a task twice" }),
});
export type SetPriorityInput = z.infer<typeof setPriority>;

/**
 * The only text HQ ever types into an agent's terminal (§1.6): full messages are never typed; an idle
 * agent gets this nudge and reads its messages with `check_inbox`.
 */
export const WAKE_NUDGE = "You have new messages — call check_inbox";
