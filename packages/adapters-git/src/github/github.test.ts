import { describe, expect, it } from "vitest";
import { HqError } from "@kdsah-hq/shared";
import { createGithubClient, createRateBudget, type FetchLike } from "./client.js";
import { createGithubProvider } from "./provider.js";

/** Contract tests with GitHub-shaped responses replayed by an injected fetch (P1-13, OQ-10). */

interface Reply {
  status?: number;
  body?: unknown;
  headers?: Record<string, string>;
}

const fakeGithub = (routes: Record<string, Reply | Reply[]>) => {
  const seen: { method: string; path: string; headers: Record<string, string>; body?: unknown }[] =
    [];
  const fetchFn: FetchLike = (url, init) => {
    const path = url.replace("https://api.github.com", "");
    const method = init.method ?? "GET";
    const headers = init.headers as Record<string, string>;
    seen.push({
      method,
      path,
      headers,
      ...(typeof init.body === "string" ? { body: JSON.parse(init.body) as unknown } : {}),
    });
    const route = routes[`${method} ${path}`];
    const reply = Array.isArray(route)
      ? (route.shift() ?? {})
      : (route ?? { status: 404, body: { message: "Not Found" } });
    const status = reply.status ?? 200;
    return Promise.resolve(
      new Response(status === 204 || status === 304 ? null : JSON.stringify(reply.body ?? {}), {
        status,
        headers: { "content-type": "application/json", ...reply.headers },
      }),
    );
  };
  return { fetchFn, seen };
};

const client = (fetchFn: FetchLike, budget = createRateBudget(), now = () => 1_000_000) =>
  createGithubClient({
    token: () => Promise.resolve("github_pat_test"),
    budget,
    fetch: fetchFn,
    now,
  });

const R = "/repos/acme/shop";
const pull = (n: number, over: Record<string, unknown> = {}) => ({
  number: n,
  node_id: `PR_${String(n)}`,
  title: `PR ${String(n)}`,
  body: null,
  state: "open",
  merged_at: null,
  merge_commit_sha: null,
  html_url: `https://github.com/acme/shop/pull/${String(n)}`,
  updated_at: "2026-12-02T10:00:00Z",
  head: { ref: `meera/M1-T0${String(n)}-x`, sha: String(n).repeat(40).slice(0, 40) },
  ...over,
});

describe("GitHub client", () => {
  it("sends a conditional GET and serves an unchanged answer from its cache", async () => {
    const gh = fakeGithub({
      [`GET ${R}`]: [
        { body: { default_branch: "main" }, headers: { etag: '"abc"' } },
        { status: 304 },
      ],
    });
    const c = client(gh.fetchFn);
    expect(await c.rest("GET", R)).toEqual({ default_branch: "main" });
    expect(await c.rest("GET", R)).toEqual({ default_branch: "main" });
    expect(gh.seen[1]?.headers["if-none-match"]).toBe('"abc"');
    expect(gh.seen[0]?.headers.authorization).toBe("Bearer github_pat_test");
    expect(gh.seen[0]?.headers["x-github-api-version"]).toBe("2022-11-28");
  });

  it("follows pagination and stops at an item older than `until`", async () => {
    const gh = fakeGithub({
      [`GET ${R}/pulls?page=1`]: {
        body: [1, 2],
        headers: { link: `<https://api.github.com${R}/pulls?page=2>; rel="next"` },
      },
      [`GET ${R}/pulls?page=2`]: { body: [3, 4] },
    });
    const c = client(gh.fetchFn);
    expect(await c.pages(`${R}/pulls?page=1`)).toEqual([1, 2, 3, 4]);
    expect(await c.pages(`${R}/pulls?page=1`, { until: (n) => n === 2 })).toEqual([1]);
  });

  it("never follows a next link to another host (the token goes to GitHub only)", async () => {
    const gh = fakeGithub({
      [`GET ${R}/pulls?page=1`]: {
        body: [1],
        headers: { link: '<https://evil.example/steal>; rel="next"' },
      },
    });
    expect(await client(gh.fetchFn).pages(`${R}/pulls?page=1`)).toEqual([1]);
    expect(gh.seen).toHaveLength(1);
  });

  it("backs off on a secondary rate limit and keeps a reserve for the user's actions", async () => {
    const gh = fakeGithub({
      [`GET ${R}`]: {
        status: 403,
        body: { message: "You have exceeded a secondary rate limit" },
        headers: { "retry-after": "30" },
      },
    });
    const c = client(gh.fetchFn);
    await expect(c.rest("GET", R)).rejects.toMatchObject({ code: "PROVIDER_RATE_LIMITED" });
    await expect(c.rest("GET", R)).rejects.toMatchObject({ code: "PROVIDER_RATE_LIMITED" });
    expect(gh.seen).toHaveLength(1); // the second call never reached GitHub

    const low = createRateBudget(100);
    low.update(
      new Headers({
        "x-ratelimit-remaining": "50",
        "x-ratelimit-reset": "9999999",
        "x-ratelimit-resource": "core",
      }),
    );
    expect(() => {
      low.check("background", "core", 1_000_000);
    }).toThrow(HqError);
    expect(() => {
      low.check("action", "core", 1_000_000);
    }).not.toThrow();
    // GraphQL has its own pool.
    expect(() => {
      low.check("background", "graphql", 1_000_000);
    }).not.toThrow();
  });

  it("follows a redirect on GitHub's API (a renamed repository) and never to another host", async () => {
    const gh = fakeGithub({
      [`GET ${R}`]: {
        status: 301,
        headers: { location: "https://api.github.com/repositories/42" },
      },
      ["GET /repositories/42"]: { body: { default_branch: "main" } },
      [`GET ${R}/x`]: { status: 307, headers: { location: "https://evil.example/x" } },
    });
    const c = client(gh.fetchFn);
    expect(await c.rest("GET", R)).toEqual({ default_branch: "main" });
    await expect(c.rest("GET", `${R}/x`)).rejects.toThrow(/does not send the token/u);
    expect(gh.seen).toHaveLength(3);
  });

  it("treats a primary limit (403, remaining 0) as a limit until the reset, not as a permission problem", async () => {
    const gh = fakeGithub({
      [`GET ${R}`]: {
        status: 403,
        body: { message: "API rate limit exceeded" },
        headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "2000" },
      },
    });
    const c = client(gh.fetchFn);
    await expect(c.rest("GET", R)).rejects.toMatchObject({ code: "PROVIDER_RATE_LIMITED" });
    await expect(c.rest("GET", R)).rejects.toMatchObject({ code: "PROVIDER_RATE_LIMITED" });
    expect(gh.seen).toHaveLength(1);
  });

  it("retries a GET once on a 502, and turns a non-JSON answer into a plain error", async () => {
    const gh = fakeGithub({
      [`GET ${R}`]: [{ status: 502, body: "bad gateway" }, { body: { default_branch: "main" } }],
    });
    expect(await client(gh.fetchFn).rest("GET", R)).toEqual({ default_branch: "main" });
    const broken: FetchLike = () =>
      Promise.resolve(new Response("<html>proxy</html>", { status: 200 }));
    await expect(client(broken).rest("GET", R)).rejects.toMatchObject({ code: "INTERNAL" });
  });

  it("sends GraphQL to /api/graphql on GitHub Enterprise Server", async () => {
    const urls: string[] = [];
    const ghes: FetchLike = (url) => {
      urls.push(url);
      return Promise.resolve(new Response(JSON.stringify({ data: { ok: true } }), { status: 200 }));
    };
    const c = createGithubClient({
      token: () => Promise.resolve("t"),
      budget: createRateBudget(),
      baseUrl: "https://ghe.example.com/api/v3",
      fetch: ghes,
    });
    await c.graphql("{ viewer { login } }", {});
    expect(urls).toEqual(["https://ghe.example.com/api/graphql"]);
  });

  it("explains errors in plain words with a fix", async () => {
    const gh = fakeGithub({
      [`GET ${R}`]: { status: 401, body: { message: "Bad credentials" } },
      [`GET ${R}/pulls/9`]: { status: 404, body: { message: "Not Found" } },
    });
    const c = client(gh.fetchFn);
    await expect(c.rest("GET", R)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    const error: unknown = await c.rest("GET", `${R}/pulls/9`).catch((e: unknown) => e);
    expect((error as HqError).code).toBe("NOT_FOUND");
    expect((error as HqError).fix).toMatch(/token was created for this repository/u);
  });
});

describe("GitHub provider", () => {
  const provider = (routes: Record<string, Reply | Reply[]>) => {
    const gh = fakeGithub({
      [`GET ${R}`]: { body: { default_branch: "main", permissions: { push: true } } },
      ...routes,
    });
    return {
      gh,
      p: createGithubProvider({ owner: "acme", repo: "shop", client: client(gh.fetchFn) }),
    };
  };

  it("checks access: push permission, default branch and its protection", async () => {
    const { p } = provider({ [`GET ${R}/branches/main`]: { body: { protected: true } } });
    expect(await p.checkAccess()).toEqual({
      canPush: true,
      canOpenPR: true,
      defaultBranch: "main",
      protected: true,
    });
  });

  it("protects the default branch: PRs required, no force push or deletion, admins included", async () => {
    const { p, gh } = provider({
      [`GET ${R}/branches/main/protection`]: {
        status: 404,
        body: { message: "Branch not protected" },
      },
      [`PUT ${R}/branches/main/protection`]: { body: {} },
    });
    await p.protectDefaultBranch();
    expect(gh.seen.at(-1)?.body).toEqual({
      required_status_checks: null,
      enforce_admins: true,
      required_pull_request_reviews: {
        dismiss_stale_reviews: false,
        require_code_owner_reviews: false,
        required_approving_review_count: 0,
      },
      restrictions: null,
      allow_force_pushes: false,
      allow_deletions: false,
    });
  });

  it("keeps the protection a repository already has, and only tightens it", async () => {
    const { p, gh } = provider({
      [`GET ${R}/branches/main/protection`]: {
        body: {
          required_status_checks: { strict: true, contexts: ["ci"] },
          required_pull_request_reviews: {
            required_approving_review_count: 2,
            require_code_owner_reviews: true,
          },
          restrictions: { users: [{ login: "kumar" }], teams: [], apps: [] },
        },
      },
      [`PUT ${R}/branches/main/protection`]: { body: {} },
    });
    await p.protectDefaultBranch();
    expect(gh.seen.at(-1)?.body).toMatchObject({
      required_status_checks: { strict: true, contexts: ["ci"] },
      required_pull_request_reviews: {
        required_approving_review_count: 2,
        require_code_owner_reviews: true,
      },
      restrictions: { users: ["kumar"], teams: [], apps: [] },
      enforce_admins: true,
    });
  });

  it("opens a PR against the default branch and lists PRs with their state", async () => {
    const { p, gh } = provider({
      [`POST ${R}/pulls`]: { status: 201, body: pull(7) },
      [`GET ${R}/pulls?state=all&sort=updated&direction=desc&per_page=100`]: {
        body: [
          pull(8, {
            state: "closed",
            merged_at: "2026-12-02T11:00:00Z",
            merge_commit_sha: "m".repeat(40),
            updated_at: "2026-12-02T11:00:00Z",
          }),
          pull(7),
          pull(3, { state: "closed", updated_at: "2026-11-01T00:00:00Z" }),
        ],
      },
    });
    const created = await p.createPullRequest({ branch: "meera/M1-T07-x", title: "T", body: "B" });
    expect(created).toMatchObject({ number: 7, state: "open", branch: "meera/M1-T07-x" });
    expect(gh.seen.find((s) => s.method === "POST")?.body).toEqual({
      title: "T",
      head: "meera/M1-T07-x",
      base: "main",
      body: "B",
    });
    const recent = await p.listPullRequests("2026-12-01T00:00:00.000Z");
    expect(recent.map((r) => [r.number, r.state, r.mergeSha])).toEqual([
      [8, "merged", "m".repeat(40)],
      [7, "open", undefined],
    ]);
  });

  it("reads reviews and combines check runs with commit statuses", async () => {
    const sha = pull(7).head.sha;
    const { p } = provider({
      [`GET ${R}/pulls/7/reviews?per_page=100`]: {
        body: [
          { user: { login: "lead" }, state: "APPROVED", body: "" },
          { user: { login: "qa" }, state: "DISMISSED", body: "x" },
          { user: { login: "sec" }, state: "CHANGES_REQUESTED", body: "fix it" },
        ],
      },
      [`GET ${R}/pulls/7`]: { body: pull(7) },
      [`GET ${R}/commits/${sha}/check-runs?per_page=100`]: {
        body: { check_runs: [{ status: "completed", conclusion: "success" }] },
      },
      [`GET ${R}/commits/${sha}/status`]: { body: { statuses: [{ state: "pending" }] } },
    });
    expect(await p.getReviews(7)).toEqual([
      { author: "lead", state: "approved" },
      { author: "sec", state: "changes_requested", body: "fix it" },
    ]);
    expect(await p.getChecks(7)).toEqual({ state: "pending" });
  });

  it("reads every page of check runs, so a failure on page 2 is never missed", async () => {
    const sha = pull(7).head.sha;
    const { p } = provider({
      [`GET ${R}/pulls/7`]: { body: pull(7) },
      [`GET ${R}/commits/${sha}/check-runs?per_page=100`]: {
        body: { check_runs: [{ status: "completed", conclusion: "success" }] },
        headers: {
          link: `<https://api.github.com${R}/commits/${sha}/check-runs?per_page=100&page=2>; rel="next"`,
        },
      },
      [`GET ${R}/commits/${sha}/check-runs?per_page=100&page=2`]: {
        body: { check_runs: [{ status: "completed", conclusion: "failure" }] },
      },
      [`GET ${R}/commits/${sha}/status`]: { body: { statuses: [] } },
    });
    expect(await p.getChecks(7)).toEqual({ state: "failure" });
  });

  it("merges with a merge commit, naming the head HQ checked; refuses a closed PR", async () => {
    const { p, gh } = provider({
      [`GET ${R}/pulls/7`]: [{ body: pull(7) }, { body: pull(7, { state: "closed" }) }],
      [`PUT ${R}/pulls/7/merge`]: { body: { merged: true } },
    });
    await p.merge(7, "c".repeat(40));
    expect(gh.seen.at(-1)?.body).toEqual({ merge_method: "merge", sha: "c".repeat(40) });
    await expect(p.merge(7)).rejects.toMatchObject({ code: "PR_NOT_OPEN" });
  });

  it("lets the user's merge through when background work has reached the reserve", async () => {
    const low = {
      "x-ratelimit-remaining": "50",
      "x-ratelimit-reset": "9999999",
      "x-ratelimit-resource": "core",
    };
    const gh = fakeGithub({
      [`GET ${R}`]: { body: { default_branch: "main" }, headers: low },
      [`GET ${R}/pulls/7`]: { body: pull(7), headers: low },
      [`PUT ${R}/pulls/7/merge`]: { body: { merged: true }, headers: low },
    });
    const p = createGithubProvider({ owner: "acme", repo: "shop", client: client(gh.fetchFn) });
    await p.checkAccess().catch(() => undefined); // learns remaining = 50
    await expect(p.merge(7)).rejects.toMatchObject({ code: "PROVIDER_RATE_LIMITED" });
    const forUser = p.forUserAction?.();
    if (forUser === undefined) throw new Error("no user-action view");
    await forUser.merge(7);
    expect(gh.seen.at(-1)?.method).toBe("PUT");
  });

  it("reverts a merged PR through GraphQL and returns the revert PR", async () => {
    const { p, gh } = provider({
      [`GET ${R}/pulls/8`]: {
        body: pull(8, {
          state: "closed",
          merged_at: "2026-12-02T11:00:00Z",
          merge_commit_sha: "m".repeat(40),
        }),
      },
      ["POST /graphql"]: {
        body: { data: { revertPullRequest: { revertPullRequest: { number: 9 } } } },
      },
      [`GET ${R}/pulls/9`]: { body: pull(9) },
    });
    const revert = await p.revert(8);
    expect(revert.number).toBe(9);
    expect(gh.seen.find((s) => s.path === "/graphql")?.body).toMatchObject({
      variables: { id: "PR_8" },
    });
  });

  it("explains an unexpected answer instead of crashing", async () => {
    const { p } = provider({ [`GET ${R}/pulls/7`]: { body: { number: "seven" } } });
    await expect(p.merge(7)).rejects.toMatchObject({ code: "INTERNAL" });
  });
});

describe("GitHub PR diff (ADR 0051)", () => {
  const head = "a".repeat(40);
  it("compares the default branch with exactly the bound head and maps every file", async () => {
    const gh = fakeGithub({
      [`GET ${R}`]: { body: { default_branch: "main" } },
      [`GET ${R}/compare/main...${head}`]: {
        body: {
          merge_base_commit: { sha: "b".repeat(40) },
          files: [
            {
              filename: "a.ts",
              status: "added",
              additions: 2,
              deletions: 0,
              patch: "@@ -0,0 +1,2 @@\n+x\n+y",
            },
            {
              filename: "b.ts",
              previous_filename: "old.ts",
              status: "renamed",
              additions: 0,
              deletions: 0,
            },
            {
              filename: "c.ts",
              status: "removed",
              additions: 0,
              deletions: 4,
              patch: "@@ -1,4 +0,0 @@",
            },
            { filename: "d.png", status: "modified", additions: 0, deletions: 0 },
            { filename: "e.ts", status: "copied", additions: 1, deletions: 0, patch: "@@" },
          ],
        },
      },
    });
    const p = createGithubProvider({ owner: "acme", repo: "shop", client: client(gh.fetchFn) });
    const diff = await p.diff(7, head);
    expect(diff.base).toBe("b".repeat(40));
    expect(diff.head).toBe(head);
    expect(diff.truncated).toBe(false);
    expect(diff.files).toEqual([
      {
        path: "a.ts",
        status: "added",
        additions: 2,
        deletions: 0,
        patch: "@@ -0,0 +1,2 @@\n+x\n+y",
      },
      { path: "b.ts", previousPath: "old.ts", status: "renamed", additions: 0, deletions: 0 },
      { path: "c.ts", status: "removed", additions: 0, deletions: 4, patch: "@@ -1,4 +0,0 @@" },
      { path: "d.png", status: "modified", additions: 0, deletions: 0 },
      { path: "e.ts", status: "added", additions: 1, deletions: 0, patch: "@@" },
    ]);
  });

  it("says the diff is truncated when GitHub listed its maximum of files, and refuses a non-sha", async () => {
    const files = Array.from({ length: 300 }, (_, i) => ({
      filename: `f${String(i)}.ts`,
      status: "modified",
      additions: 1,
      deletions: 1,
    }));
    const gh = fakeGithub({
      [`GET ${R}`]: { body: { default_branch: "main" } },
      [`GET ${R}/compare/main...${head}`]: {
        body: { merge_base_commit: { sha: "b".repeat(40) }, files },
      },
    });
    const p = createGithubProvider({ owner: "acme", repo: "shop", client: client(gh.fetchFn) });
    expect((await p.diff(7, head)).truncated).toBe(true);
    await expect(p.diff(7, "main;rm")).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
  });

  it("reports a head GitHub does not know as not found", async () => {
    const gh = fakeGithub({ [`GET ${R}`]: { body: { default_branch: "main" } } });
    const p = createGithubProvider({ owner: "acme", repo: "shop", client: client(gh.fetchFn) });
    await expect(p.diff(7, head)).rejects.toBeInstanceOf(HqError);
    await expect(p.diff(7, head)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});
