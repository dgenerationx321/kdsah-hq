import { z } from "zod";
import { ProjectIdSchema } from "../ids.js";
import { GitProviderKindSchema } from "../states.js";
import { parseConfig, validateConfig } from "./parse.js";

export const PROJECT_JSON_VERSION = 1;
export const PROJECT_JSON_PATH = ".kdsah-hq/project.json";

/** Copilot asks the user at every approval point; Autopilot approves team changes within its limits (§1.9). */
export const ProjectModeSchema = z.enum(["copilot", "autopilot"]);

/** The project's limits (§2.6): parallel agents, budgets, gate rounds, Autopilot's team limits. */
export const ProjectLimitsSchema = z.strictObject({
  maxParallel: z.number().int().min(1).default(3),
  dailyBudgetUsd: z.number().positive().optional(),
  maxGateRounds: z.number().int().min(1).default(3),
  /** Per-project cap in API mode (§1.14); 80 % warns, 100 % pauses. */
  projectBudgetUsd: z.number().positive().optional(),
  /**
   * Autopilot (§1.9): team changes up to this many agents are approved without asking; unset means
   * every team change waits for the user (ADR 0025).
   */
  maxAgents: z.number().int().min(1).optional(),
  /** Autopilot: on-demand roles the lead may add without asking. */
  allowedOnDemandRoles: z.array(z.string().regex(/^[a-z][a-z0-9-]{1,39}$/u)).default([]),
  /**
   * Autopilot: HQ merges a PR by itself once its checks and gates pass, unless it touches risky files
   * (OQ-37, ADR 0086). Unset or false: every merge waits for the user.
   */
  autoMerge: z.boolean().optional(),
});
export type ProjectLimits = z.infer<typeof ProjectLimitsSchema>;

/** `<repo>/.kdsah-hq/project.json`, committed (§2.6). */
export const ProjectJsonSchema = z.strictObject({
  version: z.literal(PROJECT_JSON_VERSION),
  id: ProjectIdSchema,
  name: z.string().min(1).max(80),
  provider: z
    .strictObject({
      kind: GitProviderKindSchema,
      repo: z.string().regex(/^[^/\s]+(\/[^/\s]+)+$/, { error: "must look like owner/repo" }),
      /** Self-hosted GitLab (§1.11). */
      baseUrl: z.url().optional(),
    })
    // Optional until a git provider is connected (ADR 0005): repos with no remote yet, or a host
    // that cannot be recognised from the URL.
    .optional(),
  defaultBranch: z.string().min(1),
  checks: z
    .strictObject({
      lint: z.string().min(1).optional(),
      typecheck: z.string().min(1).optional(),
      test: z.string().min(1).optional(),
      build: z.string().min(1).optional(),
    })
    .default({}),
  mode: ProjectModeSchema.default("copilot"),
  limits: ProjectLimitsSchema.default({
    maxParallel: 3,
    maxGateRounds: 3,
    allowedOnDemandRoles: [],
  }),
});
export type ProjectJson = z.infer<typeof ProjectJsonSchema>;

/** Validates parsed `project.json` data, migrating older versions when they exist. */
export const migrateProjectJson = (input: unknown): ProjectJson =>
  validateConfig(ProjectJsonSchema, input, PROJECT_JSON_PATH, PROJECT_JSON_VERSION);

export const parseProjectJson = (text: string): ProjectJson =>
  parseConfig(ProjectJsonSchema, text, "json", PROJECT_JSON_PATH, PROJECT_JSON_VERSION);
