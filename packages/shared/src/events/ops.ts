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

export const opsEvents = [
  ActionCreated,
  ActionResolved,
  UsageRecorded,
  BudgetWarning,
  RatelimitPaused,
  RatelimitResumed,
  WatchdogStuck,
  EmergencyStop,
] as const;
