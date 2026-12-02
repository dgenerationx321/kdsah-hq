import { describe, expect, it } from "vitest";
import { createRateBudget, type FetchLike } from "../github/client.js";
import { createGitlabClient, gitlabApiBase } from "./client.js";
import { createGitlabProvider } from "./provider.js";

/** Contract tests with GitLab-shaped responses replayed by an injected fetch (P1-14, ADR 0021). */

interface Reply {
  status?: number;
  body?: unknown;
  headers?: Record<string, string>;
}

const fakeGitlab = (api: string, routes: Record<string, Reply | Reply[]>) => {
  const seen: { method: string; path: string; headers: Record<string, string>; body?: unknown }[] =
    [];
  const fetchFn: FetchLike = (url, init) => {
    const path = url.startsWith(api) ? url.slice(api.length) : url;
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
      : (route ?? { status: 404, body: { message: "404 Not Found" } });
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

const API = "https://gitlab.com/api/v4";
const P = "/projects/acme%2Fshop";

const setup = (
  routes: Record<string, Reply | Reply[]>,
  opts: { baseUrl?: string; api?: string; now?: () => number } = {},
) => {
  const gl = fakeGitlab(opts.api ?? API, routes);
  const client = createGitlabClient({
    token: () => Promise.resolve("glpat-test"),
    budget: createRateBudget(100, "GitLab"),
    fetch: gl.fetchFn,
    now: opts.now ?? (() => 1_000_000),
    ...(opts.baseUrl === undefined ? {} : { baseUrl: opts.baseUrl }),
  });
  return { gl, client, p: createGitlabProvider({ project: "acme/shop", client }) };
};

const mr = (iid: number, over: Record<string, unknown> = {}) => ({
  iid,
  title: `MR ${String(iid)}`,
  description: null,
  state: "opened",
  sha: String(iid).repeat(40).slice(0, 40),
  merge_commit_sha: null,
  squash_commit_sha: null,
  web_url: `https://gitlab.com/acme/shop/-/merge_requests/${String(iid)}`,
  updated_at: "2026-12-02T10:00:00Z",
  source_branch: `meera/M1-T0${String(iid)}-x`,
  ...over,
});

const project = (level: number | null, defaultBranch: string | null = "main") => ({
  default_branch: defaultBranch,
  permissions: {
    project_access: level === null ? null : { access_level: level },
    group_access: null,
  },
});

describe("GitLab client", () => {
  it("sends the token as PRIVATE-TOKEN and serves an unchanged answer from its cache", async () => {
    const { gl, client } = setup({
      [`GET ${P}`]: [{ body: project(40), headers: { etag: 'W/"abc"' } }, { status: 304 }],
    });
    expect(await client.rest("GET", P)).toEqual(project(40));
    expect(await client.rest("GET", P)).toEqual(project(40));
    expect(gl.seen[0]?.headers["private-token"]).toBe("glpat-test");
    expect(gl.seen[1]?.headers["if-none-match"]).toBe('W/"abc"');
  });

  it("serves a self-hosted instance under a path prefix", async () => {
    const api = "https://git.example.com/gitlab/api/v4";
    const { gl, p } = setup(
      {
        [`GET ${P}`]: { body: project(30) },
        [`GET ${P}/repository/branches/main`]: { body: { protected: true } },
      },
      { baseUrl: "https://git.example.com/gitlab/", api },
    );
    expect(await p.checkAccess()).toEqual({
      canPush: true,
      canOpenPR: true,
      defaultBranch: "main",
      protected: true,
    });
    expect(gl.seen.map((s) => s.path)).toEqual([P, `${P}/repository/branches/main`]);
  });

  it("accepts only https addresses (http only on loopback) without credentials in them", () => {
    expect(gitlabApiBase("https://gitlab.com")).toBe("https://gitlab.com/api/v4");
    expect(gitlabApiBase("http://127.0.0.1:8080/gl")).toBe("http://127.0.0.1:8080/gl/api/v4");
    expect(() => gitlabApiBase("http://git.example.com")).toThrow(/https/u);
    expect(() => gitlabApiBase("https://user:pw@git.example.com")).toThrow(/instance address/u);
    expect(() => gitlabApiBase("not a url")).toThrow(/not a web address/u);
  });

  it("follows next pages on the same API only (the token goes to this instance only)", async () => {
    const { gl, client } = setup({
      [`GET ${P}/merge_requests?page=1`]: {
        body: [1],
        headers: { link: `<${API}${P}/merge_requests?page=2>; rel="next"` },
      },
      [`GET ${P}/merge_requests?page=2`]: {
        body: [2],
        headers: { link: '<https://evil.example/api/v4/steal>; rel="next"' },
      },
    });
    expect(await client.pages(`${P}/merge_requests?page=1`)).toEqual([1, 2]);
    expect(gl.seen).toHaveLength(2);
  });

  it("follows x-next-page when there is no Link header", async () => {
    const { client } = setup({
      [`GET ${P}/merge_requests?per_page=1`]: { body: [1], headers: { "x-next-page": "2" } },
      [`GET ${P}/merge_requests?per_page=1&page=2`]: { body: [2], headers: { "x-next-page": "" } },
    });
    expect(await client.pages(`${P}/merge_requests?per_page=1`)).toEqual([1, 2]);
  });

  it("pauses on 429 until Retry-After, and keeps the reserve for the user's actions", async () => {
    let now = 1_000_000;
    const { gl, client } = setup(
      {
        [`GET ${P}`]: {
          status: 429,
          body: { message: "Retry later" },
          headers: { "retry-after": "30" },
        },
      },
      { now: () => now },
    );
    await expect(client.rest("GET", P)).rejects.toMatchObject({ code: "PROVIDER_RATE_LIMITED" });
    await expect(client.rest("GET", P)).rejects.toMatchObject({ code: "PROVIDER_RATE_LIMITED" });
    expect(gl.seen).toHaveLength(1);
    now += 31_000;
    await expect(client.rest("GET", P)).rejects.toMatchObject({ code: "PROVIDER_RATE_LIMITED" });
    expect(gl.seen).toHaveLength(2);

    const low = { "ratelimit-remaining": "50", "ratelimit-reset": "9999999" };
    const second = setup({
      [`GET ${P}`]: { body: project(40), headers: low },
      [`PUT ${P}/merge_requests/7/merge`]: { body: mr(7, { state: "merged" }), headers: low },
      [`GET ${P}/merge_requests/7`]: { body: mr(7), headers: low },
    });
    await second.client.rest("GET", P); // learns remaining = 50 (below the reserve)
    await expect(second.p.merge(7)).rejects.toMatchObject({ code: "PROVIDER_RATE_LIMITED" });
    await second.p.forUserAction?.().merge(7);
    expect(second.gl.seen.at(-1)?.method).toBe("PUT");
  });

  it("retries a GET once on a 502 and explains errors in plain words", async () => {
    const { client } = setup({
      [`GET ${P}`]: [{ status: 502, body: "bad gateway" }, { body: project(40) }],
      [`GET ${P}/x`]: { status: 401, body: { message: "401 Unauthorized" } },
      [`GET ${P}/y`]: { status: 403, body: { message: "403 Forbidden" } },
    });
    expect(await client.rest("GET", P)).toEqual(project(40));
    await expect(client.rest("GET", `${P}/x`)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await expect(client.rest("GET", `${P}/y`)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(client.rest("GET", `${P}/z`)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("GitLab provider (P1-14)", () => {
  it("reports access from the token's role; Reporter cannot push or open MRs", async () => {
    const { p } = setup({
      [`GET ${P}`]: { body: project(20) },
      [`GET ${P}/repository/branches/main`]: { body: { protected: false } },
    });
    expect(await p.checkAccess()).toMatchObject({
      canPush: false,
      canOpenPR: false,
      protected: false,
    });
    const empty = setup({ [`GET ${P}`]: { body: project(40, null) } });
    await expect(empty.p.checkAccess()).rejects.toThrow(/no default branch/u);
  });

  it("protects a new default branch: no direct push, no force push, Maintainers merge", async () => {
    const { p, gl } = setup({
      [`GET ${P}`]: { body: project(40) },
      [`POST ${P}/protected_branches`]: { status: 201, body: {} },
    });
    await p.protectDefaultBranch();
    expect(gl.seen.at(-1)).toMatchObject({
      method: "POST",
      body: { name: "main", push_access_level: 0, merge_access_level: 40, allow_force_push: false },
    });
  });

  it("tightens an existing protection: removes push rights and force push, keeps who merges", async () => {
    const { p, gl } = setup({
      [`GET ${P}`]: { body: project(40) },
      [`GET ${P}/protected_branches/main`]: {
        body: {
          name: "main",
          push_access_levels: [
            { id: 11, access_level: 40 },
            { id: 12, access_level: null, user_id: 5 },
          ],
          merge_access_levels: [{ id: 13, access_level: 30 }],
          allow_force_push: true,
        },
      },
      [`PATCH ${P}/protected_branches/main`]: { body: {} },
    });
    await p.protectDefaultBranch();
    expect(gl.seen.at(-1)).toEqual(
      expect.objectContaining({
        method: "PATCH",
        body: {
          allow_force_push: false,
          allowed_to_push: [
            { id: 11, _destroy: true },
            { id: 12, _destroy: true },
            { access_level: 0 },
          ],
        },
      }),
    );
    const done = setup({
      [`GET ${P}`]: { body: project(40) },
      [`GET ${P}/protected_branches/main`]: {
        body: { push_access_levels: [{ id: 1, access_level: 0 }], allow_force_push: false },
      },
    });
    await done.p.protectDefaultBranch();
    expect(done.gl.seen.map((s) => s.method)).toEqual(["GET", "GET"]); // already tight: no change
  });

  it("opens a merge request against the default branch", async () => {
    const { p, gl } = setup({
      [`GET ${P}`]: { body: project(40) },
      [`POST ${P}/merge_requests`]: { status: 201, body: mr(3, { description: "Body" }) },
    });
    const pr = await p.createPullRequest({ branch: "meera/M1-T03-x", title: "MR 3", body: "Body" });
    expect(gl.seen.at(-1)?.body).toEqual({
      source_branch: "meera/M1-T03-x",
      target_branch: "main",
      title: "MR 3",
      description: "Body",
      remove_source_branch: false,
    });
    expect(pr).toMatchObject({ number: 3, state: "open", body: "Body", branch: "meera/M1-T03-x" });
  });

  it("lists MRs updated since a time, with merged ones carrying the commit that landed", async () => {
    const since = "2026-12-01T00:00:00Z";
    const { p } = setup({
      [`GET ${P}/merge_requests?state=all&order_by=updated_at&sort=desc&per_page=100&updated_after=${encodeURIComponent(since)}`]:
        {
          body: [
            mr(5, { state: "merged", merge_commit_sha: "m".repeat(40) }),
            mr(6, { state: "merged" }), // fast-forward: the head is what landed
            mr(4, { state: "closed" }),
            mr(8, { state: "locked" }),
          ],
        },
    });
    const prs = await p.listPullRequests(since);
    expect(prs.map((x) => [x.number, x.state, x.mergeSha])).toEqual([
      [5, "merged", "m".repeat(40)],
      [6, "merged", mr(6).sha],
      [4, "closed", undefined],
      [8, "open", undefined],
    ]);
  });

  it("reads approvals and reviewer states as reviews", async () => {
    const { p } = setup({
      [`GET ${P}/merge_requests/7/approvals`]: {
        body: { approved_by: [{ user: { username: "asha" } }] },
      },
      [`GET ${P}/merge_requests/7/reviewers`]: {
        body: [
          { user: { username: "asha" }, state: "approved" },
          { user: { username: "dev" }, state: "requested_changes" },
          { user: { username: "kim" }, state: "reviewed" },
          { user: { username: "lee" }, state: "unreviewed" },
        ],
      },
    });
    expect(await p.getReviews(7)).toEqual([
      { author: "asha", state: "approved" },
      { author: "dev", state: "changes_requested" },
      { author: "kim", state: "commented" },
    ]);
    const old = setup({ [`GET ${P}/merge_requests/7/approvals`]: { body: { approved_by: [] } } });
    expect(await old.p.getReviews(7)).toEqual([]); // no reviewers endpoint (older GitLab)
  });

  it("uses the head pipeline as the check, and waits while it is for an older commit", async () => {
    const head = mr(7).sha;
    const check = async (pipeline: unknown) =>
      setup({
        [`GET ${P}/merge_requests/7`]: { body: mr(7, { head_pipeline: pipeline }) },
      }).p.getChecks(7);
    expect(await check(null)).toEqual({ state: "none" });
    expect(await check({ status: "success", sha: head })).toEqual({ state: "success" });
    expect(await check({ status: "failed", sha: head })).toEqual({ state: "failure" });
    expect(await check({ status: "running", sha: head })).toEqual({ state: "pending" });
    expect(await check({ status: "manual", sha: head })).toEqual({ state: "pending" });
    expect(await check({ status: "success", sha: "0".repeat(40) })).toEqual({ state: "pending" });
  });

  it("merges naming the head HQ checked, without squashing; refuses a closed MR", async () => {
    const { p, gl } = setup({
      [`GET ${P}/merge_requests/7`]: [{ body: mr(7) }, { body: mr(7, { state: "closed" }) }],
      [`PUT ${P}/merge_requests/7/merge`]: { body: mr(7, { state: "merged" }) },
    });
    await p.merge(7, "c".repeat(40));
    expect(gl.seen.at(-1)?.body).toEqual({ sha: "c".repeat(40), squash: false });
    await expect(p.merge(7)).rejects.toMatchObject({ code: "PR_NOT_OPEN" });
  });

  it("turns GitLab's refusal of a moved head into a conflict", async () => {
    const { p } = setup({
      [`GET ${P}/merge_requests/7`]: { body: mr(7) },
      [`PUT ${P}/merge_requests/7/merge`]: {
        status: 409,
        body: { message: "SHA does not match HEAD of source branch" },
      },
    });
    await expect(p.merge(7, "d".repeat(40))).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("reverts a merged MR: a branch, the revert commit, and a new MR", async () => {
    const sha = "a1b2c3d4".repeat(5);
    const { p, gl } = setup({
      [`GET ${P}/merge_requests/5`]: { body: mr(5, { state: "merged", merge_commit_sha: sha }) },
      [`GET ${P}`]: { body: project(40) },
      [`POST ${P}/repository/branches`]: { status: 201, body: {} },
      [`POST ${P}/repository/commits/${sha}/revert`]: { status: 201, body: {} },
      [`POST ${P}/merge_requests`]: {
        status: 201,
        body: mr(9, { source_branch: "revert-mr-5-a1b2c3d4" }),
      },
    });
    const pr = await p.revert(5);
    expect(gl.seen.filter((s) => s.method === "POST").map((s) => s.body)).toEqual([
      { branch: "revert-mr-5-a1b2c3d4", ref: "main" },
      { branch: "revert-mr-5-a1b2c3d4" },
      {
        source_branch: "revert-mr-5-a1b2c3d4",
        target_branch: "main",
        title: 'Revert "MR 5"',
        description: "Reverts !5.",
        remove_source_branch: true,
      },
    ]);
    expect(pr.number).toBe(9);
    const ff = setup({ [`GET ${P}/merge_requests/6`]: { body: mr(6, { state: "merged" }) } });
    await expect(ff.p.revert(6)).rejects.toThrow(/fast-forwarded/u);
    const open = setup({ [`GET ${P}/merge_requests/6`]: { body: mr(6) } });
    await expect(open.p.revert(6)).rejects.toThrow(/never merged/u);
  });

  it("explains an unexpected answer instead of crashing", async () => {
    const { p } = setup({ [`GET ${P}/merge_requests/7`]: { body: { iid: "seven" } } });
    await expect(p.merge(7)).rejects.toMatchObject({ code: "INTERNAL" });
  });
});
