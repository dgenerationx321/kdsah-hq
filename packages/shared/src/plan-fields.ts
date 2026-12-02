import { z } from "zod";
import { RelPathSchema } from "./ids.js";

/**
 * Field schemas the planner tools and the plan events share (ADR 0025), so an input the tool accepts
 * is never refused later by its event, and every refusal is a plain sentence the lead can act on
 * (§2.4: "validation errors are written in plain sentences … because the agent reads them").
 */

/** The roles that take tasks (§1.8 "Workers"). */
export const WorkerRoleSchema = z.enum([
  "frontend-dev",
  "backend-dev",
  "qa",
  "security-engineer",
  "reviewer",
]);
export type WorkerRole = z.infer<typeof WorkerRoleSchema>;

export const TaskTitleSchema = z
  .string()
  .min(5, { error: "must be at least 5 characters" })
  .max(80, { error: "must be at most 80 characters" });

export const TaskBodySchema = z
  .string()
  .min(20, { error: "must explain what and why in at least 20 characters" })
  .max(8000, { error: "must be at most 8000 characters; link the spec instead of copying it" });

export const TaskFilesSchema = z
  .array(RelPathSchema)
  .min(1, { error: "must list at least one path or glob" })
  .max(200, { error: "must list at most 200 paths; use globs" });

export const SharedFilesSchema = z
  .array(RelPathSchema)
  .max(100, { error: "must list at most 100 paths" });

export const AcceptanceSchema = z
  .array(
    z
      .string()
      .min(5, { error: "must be at least 5 characters" })
      .max(500, { error: "must be at most 500 characters" }),
  )
  .min(1, { error: "must have at least one criterion" })
  .max(50, { error: "must have at most 50 criteria" });

/** HLD/LLD sections a task implements, when the user gave a design (ADR 0025). */
export const ImplementsSchema = z
  .array(
    z
      .string()
      .min(1, { error: "must not be empty" })
      .max(200, { error: "must be at most 200 characters" }),
  )
  .max(50, { error: "must list at most 50 sections" });

/** Why an L task is not split (§2.4: "L must be split unless justified"). */
export const SizeReasonSchema = z
  .string()
  .min(10, { error: "must explain in at least 10 characters" })
  .max(500, { error: "must be at most 500 characters" });

export const MilestoneTitleSchema = z
  .string()
  .min(5, { error: "must be at least 5 characters" })
  .max(80, { error: "must be at most 80 characters" });

export const MilestoneGoalSchema = z
  .string()
  .min(10, { error: "must say what the milestone delivers in at least 10 characters" })
  .max(2000, { error: "must be at most 2000 characters" });

/** Why a draft changes (revision or removal). */
export const ChangeReasonSchema = z
  .string()
  .min(5, { error: "must say why in at least 5 characters" })
  .max(500, { error: "must be at most 500 characters" });
