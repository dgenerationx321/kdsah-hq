import { z } from "zod";
import {
  HqError,
  type CheckStatus,
  type GitProvider,
  type PrDiffFile,
  type PR,
  type Review,
} from "@kdsah-hq/shared";
import { capDiff, SHA_PATTERN } from "../diff.js";
import type { GithubClient } from "./client.js";

/** Only the fields HQ uses, validated (CLAUDE.md: every boundary); anything else is ignored. */
const PullSchema = z.looseObject({
  number: z.number().int().positive(),
  node_id: z.string(),
  title: z.string(),
  body: z.string().nullable(),
  state: z.enum(["open", "closed"]),
  merged_at: z.string().nullable(),
  merge_commit_sha: z.string().nullable(),
  html_url: z.string(),
  updated_at: z.string(),
  head: z.looseObject({ ref: z.string(), sha: z.string() }),
});
type GhPull = z.infer<typeof PullSchema>;

const RepoSchema = z.looseObject({
  default_branch: z.string(),
  permissions: z.looseObject({ push: z.boolean().optional() }).optional(),
});
const BranchSchema = z.looseObject({ protected: z.boolean().optional() });
const ReviewSchema = z.looseObject({
  user: z.looseObject({ login: z.string() }).nullable(),
  state: z.string(),
  body: z.string().nullable(),
});
const CheckRunsSchema = z.looseObject({
  check_runs: z.array(z.looseObject({ status: z.string(), conclusion: z.string().nullable() })),
});
const StatusSchema = z.looseObject({ statuses: z.array(z.looseObject({ state: z.string() })) });
const ProtectionSchema = z.looseObject({
  required_status_checks: z
    .looseObject({ strict: z.boolean().optional(), contexts: z.array(z.string()).optional() })
    .nullish(),
  required_pull_request_reviews: z
    .looseObject({
      dismiss_stale_reviews: z.boolean().optional(),
      require_code_owner_reviews: z.boolean().optional(),
      required_approving_review_count: z.number().int().optional(),
    })
    .nullish(),
  restrictions: z
    .looseObject({
      users: z.array(z.looseObject({ login: z.string() })).optional(),
      teams: z.array(z.looseObject({ slug: z.string() })).optional(),
      apps: z.array(z.looseObject({ slug: z.string() })).optional(),
    })
    .nullish(),
});
const RevertSchema = z.looseObject({
  revertPullRequest: z.looseObject({
    revertPullRequest: z.looseObject({ number: z.number().int().positive() }).nullable(),
  }),
});

const CompareSchema = z.looseObject({
  merge_base_commit: z.looseObject({ sha: z.string() }),
  files: z
    .array(
      z.looseObject({
        filename: z.string(),
        previous_filename: z.string().optional(),
        status: z.string(),
        additions: z.number().int().nonnegative(),
        deletions: z.number().int().nonnegative(),
        patch: z.string().optional(),
      }),
    )
    .default([]),
});
/** GitHub's compare answer lists at most this many files. */
const COMPARE_MAX_FILES = 300;
const FILE_STATUS: Readonly<Record<string, PrDiffFile["status"] | undefined>> = {
  added: "added",
  copied: "added",
  removed: "removed",
  renamed: "renamed",
  modified: "modified",
  changed: "modified",
};

const parse = <T>(schema: z.ZodType<T>, value: unknown, what: string): T => {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw new HqError("INTERNAL", `GitHub sent an unexpected answer for ${what}`, {
      cause: result.error,
    });
  }
  return result.data;
};

const toPr = (p: GhPull): PR => ({
  number: p.number,
  branch: p.head.ref,
  title: p.title,
  ...(p.body === null ? {} : { body: p.body }),
  state: p.merged_at !== null ? "merged" : p.state === "open" ? "open" : "closed",
  headSha: p.head.sha,
  ...(p.merged_at !== null && p.merge_commit_sha !== null ? { mergeSha: p.merge_commit_sha } : {}),
  url: p.html_url,
  updatedAt: p.updated_at,
});

const REVIEW_STATES: Readonly<Record<string, Review["state"] | undefined>> = {
  APPROVED: "approved",
  CHANGES_REQUESTED: "changes_requested",
  COMMENTED: "commented",
};

const FAILED = new Set(["failure", "cancelled", "timed_out", "action_required", "startup_failure"]);

/**
 * The GitHub provider (§1.11, P1-13, ADR 0020) for one repository: REST for everything that has an
 * endpoint, GraphQL for reverting a pull request (REST has none). Merges are merge commits naming the
 * head HQ checked, so every agent commit keeps its `HQ-Task` trailer and a newer push is never merged
 * by surprise. `forUserAction()` is the same provider with every call counted as the user's own, so
 * the rate reserve kept for them is really theirs.
 */
export const createGithubProvider = (input: {
  owner: string;
  repo: string;
  client: GithubClient;
}): GitProvider => {
  const { client } = input;
  const repoPath = `/repos/${encodeURIComponent(input.owner)}/${encodeURIComponent(input.repo)}`;
  let defaultBranch: string | undefined;

  const repo = async () => parse(RepoSchema, await client.rest("GET", repoPath), "the repository");
  const branch = async (): Promise<string> => (defaultBranch ??= (await repo()).default_branch);
  const pull = async (n: number): Promise<GhPull> =>
    parse(
      PullSchema,
      await client.rest("GET", `${repoPath}/pulls/${String(n)}`),
      `PR #${String(n)}`,
    );
  const branchPath = async (): Promise<string> =>
    `${repoPath}/branches/${encodeURIComponent(await branch())}`;

  return {
    kind: "github",

    forUserAction: () =>
      createGithubProvider({ owner: input.owner, repo: input.repo, client: client.forAction() }),

    async checkAccess() {
      const info = await repo();
      defaultBranch = info.default_branch;
      const status = parse(
        BranchSchema,
        await client.rest("GET", await branchPath()),
        "the branch",
      );
      // For a fine-grained token this is the user's role on the repository; a token without
      // Contents write still shows push here and fails at the first push (stated in ADR 0020).
      const canPush = info.permissions?.push === true;
      return {
        canPush,
        canOpenPR: canPush,
        defaultBranch: info.default_branch,
        protected: status.protected === true,
      };
    },

    /**
     * Protects the default branch (§1.11 "provider protection"): pull requests required (no direct
     * push), no force pushes, no deletion, for admins too. Protection already there is kept and only
     * tightened — required checks, reviewer counts and push restrictions stay as the user set them.
     */
    async protectDefaultBranch() {
      const path = `${await branchPath()}/protection`;
      const current = await client
        .rest("GET", path, { kind: "action" })
        .then((value) => parse(ProtectionSchema, value, "the branch protection"))
        .catch((error: unknown) => {
          if (error instanceof HqError && error.code === "NOT_FOUND") return undefined; // none yet
          throw error;
        });
      const reviews = current?.required_pull_request_reviews;
      const restrictions = current?.restrictions;
      await client.rest("PUT", path, {
        kind: "action",
        body: {
          required_status_checks:
            current?.required_status_checks === undefined || current.required_status_checks === null
              ? null
              : {
                  strict: current.required_status_checks.strict ?? false,
                  contexts: current.required_status_checks.contexts ?? [],
                },
          enforce_admins: true,
          required_pull_request_reviews: {
            dismiss_stale_reviews: reviews?.dismiss_stale_reviews ?? false,
            require_code_owner_reviews: reviews?.require_code_owner_reviews ?? false,
            required_approving_review_count: reviews?.required_approving_review_count ?? 0,
          },
          restrictions:
            restrictions === undefined || restrictions === null
              ? null
              : {
                  users: (restrictions.users ?? []).map((u) => u.login),
                  teams: (restrictions.teams ?? []).map((t) => t.slug),
                  apps: (restrictions.apps ?? []).map((a) => a.slug),
                },
          allow_force_pushes: false,
          allow_deletions: false,
        },
      });
    },

    async createPullRequest({ branch: head, title, body }) {
      const created = await client.rest("POST", `${repoPath}/pulls`, {
        kind: "action",
        body: { title, head, base: await branch(), body },
      });
      return toPr(parse(PullSchema, created, "the new PR"));
    },

    async listPullRequests(since) {
      const sinceMs = since === undefined ? undefined : Date.parse(since);
      const pulls = await client.pages(
        `${repoPath}/pulls?state=all&sort=updated&direction=desc&per_page=100`,
        sinceMs === undefined
          ? {}
          : {
              until: (p) => {
                const updated = (p as { updated_at?: unknown }).updated_at;
                return typeof updated === "string" && Date.parse(updated) < sinceMs;
              },
            },
      );
      return pulls.map((p) => toPr(parse(PullSchema, p, "a PR in the list")));
    },

    async pullRequestsForBranch(branch) {
      // `head=owner:branch`: this repository's branch only, never a fork's of the same name.
      const head = encodeURIComponent(`${input.owner}:${branch}`);
      const pulls = await client.pages(`${repoPath}/pulls?state=all&head=${head}&per_page=100`, {
        maxPages: 1,
      });
      return pulls.map((p) => toPr(parse(PullSchema, p, "a PR of the branch")));
    },

    async getReviews(n) {
      const reviews = await client.pages(`${repoPath}/pulls/${String(n)}/reviews?per_page=100`);
      return reviews.flatMap((raw) => {
        const r = parse(ReviewSchema, raw, "a review");
        const state = REVIEW_STATES[r.state];
        if (state === undefined) return []; // DISMISSED, PENDING
        return [
          {
            author: r.user?.login ?? "unknown",
            state,
            ...(r.body === null || r.body === "" ? {} : { body: r.body }),
          },
        ];
      });
    },

    async getChecks(n): Promise<CheckStatus> {
      const sha = (await pull(n)).head.sha;
      // Every run (a matrix build can have more than 100): a failing one must never hide on page 2.
      const runs = await client.pages(`${repoPath}/commits/${sha}/check-runs?per_page=100`, {
        items: (page) => parse(CheckRunsSchema, page, "check runs").check_runs,
      });
      const combined = parse(
        StatusSchema,
        await client.rest("GET", `${repoPath}/commits/${sha}/status`),
        "commit statuses",
      );
      const results = [
        ...runs.map((raw) => {
          const r = raw as { status: string; conclusion: string | null };
          return r.status !== "completed"
            ? "pending"
            : FAILED.has(r.conclusion ?? "")
              ? "failure"
              : "success";
        }),
        ...combined.statuses.map((s) =>
          s.state === "pending" ? "pending" : s.state === "success" ? "success" : "failure",
        ),
      ];
      if (results.length === 0) return { state: "none" };
      if (results.includes("failure")) return { state: "failure" };
      if (results.includes("pending")) return { state: "pending" };
      return { state: "success" };
    },

    async merge(n, expectedHead) {
      const current = await pull(n);
      if (current.state !== "open" || current.merged_at !== null) {
        throw new HqError("PR_NOT_OPEN", `Pull request #${String(n)} is not open`);
      }
      // GitHub refuses if the head is not this one: HQ merges exactly what it checked.
      const sha = expectedHead ?? current.head.sha;
      await client.rest("PUT", `${repoPath}/pulls/${String(n)}/merge`, {
        kind: "action",
        body: { merge_method: "merge", sha },
      });
    },

    /** The compare of the default branch with exactly `head` (three dots: from their merge base). */
    async diff(_n, head) {
      if (!SHA_PATTERN.test(head)) {
        throw new HqError("VALIDATION_FAILED", `"${head}" is not a commit id`);
      }
      // Each path segment encoded, the slashes of a branch like release/x kept.
      const base = (await branch()).split("/").map(encodeURIComponent).join("/");
      const answer = parse(
        CompareSchema,
        await client.rest("GET", `${repoPath}/compare/${base}...${head}`),
        "the compare",
      );
      return capDiff({
        base: answer.merge_base_commit.sha,
        head,
        providerTruncated: answer.files.length >= COMPARE_MAX_FILES,
        files: answer.files.map((f) => ({
          path: f.filename,
          ...(f.previous_filename === undefined || f.status !== "renamed"
            ? {}
            : { previousPath: f.previous_filename }),
          status: FILE_STATUS[f.status] ?? "modified",
          additions: f.additions,
          deletions: f.deletions,
          ...(f.patch === undefined ? {} : { patch: f.patch }),
        })),
      });
    },

    async revert(n) {
      const original = await pull(n);
      if (original.merged_at === null) {
        throw new HqError(
          "CONFLICT",
          `Pull request #${String(n)} was never merged, so there is nothing to revert`,
        );
      }
      const data = parse(
        RevertSchema,
        await client.graphql(
          "mutation($id: ID!) { revertPullRequest(input: { pullRequestId: $id }) { revertPullRequest { number } } }",
          { id: original.node_id },
        ),
        "the revert",
      );
      const created = data.revertPullRequest.revertPullRequest;
      if (created === null) {
        throw new HqError("INTERNAL", "GitHub did not open the revert pull request");
      }
      return toPr(await pull(created.number));
    },
  };
};
