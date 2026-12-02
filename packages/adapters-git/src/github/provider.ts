import {
  HqError,
  type CheckStatus,
  type GitProvider,
  type PR,
  type Review,
} from "@kdsah-hq/shared";
import type { GithubClient } from "./client.js";

interface GhPull {
  number: number;
  node_id: string;
  title: string;
  body: string | null;
  state: "open" | "closed";
  merged_at: string | null;
  merge_commit_sha: string | null;
  html_url: string;
  updated_at: string;
  head: { ref: string; sha: string };
}

interface GhRepo {
  default_branch: string;
  permissions?: { push?: boolean; admin?: boolean; maintain?: boolean };
}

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
 * The GitHub provider (§1.11, P1-13) for one repository: REST for everything that has an endpoint,
 * GraphQL for reverting a pull request (REST has none). Merges are merge commits, so every agent commit
 * keeps its `HQ-Task` trailer; a merge names the head it expects, so a newer push is never merged by
 * surprise.
 */
export const createGithubProvider = (input: {
  owner: string;
  repo: string;
  client: GithubClient;
}): GitProvider => {
  const { client } = input;
  const repoPath = `/repos/${encodeURIComponent(input.owner)}/${encodeURIComponent(input.repo)}`;
  let defaultBranch: string | undefined;

  const repo = (): Promise<GhRepo> => client.rest<GhRepo>("GET", repoPath);
  const branch = async (): Promise<string> => (defaultBranch ??= (await repo()).default_branch);
  const pull = (n: number): Promise<GhPull> =>
    client.rest<GhPull>("GET", `${repoPath}/pulls/${String(n)}`);

  return {
    kind: "github",

    async checkAccess() {
      const info = await repo();
      defaultBranch = info.default_branch;
      const status = await client.rest<{ protected?: boolean }>(
        "GET",
        `${repoPath}/branches/${encodeURIComponent(info.default_branch)}`,
      );
      const canPush = info.permissions?.push === true;
      return {
        canPush,
        canOpenPR: canPush,
        defaultBranch: info.default_branch,
        protected: status.protected === true,
      };
    },

    async protectDefaultBranch() {
      const name = await branch();
      // No force pushes, no deletion; reviews and checks stay HQ's (gates and the user's merge).
      await client.rest("PUT", `${repoPath}/branches/${encodeURIComponent(name)}/protection`, {
        kind: "action",
        body: {
          required_status_checks: null,
          enforce_admins: false,
          required_pull_request_reviews: null,
          restrictions: null,
          allow_force_pushes: false,
          allow_deletions: false,
        },
      });
    },

    async createPullRequest({ branch: head, title, body }) {
      const created = await client.rest<GhPull>("POST", `${repoPath}/pulls`, {
        kind: "action",
        body: { title, head, base: await branch(), body },
      });
      return toPr(created);
    },

    async listPullRequests(since) {
      const pulls = await client.pages<GhPull>(
        `${repoPath}/pulls?state=all&sort=updated&direction=desc&per_page=100`,
        since === undefined ? {} : { until: (p) => p.updated_at < since },
      );
      return pulls.map(toPr);
    },

    async getReviews(n) {
      const reviews = await client.pages<{
        user: { login: string } | null;
        state: string;
        body: string | null;
      }>(`${repoPath}/pulls/${String(n)}/reviews?per_page=100`);
      return reviews.flatMap((r) => {
        const state = REVIEW_STATES[r.state];
        if (state === undefined) return [];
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
      const runs = await client.rest<{
        check_runs: { status: string; conclusion: string | null }[];
      }>("GET", `${repoPath}/commits/${sha}/check-runs?per_page=100`);
      const combined = await client.rest<{ statuses: { state: string }[] }>(
        "GET",
        `${repoPath}/commits/${sha}/status`,
      );
      const results = [
        ...runs.check_runs.map((r) =>
          r.status !== "completed"
            ? "pending"
            : FAILED.has(r.conclusion ?? "")
              ? "failure"
              : "success",
        ),
        ...combined.statuses.map((s) =>
          s.state === "pending" ? "pending" : s.state === "success" ? "success" : "failure",
        ),
      ];
      if (results.length === 0) return { state: "none" };
      if (results.includes("failure")) return { state: "failure" };
      if (results.includes("pending")) return { state: "pending" };
      return { state: "success" };
    },

    async merge(n) {
      const current = await pull(n);
      if (current.state !== "open" || current.merged_at !== null) {
        throw new HqError("PR_NOT_OPEN", `Pull request #${String(n)} is not open`);
      }
      await client.rest("PUT", `${repoPath}/pulls/${String(n)}/merge`, {
        kind: "action",
        // `sha`: GitHub refuses if the head moved since HQ read it.
        body: { merge_method: "merge", sha: current.head.sha },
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
      const data = await client.graphql<{
        revertPullRequest: { revertPullRequest: { number: number } | null };
      }>(
        "mutation($id: ID!) { revertPullRequest(input: { pullRequestId: $id }) { revertPullRequest { number } } }",
        { id: original.node_id },
      );
      const created = data.revertPullRequest.revertPullRequest;
      if (created === null)
        throw new HqError("INTERNAL", "GitHub did not open the revert pull request");
      return toPr(await pull(created.number));
    },
  };
};
