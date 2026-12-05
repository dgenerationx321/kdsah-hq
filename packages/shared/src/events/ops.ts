import { z } from "zod";
import { AgentIdSchema, OpaqueIdSchema, TaskIdSchema, TimestampSchema } from "../ids.js";
import { defineEvent, JsonValueSchema, UsageSchema } from "./common.js";

/** Inbox actions, cost and operational events (§1.9, §1.12, §1.14, §2.5). */

/** The four approval points (§1.9) plus the other Inbox items the spec names. */
export const ActionKindSchema = z.enum([
  "spec",
  "team",
  "merge",
  "milestone",
  "question",
  "access",
  "auth",
  "budget",
  "escalation",
]);
export type ActionKind = z.infer<typeof ActionKindSchema>;

export const ActionCreated = defineEvent("action.created", {
  actionId: OpaqueIdSchema,
  kind: ActionKindSchema,
  title: z.string().min(1).max(200),
  body: z.string().max(10_000).optional(),
  agentId: AgentIdSchema.optional(),
  taskId: TaskIdSchema.optional(),
  prNumber: z.number().int().positive().optional(),
  ref: z.string().min(1).max(200).optional(),
});

export const ActionResolved = defineEvent("action.resolved", {
  actionId: OpaqueIdSchema,
  resolution: z.enum(["approved", "edited", "denied", "answered"]),
  by: z.enum(["user", "autopilot"]),
  payload: JsonValueSchema.optional(),
});

export const UsageRecorded = defineEvent("usage.recorded", {
  agentId: AgentIdSchema,
  taskId: TaskIdSchema.optional(),
  usage: UsageSchema,
  /** API mode counts against budgets; subscription mode is shown as an API-equivalent (ADR 0032). */
  mode: z.enum(["api", "subscription"]).optional(),
  /** The transcript read and the byte offset after it, so a restart resumes there (ADR 0032). */
  transcriptPath: z.string().min(1).max(4096).optional(),
  nextOffset: z.number().int().nonnegative().optional(),
});

export const BudgetWarning = defineEvent("budget.warning", {
  scope: z.enum(["daily", "project"]),
  level: z.union([z.literal(80), z.literal(100)]),
  spentUsd: z.number().nonnegative(),
  limitUsd: z.number().positive(),
});

export const RatelimitPaused = defineEvent("ratelimit.paused", {
  agentId: AgentIdSchema,
  accountId: OpaqueIdSchema.optional(),
  resetAt: TimestampSchema.optional(),
});

export const RatelimitResumed = defineEvent("ratelimit.resumed", {
  agentId: AgentIdSchema,
});

export const WatchdogStuck = defineEvent("watchdog.stuck", {
  agentId: AgentIdSchema,
  taskId: TaskIdSchema.optional(),
  strike: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  action: z.enum(["nudge", "restart", "escalate"]),
  idleMinutes: z.number().nonnegative(),
});

export const EmergencyStop = defineEvent("emergency.stop", {
  scope: z.enum(["project", "all"]),
});

/**
 * The user confirmed a decision with a passkey (ADR 0011, ADR 0045): which item (or a settings change)
 * and which passkey, for the audit view. Recorded once the confirmation is verified, before the decision
 * is carried out.
 */
export const ApprovalConfirmed = defineEvent("approval.confirmed", {
  scope: z.enum(["action", "settings", "stack"]),
  actionId: OpaqueIdSchema.optional(),
  decision: z.string().min(1).max(40).optional(),
  /** The passkey's id as `GET /api/passkeys` lists it (never key material). */
  passkeyId: z.string().min(1).max(200),
});

export const opsEvents = [
  ActionCreated,
  ActionResolved,
  UsageRecorded,
  BudgetWarning,
  RatelimitPaused,
  RatelimitResumed,
  WatchdogStuck,
  EmergencyStop,
  ApprovalConfirmed,
] as const;
