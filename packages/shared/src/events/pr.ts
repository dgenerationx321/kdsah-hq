import { z } from "zod";
import { AgentIdSchema, GitShaSchema, OpaqueIdSchema, TaskIdSchema } from "../ids.js";
import { GateKindSchema } from "../states.js";
import { defineEvent, GateReportSchema } from "./common.js";

/** Pull request and gate events (§1.5, §2.5). The git provider is the truth for PR state. */

const PrNumberSchema = z.number().int().positive();

/** Also emitted for a new push to an open PR: `headSha` changes, checks run again (§2.5). */
export const PrOpened = defineEvent("pr.opened", {
  prNumber: PrNumberSchema,
  taskId: TaskIdSchema.optional(),
  branch: z.string().min(1),
  title: z.string().min(1),
  headSha: GitShaSchema,
  url: z.url().optional(),
});

export const PrMerged = defineEvent("pr.merged", {
  prNumber: PrNumberSchema,
  taskId: TaskIdSchema.optional(),
  mergeSha: GitShaSchema,
  by: z.enum(["user", "auto"]),
});

const gateRun = {
  prNumber: PrNumberSchema,
  gate: GateKindSchema,
  runId: OpaqueIdSchema,
  round: z.number().int().positive(),
};

/** A gate run; for a review gate, the agent it went to and the PR head it reviews (ADR 0030). */
export const GateStarted = defineEvent("gate.started", {
  ...gateRun,
  agentId: AgentIdSchema.optional(),
  headSha: GitShaSchema.optional(),
});
export const GatePassed = defineEvent("gate.passed", { ...gateRun, report: GateReportSchema });
export const GateFailed = defineEvent("gate.failed", { ...gateRun, report: GateReportSchema });

/**
 * The user sent an escalated PR back (ADR 0041, OQ-22): the gate's failed rounds so far no longer count,
 * so its rounds start again (the lead is told, then the user, at the same limits as before).
 */
export const GateReset = defineEvent("gate.reset", {
  prNumber: PrNumberSchema,
  gate: GateKindSchema,
});

/**
 * The user decided a PR's escalation (merge anyway or abandon): its review runs still open are ended,
 * so no gate agent keeps a review it can no longer submit (ADR 0041).
 */
export const GateCancelled = defineEvent("gate.cancelled", {
  prNumber: PrNumberSchema,
});

export const prEvents = [
  PrOpened,
  PrMerged,
  GateStarted,
  GatePassed,
  GateFailed,
  GateReset,
  GateCancelled,
] as const;
