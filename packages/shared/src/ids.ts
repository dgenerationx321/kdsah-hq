import { z } from "zod";

/** Agent ids that would collide with actors or message targets (§1.5 actor, §2.4 send_message). */
export const RESERVED_AGENT_IDS = ["user", "hq", "lead", "all"] as const;

/** `<slug>-<6 hex>`, minted once and saved in `.kdsah-hq/project.json` (§1.4). */
export const ProjectIdSchema = z
  .string()
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*-[0-9a-f]{6}$/, {
    error: "must be a lowercase name followed by 6 hex characters, like shopkart-7f3a2c",
  })
  .brand<"ProjectId">();
export type ProjectId = z.infer<typeof ProjectIdSchema>;

/** The agent's slug, also used in branch names (`meera/M2-T07-cart-page`, §1.11). */
export const AgentIdSchema = z
  .string()
  .regex(/^[a-z][a-z0-9-]{1,31}$/, {
    error: "must be 2–32 lowercase letters, digits or dashes, starting with a letter",
  })
  .refine((id) => !(RESERVED_AGENT_IDS as readonly string[]).includes(id), {
    error: `must not be one of ${RESERVED_AGENT_IDS.join(", ")}`,
  })
  // Ids are keys of plain objects in projections: never a name every object already has.
  .refine((id) => !(id in Object.prototype), { error: "must not be a built-in object name" })
  .brand<"AgentId">();
export type AgentId = z.infer<typeof AgentIdSchema>;

export const TaskIdSchema = z
  .string()
  .regex(/^M\d+-T\d+$/, { error: "must look like M2-T07" })
  .brand<"TaskId">();
export type TaskId = z.infer<typeof TaskIdSchema>;

export const MilestoneIdSchema = z
  .string()
  .regex(/^M\d+$/, { error: "must look like M2" })
  .brand<"MilestoneId">();
export type MilestoneId = z.infer<typeof MilestoneIdSchema>;

/** Who caused an event: the user, HQ itself, or an agent (§1.5 `events.actor`). */
export const ActorSchema = z.union([z.literal("user"), z.literal("hq"), AgentIdSchema]);
export type Actor = z.infer<typeof ActorSchema>;

/**
 * Repo-relative path or glob (§2.4). Also rejects backslashes and drive letters so Windows paths
 * cannot slip in, and keeps the spec's `..` rule as written (any `..` substring is rejected).
 */
export const RelPathSchema = z
  .string()
  .min(1, { error: "must not be empty" })
  .refine((p) => !p.startsWith("/"), { error: "must be relative to the repo root" })
  .refine((p) => !p.includes(".."), { error: "must not contain .." })
  .refine((p) => !p.includes("\\"), { error: "must use / as the separator" })
  .refine((p) => !/^[A-Za-z]:/.test(p), { error: "must not start with a drive letter" });
export type RelPath = z.infer<typeof RelPathSchema>;

/** ISO-8601 UTC timestamp, as stored in every `at` column. */
export const TimestampSchema = z.iso.datetime({ error: "must be an ISO-8601 UTC timestamp" });

export const Sha256Schema = z.string().regex(/^[0-9a-f]{64}$/, {
  error: "must be a lowercase hex SHA-256",
});

export const GitShaSchema = z.string().regex(/^[0-9a-f]{40}$/, {
  error: "must be a 40-character git commit SHA",
});

/** Opaque ids minted by HQ for messages, actions, proposals and gate runs. */
export const OpaqueIdSchema = z.string().regex(/^[A-Za-z0-9_-]{6,64}$/, {
  error: "must be 6–64 letters, digits, _ or -",
});
