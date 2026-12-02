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
  head: { ref: `meera/M1-T0${String(n)}-x`, sha: `${String(n)}`.repeat(40).slice(0, 40) },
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
    expect(await c.pages<number>(`${R}/pulls?page=1`)).toEqual([1, 2, 3, 4]);
    expect(await c.pages<number>(`${R}/pulls?page=1`, { until: (n) => n === 2 })).toEqual([1]);
  });

  it("backs off on a secondary rate limit and keeps a reserve for the user's actions", async () => {
    const gh = fakeGithub({
      [`GET ${R}`]: {
        status: 403,
        body: { message: "secondary rate limit" },
        headers: { "retry-after": "30" },
      },
    });
    const budget = createRateBudget(100);
    const c = client(gh.fetchFn, budget);
    await expect(c.rest("GET", R)).rejects.toMatchObject({ code: "PROVIDER_RATE_LIMITED" });
    await expect(c.rest("GET", R)).rejects.toMatchObject({ code: "PROVIDER_RATE_LIMITED" });
    expect(gh.seen).toHaveLength(1); // the second call never reached GitHub

    const low = createRateBudget(100);
    low.update(new Headers({ "x-ratelimit-remaining": "50", "x-ratelimit-reset": "9999999" }));
    expect(() => {
      low.check("background", 1_000_000);
    }).toThrow(HqError);
    expect(() => {
      low.check("action", 1_000_000);
    }).not.toThrow();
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

  it("protects the default branch against force pushes and deletion", async () => {
    const { p, gh } = provider({ [`PUT ${R}/branches/main/protection`]: { body: {} } });
    await p.protectDefaultBranch();
    expect(gh.seen.at(-1)?.body).toMatchObject({
      allow_force_pushes: false,
      allow_deletions: false,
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
    const recent = await p.listPullRequests("2026-12-01T00:00:00Z");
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

  it("merges with a merge commit, naming the head it expects; refuses a closed PR", async () => {
    const { p, gh } = provider({
      [`GET ${R}/pulls/7`]: [{ body: pull(7) }, { body: pull(7, { state: "closed" }) }],
      [`PUT ${R}/pulls/7/merge`]: { body: { merged: true } },
    });
    await p.merge(7);
    expect(gh.seen.at(-1)?.body).toEqual({ merge_method: "merge", sha: pull(7).head.sha });
    await expect(p.merge(7)).rejects.toMatchObject({ code: "PR_NOT_OPEN" });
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
});
