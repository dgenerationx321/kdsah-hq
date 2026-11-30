import { z } from "zod";
import { GitShaSchema, OpaqueIdSchema, TaskIdSchema } from "../ids.js";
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

export const GateStarted = defineEvent("gate.started", gateRun);
export const GatePassed = defineEvent("gate.passed", { ...gateRun, report: GateReportSchema });
export const GateFailed = defineEvent("gate.failed", { ...gateRun, report: GateReportSchema });

export const prEvents = [PrOpened, PrMerged, GateStarted, GatePassed, GateFailed] as const;
