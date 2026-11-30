import { z } from "zod";
import { GitShaSchema, RelPathSchema } from "../ids.js";
import { ModelTierSchema } from "../states.js";
import { parseConfig } from "./parse.js";

export const ROLE_FILE_VERSION = 1;

/**
 * Role file (§1.10). Field names stay snake_case as written in the spec. The id is any slug so
 * custom roles validate too; whether it is one of the seven v1 roles is checked by the catalog.
 */
export const RoleFileSchema = z.strictObject({
  version: z.literal(ROLE_FILE_VERSION).default(ROLE_FILE_VERSION),
  id: z.string().regex(/^[a-z][a-z0-9-]{1,39}$/, { error: "must be a lowercase slug" }),
  label: z.string().min(1).max(60),
  type: z.enum(["always-on", "gate", "on-demand"]),
  mission: z.string().min(10),
  model_tier: ModelTierSchema,
  inputs: z.array(z.string().min(1)).default([]),
  outputs: z.array(z.string().min(1)).default([]),
  permissions: z.strictObject({
    read: z.array(RelPathSchema),
    write: z.array(RelPathSchema),
  }),
  tools: z.array(z.string().min(1)).default([]),
  skills: z
    .array(
      z.strictObject({
        source: z.string().regex(/^[^/\s]+\/[^/\s]+$/, { error: "must look like owner/repo" }),
        skill: z.string().min(1),
        ref: GitShaSchema,
      }),
    )
    .default([]),
  checklist: z.array(z.string().min(1)).default([]),
  watchdog: z.strictObject({ idle_minutes: z.number().positive() }),
  gate: z
    .strictObject({
      can_block: z.boolean(),
      block_on: z.array(z.enum(["critical", "high", "medium", "low", "note"])).default([]),
    })
    .optional(),
  escalation: z
    .strictObject({
      max_rounds: z.number().int().min(1),
      then: z.enum(["lead", "user"]),
    })
    .optional(),
});
export type RoleFile = z.infer<typeof RoleFileSchema>;

export const parseRoleFile = (text: string, label: string): RoleFile =>
  parseConfig(RoleFileSchema, text, "yaml", label, ROLE_FILE_VERSION);
