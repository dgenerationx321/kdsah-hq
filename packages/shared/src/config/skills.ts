import { z } from "zod";
import { GitShaSchema, Sha256Schema } from "../ids.js";
import { parseConfig } from "./parse.js";

/** A skill's `SKILL.md` frontmatter (§1.10.1, §2.7): a slug name and a trigger description. */
export const SkillFrontmatterSchema = z.object({
  name: z.string().regex(/^[a-z][a-z0-9-]{1,63}$/u, { error: "must be a lowercase slug" }),
  description: z
    .string()
    .min(20, { error: "must say when to use the skill in at least 20 characters" })
    .max(1024),
});
export type SkillFrontmatter = z.infer<typeof SkillFrontmatterSchema>;

export const SKILLS_LOCK_VERSION = 1;
export const SKILLS_LOCK_PATH = ".kdsah-hq/skills-lock.json";

/** `<repo>/.kdsah-hq/skills-lock.json`, committed: every third-party skill pinned and hashed (§1.10). */
export const SkillsLockSchema = z.strictObject({
  version: z.literal(SKILLS_LOCK_VERSION),
  skills: z.array(
    z.strictObject({
      source: z.string().regex(/^[^/\s]+\/[^/\s]+$/u, { error: "must look like owner/repo" }),
      skill: z.string().min(1).max(100),
      ref: GitShaSchema,
      /** SHA-256 over the skill folder's files (sorted paths and contents). */
      hash: Sha256Schema,
      trust: z.enum(["official", "verified", "community"]),
      /** Scripts inside the skill, listed to the user before install. */
      scripts: z.array(z.string().min(1)).default([]),
    }),
  ),
});
export type SkillsLock = z.infer<typeof SkillsLockSchema>;

export const parseSkillsLock = (text: string): SkillsLock =>
  parseConfig(SkillsLockSchema, text, "json", SKILLS_LOCK_PATH, SKILLS_LOCK_VERSION);
