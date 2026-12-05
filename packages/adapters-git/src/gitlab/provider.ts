import { z } from "zod";
import { HqError, type CheckStatus, type GitProvider, type Review } from "@kdsah-hq/shared";
import { capDiff, SHA_PATTERN } from "../diff.js";
import type { GitlabClient } from "./client.js";
import {
  allowsPush,
  ApprovalsSchema,
  BranchSchema,
  checkOf,
  DEVELOPER,
  MAINTAINER,
  MrSchema,
  NO_ONE,
  parse,
  ProjectSchema,
  ProtectedSchema,
  ReviewerSchema,
  ruleMatches,
  toPr,
  type GlMr,
  type GlProtected,
} from "./mapping.js";

const CompareSchema = z.looseObject({
  compare_timeout: z.boolean().optional(),
  diffs: z
    .array(
      z.looseObject({
        old_path: z.string(),
        new_path: z.string(),
        new_file: z.boolean(),
        renamed_file: z.boolean(),
        deleted_file: z.boolean(),
        diff: z.string().nullish(),
        too_large: z.boolean().nullish(),
        collapsed: z.boolean().nullish(),
      }),
    )
    .default([]),
});
const MergeBaseSchema = z.looseObject({ id: z.string() });

/** Added and removed lines of a unified diff's hunks (GitLab sends no counts with a compare). */
export const countLines = (patch: string): { additions: number; deletions: number } => {
  let additions = 0;
  let deletions = 0;
  // Only lines inside hunks: a removed line reading "-- x" counts, a "--- a/file" header does not.
  let inHunk = false;
  for (const line of patch.split("\n")) {
    if (line.startsWith("@@")) inHunk = true;
    else if (!inHunk) continue;
    else if (line.startsWith("+")) additions += 1;
    else if (line.startsWith("-")) deletions += 1;
  }
  return { additions, deletions };
};

const noDefaultBranch = () =>
  new HqError("CONFLICT", "The GitLab project has no default branch yet", {
    fix: "Push a first commit to the project, then connect it again.",
  });

const isCode = (error: unknown, code: string): boolean =>
  error instanceof HqError && error.code === code;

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
    if (found === null) throw noDefaultBranch();
    defaultBranch = found;
    return found;
  };
  const mrPath = (n: number) => `${projectPath}/merge_requests/${String(n)}`;
  const mr = async (n: number): Promise<GlMr> =>
    parse(MrSchema, await client.rest("GET", mrPath(n)), `MR !${String(n)}`);
  const ignoreMissing = (error: unknown): undefined => {
    if (isCode(error, "NOT_FOUND")) return undefined;
    throw error;
  };

  /**
   * Other rules (wildcards such as `*` or `ma*`) that match the branch and still allow pushes: GitLab
   * applies the most permissive matching rule, so HQ's own rule would not hold.
   */
  const loosenedBy = async (name: string, kind: "background" | "action"): Promise<string[]> => {
    const rules = await client.pages(`${projectPath}/protected_branches?per_page=100`, { kind });
    return rules
      .map((raw) => parse(ProtectedSchema, raw, "a protected branch rule"))
      .filter((r: GlProtected) => r.name !== name && ruleMatches(r.name, name) && allowsPush(r))
      .map((r) => r.name);
  };

  return {
    kind: "gitlab",

    forUserAction: () =>
      createGitlabProvider({ project: input.project, client: client.forAction() }),

    async checkAccess() {
      const info = await project();
      if (info.default_branch === null) throw noDefaultBranch();
      defaultBranch = info.default_branch;
      const status = parse(
        BranchSchema,
        await client.rest(
          "GET",
          `${projectPath}/repository/branches/${encodeURIComponent(info.default_branch)}`,
        ),
        "the branch",
      );
      // A wildcard rule that still allows pushes means the branch is not really protected. Below
      // Maintainer the rules cannot be listed; the branch's own flag is all HQ can see then.
      const loose = status.protected
        ? await loosenedBy(info.default_branch, "background").catch((error: unknown) => {
            if (isCode(error, "FORBIDDEN")) return [];
            throw error;
          })
        : [];
      const level = Math.max(
        info.permissions?.project_access?.access_level ?? 0,
        info.permissions?.group_access?.access_level ?? 0,
      );
      return {
        canPush: level >= DEVELOPER,
        canOpenPR: level >= DEVELOPER,
        defaultBranch: info.default_branch,
        protected: status.protected === true && loose.length === 0,
      };
    },

    /**
     * Protects the default branch (§1.11): nobody pushes to it directly (code arrives only by MR) and
     * nobody force-pushes. A new rule lets Maintainers merge; an existing rule keeps who may merge and
     * only loses its push rights and force push (GitLab 15.6+ for the update). A wildcard rule that
     * still allows pushes would win over HQ's, and changing it would touch other branches: HQ says so.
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
      } else if (
        allowsPush(current) ||
        !current.push_access_levels.some((p) => p.access_level === NO_ONE)
      ) {
        const pushers = current.push_access_levels.filter((p) => p.access_level !== NO_ONE);
        const hasNoOne = current.push_access_levels.some((p) => p.access_level === NO_ONE);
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
      }
      const loose = await loosenedBy(name, "action");
      if (loose.length > 0) {
        throw new HqError(
          "CONFLICT",
          `Other protection rules (${loose.join(", ")}) still let people push to ${name}`,
          {
            fix: `In GitLab → Settings → Repository → Protected branches, set "Allowed to push" to No one on those rules, or remove them.`,
          },
        );
      }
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

    async pullRequestsForBranch(branch) {
      const mrs = await client.pages(
        `${projectPath}/merge_requests?state=all&source_branch=${encodeURIComponent(branch)}&per_page=100`,
        { maxPages: 1 },
      );
      return (
        mrs
          .map((raw) => parse(MrSchema, raw, "an MR of the branch"))
          // This project's branch only, never a fork's of the same name.
          .filter(
            (mr) =>
              mr.source_project_id === undefined ||
              mr.project_id === undefined ||
              mr.source_project_id === mr.project_id,
          )
          .map(toPr)
      );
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
      return checkOf(await mr(n));
    },

    async merge(n, expectedHead) {
      const current = await mr(n);
      if (current.state === "locked") {
        throw new HqError("CONFLICT", `Merge request !${String(n)} is already being merged`);
      }
      if (current.state !== "opened") {
        throw new HqError("PR_NOT_OPEN", `Merge request !${String(n)} is not open`);
      }
      // GitLab refuses (409) if the head is not this one: HQ merges exactly what it checked.
      const sha = expectedHead ?? current.sha;
      const answer = await client
        .rest("PUT", `${mrPath(n)}/merge`, {
          kind: "action",
          body: { ...(sha === null ? {} : { sha }), squash: false },
        })
        .catch((error: unknown) => {
          // GitLab answers 401 to a valid token whose role may not merge into the branch.
          if (isCode(error, "UNAUTHORIZED")) {
            throw new HqError("FORBIDDEN", `GitLab did not let this token merge !${String(n)}`, {
              fix: `The token needs a role allowed to merge into ${current.target_branch} (Maintainer for the rule HQ creates).`,
            });
          }
          throw error;
        });
      // The merge itself can still fail after GitLab accepted the call (a server hook, a conflict):
      // it then answers 200 with the MR still open.
      let after = parse(MrSchema, answer, `the merge of !${String(n)}`);
      if (after.state === "locked") after = await mr(n);
      // Still locked after a second look: GitLab is finishing it. If it fails after all, the MR goes back
      // to opened and the next poll shows that.
      if (after.state === "merged" || after.state === "locked") return;
      throw new HqError(
        "CONFLICT",
        `GitLab did not merge !${String(n)}: ${after.merge_error ?? "the merge did not happen"}`,
      );
    },

    /** The compare of the default branch with exactly `head`, from their merge base (not straight). */
    async diff(_n, head) {
      if (!SHA_PATTERN.test(head)) {
        throw new HqError("VALIDATION_FAILED", `"${head}" is not a commit id`);
      }
      const target = await branch();
      const query = new URLSearchParams({ from: target, to: head, straight: "false" });
      const answer = parse(
        CompareSchema,
        await client.rest("GET", `${projectPath}/repository/compare?${query.toString()}`),
        "the compare",
      );
      // A second call: if the default branch moved in between, `base` may be a newer merge base than
      // the compare used. The files are still exactly the compare's (ADR 0051).
      const refs = new URLSearchParams();
      refs.append("refs[]", target);
      refs.append("refs[]", head);
      const base = parse(
        MergeBaseSchema,
        await client.rest("GET", `${projectPath}/repository/merge_base?${refs.toString()}`),
        "the merge base",
      );
      return capDiff({
        base: base.id,
        head,
        // A file GitLab left out (too large, collapsed) has no hunks to count: say the diff is cut.
        providerTruncated:
          answer.compare_timeout === true ||
          answer.diffs.some((d) => d.too_large === true || d.collapsed === true),
        files: answer.diffs.map((d) => {
          const patch = d.diff ?? "";
          return {
            path: d.new_path,
            ...(d.renamed_file ? { previousPath: d.old_path } : {}),
            status: d.new_file
              ? "added"
              : d.deleted_file
                ? "removed"
                : d.renamed_file
                  ? "renamed"
                  : "modified",
            ...countLines(patch),
            // Only real hunks: a binary file's "Binary files … differ" line is no patch.
            ...(/^@@/mu.test(patch) && d.too_large !== true ? { patch } : {}),
          };
        }),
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
      const target = original.target_branch;
      const revertBranch = `revert-mr-${String(n)}-${sha.slice(0, 8)}-${Date.now().toString(36)}`;
      await client.rest("POST", `${projectPath}/repository/branches`, {
        kind: "action",
        body: { branch: revertBranch, ref: target },
      });
      try {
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
      } catch (error) {
        // No half-done revert left behind.
        await client
          .rest(
            "DELETE",
            `${projectPath}/repository/branches/${encodeURIComponent(revertBranch)}`,
            { kind: "action" },
          )
          .catch(() => undefined);
        throw error;
      }
    },
  };
};
