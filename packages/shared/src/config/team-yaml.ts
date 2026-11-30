import { z } from "zod";
import { AgentIdSchema } from "../ids.js";
import { AgentCliSchema, ModelTierSchema, RoleIdSchema } from "../states.js";
import { parseConfig } from "./parse.js";

export const TEAM_YAML_VERSION = 1;
export const TEAM_YAML_PATH = ".kdsah-hq/team.yaml";

/** `<repo>/.kdsah-hq/team.yaml`, committed: the approved team, no secrets (§2.6). */
export const TeamYamlSchema = z.strictObject({
  version: z.literal(TEAM_YAML_VERSION),
  agents: z.array(
    z.strictObject({
      id: AgentIdSchema,
      name: z.string().min(1).max(40),
      role: RoleIdSchema,
      cli: AgentCliSchema,
      modelTier: ModelTierSchema.optional(),
      /** Account label only, never a secret or secret reference. */
      account: z.string().min(1).max(80).optional(),
    }),
  ),
});
export type TeamYaml = z.infer<typeof TeamYamlSchema>;

export const parseTeamYaml = (text: string): TeamYaml =>
  parseConfig(TeamYamlSchema, text, "yaml", TEAM_YAML_PATH, TEAM_YAML_VERSION);
