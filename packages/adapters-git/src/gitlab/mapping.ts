import { z } from "zod";
import { HqError, type CheckStatus, type PR } from "@kdsah-hq/shared";

/** GitLab access levels (Developer can push branches and open MRs; Maintainer protects branches). */
export const NO_ONE = 0;
export const DEVELOPER = 30;
export const MAINTAINER = 40;

const AccessSchema = z.looseObject({ access_level: z.number().int() }).nullish();
export const ProjectSchema = z.looseObject({
  default_branch: z.string().nullable(),
  permissions: z
    .looseObject({ project_access: AccessSchema, group_access: AccessSchema })
    .nullish(),
});
export const BranchSchema = z.looseObject({ protected: z.boolean().optional() });
export const MrSchema = z.looseObject({
  iid: z.number().int().positive(),
  title: z.string(),
  description: z.string().nullable(),
  state: z.enum(["opened", "closed", "merged", "locked"]),
  sha: z.string().nullable(),
  merge_commit_sha: z.string().nullish(),
  squash_commit_sha: z.string().nullish(),
  merge_error: z.string().nullish(),
  web_url: z.string(),
  updated_at: z.string(),
  source_branch: z.string(),
  target_branch: z.string(),
  source_project_id: z.number().int().optional(),
  project_id: z.number().int().optional(),
  head_pipeline: z
    .looseObject({ status: z.string(), sha: z.string().nullish(), ref: z.string().nullish() })
    .nullish(),
});
export type GlMr = z.infer<typeof MrSchema>;

export const ApprovalsSchema = z.looseObject({
  approved_by: z
    .array(z.looseObject({ user: z.looseObject({ username: z.string() }) }))
    .default([]),
});
export const ReviewerSchema = z.looseObject({
  user: z.looseObject({ username: z.string() }),
  state: z.string().optional(),
});
const AccessLevelEntry = z.looseObject({
  id: z.number().int(),
  access_level: z.number().int().nullish(),
});
export const ProtectedSchema = z.looseObject({
  name: z.string(),
  push_access_levels: z.array(AccessLevelEntry).default([]),
  allow_force_push: z.boolean().optional(),
});
export type GlProtected = z.infer<typeof ProtectedSchema>;

export const parse = <T>(schema: z.ZodType<T>, value: unknown, what: string): T => {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw new HqError("INTERNAL", `GitLab sent an unexpected answer for ${what}`, {
      cause: result.error,
    });
  }
  return result.data;
};

/** The commit a merged MR put on the target branch (merge commit, squash commit, or fast-forward). */
const landedSha = (mr: GlMr): string | undefined =>
  mr.merge_commit_sha ?? mr.squash_commit_sha ?? mr.sha ?? undefined;

export const toPr = (mr: GlMr): PR => {
  const merged = mr.state === "merged";
  const mergeSha = merged ? landedSha(mr) : undefined;
  return {
    number: mr.iid,
    branch: mr.source_branch,
    title: mr.title,
    ...(mr.description === null || mr.description === "" ? {} : { body: mr.description }),
    // `locked` is GitLab's brief state while a merge runs: still open until it lands.
    state: merged ? "merged" : mr.state === "closed" ? "closed" : "open",
    // GitLab leaves `sha` empty only for an MR whose source branch is gone; no head to check then.
    headSha: mr.sha ?? "",
    ...(mergeSha === undefined ? {} : { mergeSha }),
    url: mr.web_url,
    updatedAt: mr.updated_at,
  };
};

/**
 * Pipeline states (docs.gitlab.com/api/pipelines) as HQ's check state. A pipeline skipped as a whole
 * ran nothing, so it is no result at all (`none`), never a pass.
 */
const PIPELINE: Readonly<Record<string, CheckStatus["state"] | undefined>> = {
  success: "success",
  skipped: "none",
  failed: "failure",
  canceled: "failure",
  canceling: "failure",
};

/** Merged-results and merge-train pipelines run on a temporary merge commit for the MR's head. */
const MR_MERGE_REF = /^refs\/merge-requests\/\d+\/(?:merge|train)$/u;

export const checkOf = (mr: GlMr): CheckStatus => {
  const pipeline = mr.head_pipeline;
  if (pipeline === null || pipeline === undefined) return { state: "none" };
  const mergeRef = MR_MERGE_REF.test(pipeline.ref ?? "");
  // A branch pipeline for an older commit says nothing about the head: wait for the new one.
  if (!mergeRef && typeof pipeline.sha === "string" && pipeline.sha !== mr.sha) {
    return { state: "pending" };
  }
  return { state: PIPELINE[pipeline.status] ?? "pending" };
};

/** GitLab's protected-branch wildcards: `*` matches any run of characters. */
export const ruleMatches = (pattern: string, branch: string): boolean =>
  new RegExp(
    `^${pattern
      .split("*")
      .map((part) => part.replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&"))
      .join(".*")}$`,
    "u",
  ).test(branch);

/** A rule that still lets someone push (or force-push) to the branches it matches. */
export const allowsPush = (rule: GlProtected): boolean =>
  rule.allow_force_push === true || rule.push_access_levels.some((p) => p.access_level !== NO_ONE);
