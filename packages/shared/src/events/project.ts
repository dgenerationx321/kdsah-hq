import { z } from "zod";
import {
  MilestoneIdSchema,
  OpaqueIdSchema,
  ProjectIdSchema,
  RelPathSchema,
  Sha256Schema,
} from "../ids.js";
import { GitProviderKindSchema } from "../states.js";
import { SpecQuestionSchema } from "../mcp.js";
import { ProjectSettingsSchema } from "../config/project-settings.js";
import { defineEvent } from "./common.js";

/** Project lifecycle, PRD and plan events (§1.5, §1.9; pause events from ADR 0002). */

export const ProjectCreated = defineEvent("project.created", {
  projectId: ProjectIdSchema,
  name: z.string().min(1),
  repoRoot: z.string().min(1),
  remoteUrl: z.string().min(1).optional(),
  provider: GitProviderKindSchema.optional(),
  defaultBranch: z.string().min(1),
});

export const ProjectPaused = defineEvent("project.paused", {
  reason: z.enum(["user", "emergency", "budget"]),
});

export const ProjectResumed = defineEvent("project.resumed", {});

export const PrdIngested = defineEvent("prd.ingested", {
  source: z.enum(["pdf", "markdown", "paste"]),
  path: RelPathSchema,
  sha256: Sha256Schema,
});

/** The lead's spec, stored in HQ's home, waiting for approval 1 (ADR 0039). */
export const SpecSubmitted = defineEvent("spec.submitted", {
  version: z.number().int().positive(),
  path: RelPathSchema,
  sha256: Sha256Schema,
  actionId: OpaqueIdSchema,
  questions: z.array(SpecQuestionSchema).max(30),
});

export const SpecApproved = defineEvent("spec.approved", {
  path: RelPathSchema,
  actionId: OpaqueIdSchema,
});

export const PlanCreated = defineEvent("plan.created", {
  milestones: z
    .array(
      z.strictObject({
        milestoneId: MilestoneIdSchema,
        title: z.string().min(1),
        position: z.number().int().nonnegative(),
        acceptance: z.array(z.string().min(1)),
        /** What the milestone delivers, from the draft (ADR 0025); older events have none. */
        goal: z.string().min(1).max(2000).optional(),
      }),
    )
    .min(1),
});

/** Every task of an approved milestone is finished (one at least merged): the lead writes the review (ADR 0040). */
export const MilestoneReady = defineEvent("milestone.ready", {
  milestoneId: MilestoneIdSchema,
});

/** The lead's milestone review, stored in HQ's home, waiting for approval 4 (ADR 0040). */
export const MilestoneReviewSubmitted = defineEvent("milestone.review.submitted", {
  milestoneId: MilestoneIdSchema,
  version: z.number().int().positive(),
  path: RelPathSchema,
  sha256: Sha256Schema,
  actionId: OpaqueIdSchema,
});

export const MilestoneCompleted = defineEvent("milestone.completed", {
  milestoneId: MilestoneIdSchema,
  actionId: OpaqueIdSchema.optional(),
});

/**
 * The project's settings (OQ-28, ADR 0043): seeded from the committed files (`source: "file"`, with the
 * hash of the files' settings), then changed by the user in the UI (`source: "user"`; `fileHash` when the
 * user accepted the files' values).
 */
export const SettingsChanged = defineEvent("settings.changed", {
  settings: ProjectSettingsSchema,
  source: z.enum(["file", "user"]),
  fileHash: Sha256Schema.optional(),
});

export const projectEvents = [
  ProjectCreated,
  ProjectPaused,
  ProjectResumed,
  PrdIngested,
  SpecSubmitted,
  SpecApproved,
  PlanCreated,
  MilestoneReady,
  MilestoneReviewSubmitted,
  MilestoneCompleted,
  SettingsChanged,
] as const;
