import { z } from "zod";
import { RelPathSchema, TaskIdSchema } from "./ids.js";
import { MessageKindSchema, SizeSchema } from "./states.js";

/** Team MCP tool input schemas, as written in full-project.md §2.4. */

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
});
export type CreateTaskInput = z.infer<typeof createTask>;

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
