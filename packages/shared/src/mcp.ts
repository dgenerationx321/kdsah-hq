import { z } from "zod";
import { MilestoneIdSchema, RelPathSchema, TaskIdSchema } from "./ids.js";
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
} from "./plan-fields.js";
import { MessageKindSchema, SizeSchema } from "./states.js";

/**
 * Team MCP tool input schemas. The first group is written in full-project.md §2.4; the inputs §2.4 does
 * not spell out (§1.8's other tools) follow at the end (ADR 0007).
 */

/** One question in the lead's spec, with the default HQ applies when the user does not answer. */
export const SpecQuestionSchema = z.object({
  id: z.string().regex(/^Q\d{1,3}$/, { error: "must look like Q1" }),
  question: z
    .string()
    .min(5, { error: "must be at least 5 characters" })
    .max(1000, { error: "must be at most 1000 characters" }),
  suggestedDefault: z
    .string()
    .min(1, { error: "must not be empty" })
    .max(1000, { error: "must be at most 1000 characters" }),
});
export type SpecQuestion = z.infer<typeof SpecQuestionSchema>;

/**
 * `submit_spec` (lead; OQ-19, ADR 0039): the spec in Markdown and its questions, each with a suggested
 * default. HQ stores it and asks the user to approve it (approval 1).
 */
export const submitSpec = z.object({
  markdown: z
    .string()
    .min(50, { error: "must be the whole spec (at least 50 characters)" })
    .max(200_000, { error: "must be at most 200000 characters; link long material instead" }),
  questions: z
    .array(SpecQuestionSchema)
    .max(30, { error: "must ask at most 30 questions; ask only what needs the user" })
    .default([])
    .refine((qs) => new Set(qs.map((q) => q.id)).size === qs.length, {
      error: "must not use a question id twice",
    }),
});
export type SubmitSpecInput = z.infer<typeof submitSpec>;

/**
 * `submit_milestone_review` (lead; OQ-19, ADR 0040): the review of a milestone whose tasks are all done —
 * what was built, how to see it, each acceptance criterion with its status. HQ asks the user (approval 4).
 */
export const submitMilestoneReview = z.object({
  milestoneId: MilestoneIdSchema,
  markdown: z
    .string()
    .min(50, { error: "must be the whole review (at least 50 characters)" })
    .max(100_000, { error: "must be at most 100000 characters" }),
});
export type SubmitMilestoneReviewInput = z.infer<typeof submitMilestoneReview>;

/** The milestone fields `create_milestone` needs unless it removes the milestone. */
const MILESTONE_FIELDS = ["title", "goal", "acceptance"] as const;

/**
 * `create_milestone` (lead; P2-01, ADR 0025): a milestone of the draft plan; again = revise it. With
 * `remove` and a `reason` it takes a draft milestone with no draft tasks out of the plan (ADR 0034).
 */
export const createMilestone = z
  .object({
    milestoneId: MilestoneIdSchema,
    title: MilestoneTitleSchema.optional(),
    goal: MilestoneGoalSchema.optional(),
    acceptance: AcceptanceSchema.optional(),
    remove: z.boolean().default(false),
    reason: ChangeReasonSchema.optional(),
  })
  .superRefine((input, ctx) => {
    for (const key of MILESTONE_FIELDS) {
      if (input.remove && input[key] !== undefined) {
        ctx.addIssue({
          code: "custom",
          path: [key],
          message: "must be left out when remove is true",
        });
      }
      if (!input.remove && input[key] === undefined) {
        ctx.addIssue({ code: "custom", path: [key], message: "is required" });
      }
    }
    if (input.remove && input.reason === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["reason"],
        message: "must say why the milestone goes",
      });
    }
    if (!input.remove && input.reason !== undefined) {
      ctx.addIssue({ code: "custom", path: ["reason"], message: "is only for remove" });
    }
  });
export type CreateMilestoneInput = z.infer<typeof createMilestone>;

export const createTask = z.object({
  milestoneId: z.string(),
  title: TaskTitleSchema,
  body: TaskBodySchema, // what and why, not how-to essays
  role: WorkerRoleSchema,
  files: TaskFilesSchema, // paths or globs the task may change
  needs: z.array(TaskIdSchema).default([]),
  size: SizeSchema, // L must be split unless justified (sizeReason)
  acceptance: AcceptanceSchema, // each becomes a test or a check
  shared: SharedFilesSchema.default([]), // files that need a lock
  /** HLD/LLD sections this task implements, when the user gave a design (ADR 0025). */
  implements: ImplementsSchema.default([]),
  /** Why an L task is not split (§2.4: "L must be split unless justified"). */
  sizeReason: SizeReasonSchema.optional(),
});
export type CreateTaskInput = z.infer<typeof createTask>;

/** `update_task` fields that say which task and why, not what changes. */
const UPDATE_META = new Set(["taskId", "reason", "remove", "discard"]);

/**
 * `update_task` (lead; ADR 0025, 0036): change fields of a draft task, or remove it, with a reason. A task
 * moves to another milestone by removing it and creating it there (it gets a new id). On an approved task
 * that has not started, it drafts a change or a cancellation; `discard` withdraws that pending change.
 */
export const updateTask = z
  .object({
    taskId: TaskIdSchema,
    reason: ChangeReasonSchema,
    remove: z.boolean().default(false),
    discard: z.boolean().default(false),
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
  .refine(
    (input) => {
      const changed = Object.entries(input).some(
        ([key, value]) => !UPDATE_META.has(key) && value !== undefined,
      );
      return [input.remove, input.discard, changed].filter(Boolean).length === 1;
    },
    {
      path: ["remove"],
      error:
        "must be true with no other field, or false with at least one field to change (or discard: true alone)",
    },
  );
export type UpdateTaskInput = z.infer<typeof updateTask>;

/** One line of a team proposal (§1.9): a role, how many, which CLI and why. */
export const ProposedAgentSchema = z.object({
  role: z.string(),
  count: z.number().int().min(1).max(4).default(1),
  type: z.enum(["always-on", "gate", "on-demand"]).optional(),
  cli: z.enum(["claude", "codex"]),
  modelTier: z.enum(["small", "medium", "large"]).optional(),
  joinAt: z.string().optional(),
  why: z
    .string()
    .min(10, { error: "must be at least 10 characters" })
    .max(300, { error: "must be at most 300 characters" }),
});
export type ProposedAgent = z.infer<typeof ProposedAgentSchema>;

export const proposeTeam = z.object({
  reason: z
    .string()
    .min(20, { error: "must be at least 20 characters" })
    .max(2000, { error: "must be at most 2000 characters" }),
  agents: z.array(ProposedAgentSchema).min(1, { error: "must propose at least one agent" }),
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

/**
 * `open_pr` (ADR 0066): HQ opens the pull request (merge request on GitLab) for the caller's own task,
 * from the task's branch, with the user's token — agents never hold one. The title gets the task id in
 * front when it does not start with it (§1.11: HQ links a PR to its task by the title).
 */
export const openPr = z.object({
  taskId: TaskIdSchema,
  title: z.string().trim().min(1).max(200),
  body: z.string().max(20_000).default(""),
});
export type OpenPrInput = z.infer<typeof openPr>;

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

/**
 * The lead passes a teammate's question to the user (OQ-38, ADR 0087): the user's answer goes back to
 * the teammate who asked, in their thread.
 */
export const escalateQuestion = z.object({
  /** The thread of the teammate's question (from check_inbox). */
  threadId: z.string().min(1).max(100),
  /** What the lead adds for the user: what they checked, and their suggested default. */
  note: z.string().max(2000, { error: "must be at most 2000 characters" }).default(""),
});
export type EscalateQuestionInput = z.infer<typeof escalateQuestion>;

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
