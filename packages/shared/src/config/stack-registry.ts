import { z } from "zod";
import { DomainSchema } from "./network-yaml.js";
import { parseConfig } from "./parse.js";

export const STACK_ENTRY_VERSION = 1;

/**
 * One stack registry entry (§1.10): only what a model cannot know — how to detect the tool, the domains
 * its agents need (docs included, so they read current docs), env var names, an MCP URL, official
 * skills and breaking-change notes. Shipped entries live in `packages/skills/registry/`; a project's
 * confirmed ones in `<repo>/.kdsah-hq/registry/`.
 */
export const StackEntrySchema = z.strictObject({
  version: z.literal(STACK_ENTRY_VERSION),
  id: z.string().regex(/^[a-z0-9][a-z0-9.-]{0,59}$/u, { error: "must be a lowercase id" }),
  label: z.string().min(1).max(60),
  detect: z.strictObject({
    /** Files whose presence means the stack is used (e.g. `next.config.js`). */
    files: z.array(z.string().min(1)).default([]),
    /** Package names in package.json, composer.json, requirements.txt or go.mod. */
    packages: z.array(z.string().min(1)).default([]),
  }),
  domains: z.array(DomainSchema).default([]),
  env: z.array(z.string().regex(/^[A-Z][A-Z0-9_]*$/u)).default([]),
  mcp: z.url().optional(),
  skills: z
    .array(z.strictObject({ source: z.string().min(1), skill: z.string().min(1) }))
    .default([]),
  notes: z.array(z.string().min(1)).default([]),
});
export type StackEntry = z.infer<typeof StackEntrySchema>;

export const parseStackEntry = (text: string, path: string): StackEntry =>
  parseConfig(StackEntrySchema, text, "yaml", path, STACK_ENTRY_VERSION);
