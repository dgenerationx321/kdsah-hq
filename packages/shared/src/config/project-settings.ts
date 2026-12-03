import { z } from "zod";
import { DomainSchema, type NetworkYaml } from "./network-yaml.js";
import {
  ProjectLimitsSchema,
  ProjectModeSchema,
  type ProjectJson,
  type ProjectLimits,
} from "./project-json.js";

export const NetworkPresetSchema = z.enum(["strict", "balanced", "open"]);
export type NetworkPreset = z.infer<typeof NetworkPresetSchema>;

/**
 * The part of a project's configuration the user owns and changes from the UI (OQ-28, ADR 0043): the
 * mode and limits of `project.json` and the preset and project list of `network.yaml`. The committed
 * files seed it at registration; afterwards it lives in the event log and HQ never writes the files.
 * Identity (id, name, provider, branch), checks commands and per-role / per-agent domains stay in the
 * files.
 */
export const ProjectSettingsSchema = z.strictObject({
  mode: ProjectModeSchema,
  limits: ProjectLimitsSchema,
  network: z.strictObject({
    preset: NetworkPresetSchema,
    project: z.array(DomainSchema).max(200),
  }),
});
export type ProjectSettings = z.infer<typeof ProjectSettingsSchema>;

const DEFAULT_LIMITS: ProjectLimits = {
  maxParallel: 3,
  maxGateRounds: 3,
  allowedOnDemandRoles: [],
};

/** The settings the committed files describe (their defaults where a file or a field is missing). */
export const settingsFromFiles = (
  projectJson: ProjectJson | undefined,
  networkYaml: NetworkYaml | undefined,
): ProjectSettings => ({
  mode: projectJson?.mode ?? "copilot",
  limits: projectJson?.limits ?? DEFAULT_LIMITS,
  network: {
    preset: networkYaml?.preset ?? "balanced",
    project: [...new Set(networkYaml?.project ?? [])],
  },
});
