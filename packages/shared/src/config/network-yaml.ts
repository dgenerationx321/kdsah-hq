import { z } from "zod";
import { AgentIdSchema } from "../ids.js";
import { RoleIdSchema } from "../states.js";
import { parseConfig } from "./parse.js";

export const NETWORK_YAML_VERSION = 1;
export const NETWORK_YAML_PATH = ".kdsah-hq/network.yaml";

/** A bare hostname: no scheme, port or path (`docs.mycompany.com`). */
export const DomainSchema = z
  .string()
  .regex(/^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/, {
    error: "must be a bare lowercase domain like docs.example.com (no https://, port or path)",
  });

/**
 * `<repo>/.kdsah-hq/network.yaml`, committed (§1.7). §2.6 gives every file a `version`; the §1.7
 * example has none, so a missing version is read as 1.
 */
export const NetworkYamlSchema = z.strictObject({
  version: z.literal(NETWORK_YAML_VERSION).default(NETWORK_YAML_VERSION),
  preset: z.enum(["strict", "balanced", "open"]).default("balanced"),
  project: z.array(DomainSchema).default([]),
  roles: z.partialRecord(RoleIdSchema, z.array(DomainSchema)).default({}),
  agents: z.record(AgentIdSchema, z.array(DomainSchema)).default({}),
});
export type NetworkYaml = z.infer<typeof NetworkYamlSchema>;

export const parseNetworkYaml = (text: string): NetworkYaml =>
  parseConfig(NetworkYamlSchema, text, "yaml", NETWORK_YAML_PATH, NETWORK_YAML_VERSION);
