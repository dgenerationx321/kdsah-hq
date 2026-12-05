import { z } from "zod";
import {
  ActorSchema,
  AgentIdSchema,
  MilestoneIdSchema,
  OpaqueIdSchema,
  RelPathSchema,
  TaskIdSchema,
} from "../ids.js";
import { createTask, writeHandoff } from "../mcp.js";
import { MessageKindSchema, TaskStatusSchema } from "../states.js";
import { ChangeReasonSchema, WorkerRoleSchema } from "../plan-fields.js";
import { defineEvent } from "./common.js";
import { TaskChangesSchema } from "./plan.js";

/** Task, message, handoff and tool events (§1.5, §1.8, §1.12). */

/** Where a task comes from when not from the plan: the setup wizard's test run (OQ-32, ADR 0067). */
export const TaskOriginSchema = z.literal("setup-test-run");
export type TaskOrigin = z.infer<typeof TaskOriginSchema>;

export const TaskCreated = defineEvent("task.created", {
  ...createTask.shape,
  /** A plan task's role is a worker's; the setup test run's is the lead's (OQ-32: its one write). */
  role: z.union([WorkerRoleSchema, z.literal("lead")]),
  origin: TaskOriginSchema.optional(),
  taskId: TaskIdSchema,
  milestoneId: MilestoneIdSchema,
  needs: z.array(TaskIdSchema),
  shared: z.array(RelPathSchema),
  /** HLD/LLD sections the task implements (ADR 0025); events before Phase 2 have none. */
  implements: z.array(z.string().min(1).max(200)).optional(),
  /** Why an L task stays whole (ADR 0025), for reviewers and gates. */
  sizeReason: z.string().min(10).max(500).optional(),
});

/** Branch name follows §1.11: `<agent>/<task-id>-<slug>`. */
export const TaskAssigned = defineEvent("task.assigned", {
  taskId: TaskIdSchema,
  agentId: AgentIdSchema,
  branch: z.string().regex(/^[a-z][a-z0-9-]*\/M\d+-T\d+(-[a-z0-9-]+)?$/, {
    error: "must look like meera/M2-T07-cart-page",
  }),
});

/** `from` lets the tasks projection reject a stale transition (§2.1). */
export const TaskStatusChanged = defineEvent("task.status", {
  taskId: TaskIdSchema,
  from: TaskStatusSchema,
  to: TaskStatusSchema,
  reason: z.string().min(1).max(500).optional(),
});

/** An approved `todo` task changed through the plan-change approval (ADR 0025 §5, ADR 0036). */
export const TaskRevised = defineEvent("task.revised", {
  taskId: TaskIdSchema,
  changes: TaskChangesSchema,
  reason: ChangeReasonSchema,
});

export const TaskReverted = defineEvent("task.reverted", {
  taskId: TaskIdSchema,
  prNumber: z.number().int().positive(),
  revertPrNumber: z.number().int().positive(),
});

/** Message endpoints: an actor, or `lead` as a role alias for the current lead (§2.4). */
const MessageEndpointSchema = z.union([ActorSchema, z.literal("lead")]);

export const MessageSent = defineEvent("message.sent", {
  messageId: OpaqueIdSchema,
  threadId: OpaqueIdSchema,
  fromId: MessageEndpointSchema,
  toId: MessageEndpointSchema,
  kind: MessageKindSchema,
  body: z.string().min(1).max(4000),
});

export const MessageDelivered = defineEvent("message.delivered", {
  messageId: OpaqueIdSchema,
  agentId: AgentIdSchema,
  via: z.enum(["check_inbox", "stop_hook"]),
});

export const HandoffWritten = defineEvent("handoff.written", {
  ...writeHandoff.shape,
  agentId: AgentIdSchema,
  risky: z.array(z.string()),
  leftOut: z.array(z.string()),
  files: z.array(RelPathSchema),
});

/** `target` is a repo path or a short redacted command summary; never full input or output. */
export const ToolUsed = defineEvent("tool.used", {
  agentId: AgentIdSchema,
  taskId: TaskIdSchema.optional(),
  tool: z.string().min(1).max(100),
  target: z.string().min(1).max(120).optional(),
  /** The `PreToolUse` guard's decision (P1-04); absent for `PostToolUse` records. */
  decision: z.enum(["allowed", "denied"]).optional(),
  /** The guard rule that decided, e.g. `file-scope` or `default-branch-push`. */
  rule: z
    .string()
    .regex(/^[a-z][a-z0-9-]{1,59}$/, { error: "must be a lowercase rule id like file-scope" })
    .optional(),
});

export const taskEvents = [
  TaskCreated,
  TaskAssigned,
  TaskStatusChanged,
  TaskReverted,
  TaskRevised,
  MessageSent,
  MessageDelivered,
  HandoffWritten,
  ToolUsed,
] as const;
