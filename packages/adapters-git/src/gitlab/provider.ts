import { z } from "zod";
import {
  HqError,
  type CheckStatus,
  type GitProvider,
  type PR,
  type Review,
} from "@kdsah-hq/shared";
import type { GitlabClient } from "./client.js";

/** GitLab access levels (Developer can push branches and open MRs; Maintainer protects branches). */
const NO_ONE = 0;
const DEVELOPER = 30;
const MAINTAINER = 40;

const AccessSchema = z.looseObject({ access_level: z.number().int() }).nullish();
const ProjectSchema = z.looseObject({
  default_branch: z.string().nullable(),
  permissions: z
    .looseObject({ project_access: AccessSchema, group_access: AccessSchema })
    .nullish(),
});
const BranchSchema = z.looseObject({ protected: z.boolean().optional() });
const MrSchema = z.looseObject({
  iid: z.number().int().positive(),
  title: z.string(),
  description: z.string().nullable(),
  state: z.enum(["opened", "closed", "merged", "locked"]),
  sha: z.string().nullable(),
  merge_commit_sha: z.string().nullish(),
  squash_commit_sha: z.string().nullish(),
  web_url: z.string(),
  updated_at: z.string(),
  source_branch: z.string(),
  head_pipeline: z.looseObject({ status: z.string(), sha: z.string().nullish() }).nullish(),
});
type GlMr = z.infer<typeof MrSchema>;

const ApprovalsSchema = z.looseObject({
  approved_by: z
    .array(z.looseObject({ user: z.looseObject({ username: z.string() }) }))
    .default([]),
});
const ReviewerSchema = z.looseObject({
  user: z.looseObject({ username: z.string() }),
  state: z.string().optional(),
});
const AccessLevelEntry = z.looseObject({
  id: z.number().int(),
  access_level: z.number().int().nullish(),
});
const ProtectedSchema = z.looseObject({
  push_access_levels: z.array(AccessLevelEntry).default([]),
  allow_force_push: z.boolean().optional(),
});

const parse = <T>(schema: z.ZodType<T>, value: unknown, what: string): T => {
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

const toPr = (mr: GlMr): PR => {
  const merged = mr.state === "merged";
  const mergeSha = merged ? landedSha(mr) : undefined;
  return {
    number: mr.iid,
    branch: mr.source_branch,
    title: mr.title,
    ...(mr.description === null || mr.description === "" ? {} : { body: mr.description }),
    // `locked` is GitLab's brief state while a merge runs: still open.
    state: merged ? "merged" : mr.state === "closed" ? "closed" : "open",
    headSha: mr.sha ?? "",
    ...(mergeSha === undefined ? {} : { mergeSha }),
    url: mr.web_url,
    updatedAt: mr.updated_at,
  };
};

/** Pipeline states (https://docs.gitlab.com/api/pipelines/) as HQ's check state. */
const PIPELINE: Readonly<Record<string, CheckStatus["state"] | undefined>> = {
  success: "success",
  skipped: "success",
  failed: "failure",
  canceled: "failure",
  canceling: "failure",
};

/**
 * The GitLab provider (§1.11, P1-14, ADR 0021) for one project on gitlab.com or a self-hosted
 * instance: merge requests stand behind HQ's PR vocabulary (`number` is the MR's `iid`), the head
 * pipeline is the check, approvals and reviewer states are the reviews. Merges name the head HQ
 * checked (GitLab refuses if it moved); protection allows no direct push and no force push.
 */
export const createGitlabProvider = (input: {
  /** The project's full path, `group/subgroup/project`. */
  project: string;
  client: GitlabClient;
}): GitProvider => {
  const { client } = input;
  const projectPath = `/projects/${encodeURIComponent(input.project)}`;
  let defaultBranch: string | undefined;

  const project = async () =>
    parse(ProjectSchema, await client.rest("GET", projectPath), "the project");
  const branch = async (): Promise<string> => {
    if (defaultBranch !== undefined) return defaultBranch;
    const found = (await project()).default_branch;
    if (found === null) {
      throw new HqError("CONFLICT", "The GitLab project has no default branch yet", {
        fix: "Push a first commit to the project, then connect it again.",
      });
    }
    defaultBranch = found;
    return found;
  };
  const mrPath = (n: number) => `${projectPath}/merge_requests/${String(n)}`;
  const mr = async (n: number): Promise<GlMr> =>
    parse(MrSchema, await client.rest("GET", mrPath(n)), `MR !${String(n)}`);
  const ignoreMissing = (error: unknown): undefined => {
    if (error instanceof HqError && error.code === "NOT_FOUND") return undefined;
    throw error;
  };

  return {
    kind: "gitlab",

    forUserAction: () =>
      createGitlabProvider({ project: input.project, client: client.forAction() }),

    async checkAccess() {
      const info = await project();
      if (info.default_branch === null) {
        throw new HqError("CONFLICT", "The GitLab project has no default branch yet", {
          fix: "Push a first commit to the project, then connect it again.",
        });
      }
      defaultBranch = info.default_branch;
      const status = parse(
        BranchSchema,
        await client.rest(
          "GET",
          `${projectPath}/repository/branches/${encodeURIComponent(info.default_branch)}`,
        ),
        "the branch",
      );
      const level = Math.max(
        info.permissions?.project_access?.access_level ?? 0,
        info.permissions?.group_access?.access_level ?? 0,
      );
      return {
        canPush: level >= DEVELOPER,
        canOpenPR: level >= DEVELOPER,
        defaultBranch: info.default_branch,
        protected: status.protected === true,
      };
    },

    /**
     * Protects the default branch (§1.11): nobody pushes to it directly (code arrives only by MR) and
     * nobody force-pushes. A new rule lets Maintainers merge; an existing rule keeps who may merge and
     * only loses its push rights and force push (GitLab 15.6+ for the update).
     */
    async protectDefaultBranch() {
      const name = await branch();
      const path = `${projectPath}/protected_branches/${encodeURIComponent(name)}`;
      const current = await client
        .rest("GET", path, { kind: "action" })
        .then((value) => parse(ProtectedSchema, value, "the branch protection"))
        .catch(ignoreMissing);
      if (current === undefined) {
        await client.rest("POST", `${projectPath}/protected_branches`, {
          kind: "action",
          body: {
            name,
            push_access_level: NO_ONE,
            merge_access_level: MAINTAINER,
            allow_force_push: false,
          },
        });
        return;
      }
      const pushers = current.push_access_levels.filter((p) => p.access_level !== NO_ONE);
      const hasNoOne = current.push_access_levels.some((p) => p.access_level === NO_ONE);
      if (pushers.length === 0 && hasNoOne && current.allow_force_push !== true) return;
      await client.rest("PATCH", path, {
        kind: "action",
        body: {
          allow_force_push: false,
          allowed_to_push: [
            ...pushers.map((p) => ({ id: p.id, _destroy: true })),
            ...(hasNoOne ? [] : [{ access_level: NO_ONE }]),
          ],
        },
      });
    },

    async createPullRequest({ branch: source, title, body }) {
      const created = await client.rest("POST", `${projectPath}/merge_requests`, {
        kind: "action",
        body: {
          source_branch: source,
          target_branch: await branch(),
          title,
          description: body,
          remove_source_branch: false,
        },
      });
      return toPr(parse(MrSchema, created, "the new MR"));
    },

    async listPullRequests(since) {
      const after = since === undefined ? "" : `&updated_after=${encodeURIComponent(since)}`;
      const mrs = await client.pages(
        `${projectPath}/merge_requests?state=all&order_by=updated_at&sort=desc&per_page=100${after}`,
      );
      return mrs.map((raw) => toPr(parse(MrSchema, raw, "an MR in the list")));
    },

    async getReviews(n) {
      const approvals = parse(
        ApprovalsSchema,
        await client.rest("GET", `${mrPath(n)}/approvals`),
        "the approvals",
      );
      // Reviewer states (requested changes) exist on newer GitLab versions only.
      const reviewers = await client
        .rest("GET", `${mrPath(n)}/reviewers`)
        .then((value) => parse(z.array(ReviewerSchema), value, "the reviewers"))
        .catch(ignoreMissing);
      const approved = new Set(approvals.approved_by.map((a) => a.user.username));
      const reviews: Review[] = [...approved].map((author) => ({ author, state: "approved" }));
      for (const r of reviewers ?? []) {
        if (approved.has(r.user.username)) continue;
        if (r.state === "requested_changes") {
          reviews.push({ author: r.user.username, state: "changes_requested" });
        } else if (r.state === "reviewed") {
          reviews.push({ author: r.user.username, state: "commented" });
        }
      }
      return reviews;
    },

    async getChecks(n): Promise<CheckStatus> {
      const current = await mr(n);
      const pipeline = current.head_pipeline;
      if (pipeline === null || pipeline === undefined) return { state: "none" };
      // A pipeline for an older commit says nothing about the head: wait for the new one.
      if (pipeline.sha !== undefined && pipeline.sha !== null && pipeline.sha !== current.sha) {
        return { state: "pending" };
      }
      return { state: PIPELINE[pipeline.status] ?? "pending" };
    },

    async merge(n, expectedHead) {
      const current = await mr(n);
      if (current.state !== "opened") {
        throw new HqError("PR_NOT_OPEN", `Merge request !${String(n)} is not open`);
      }
      // GitLab refuses (409) if the head is not this one: HQ merges exactly what it checked.
      const sha = expectedHead ?? current.sha;
      await client.rest("PUT", `${mrPath(n)}/merge`, {
        kind: "action",
        body: { ...(sha === null ? {} : { sha }), squash: false },
      });
    },

    async revert(n) {
      const original = await mr(n);
      if (original.state !== "merged") {
        throw new HqError(
          "CONFLICT",
          `Merge request !${String(n)} was never merged, so there is nothing to revert`,
        );
      }
      const sha = original.merge_commit_sha ?? original.squash_commit_sha;
      if (sha === null || sha === undefined) {
        throw new HqError(
          "CONFLICT",
          `Merge request !${String(n)} was fast-forwarded, so there is no single commit to revert`,
          { fix: "Revert its commits by hand in a new branch and open a merge request." },
        );
      }
      const target = await branch();
      const revertBranch = `revert-mr-${String(n)}-${sha.slice(0, 8)}`;
      await client.rest("POST", `${projectPath}/repository/branches`, {
        kind: "action",
        body: { branch: revertBranch, ref: target },
      });
      await client.rest("POST", `${projectPath}/repository/commits/${sha}/revert`, {
        kind: "action",
        body: { branch: revertBranch },
      });
      const created = await client.rest("POST", `${projectPath}/merge_requests`, {
        kind: "action",
        body: {
          source_branch: revertBranch,
          target_branch: target,
          title: `Revert "${original.title}"`,
          description: `Reverts !${String(n)}.`,
          remove_source_branch: true,
        },
      });
      return toPr(parse(MrSchema, created, "the revert MR"));
    },
  };
};
