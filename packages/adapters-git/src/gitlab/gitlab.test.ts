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
  target_branch: "main",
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
        [`GET ${P}/protected_branches?per_page=100`]: { body: [] },
      },
      { baseUrl: "https://git.example.com/gitlab/", api },
    );
    expect(await p.checkAccess()).toEqual({
      canPush: true,
      canOpenPR: true,
      defaultBranch: "main",
      protected: true,
    });
    expect(gl.seen.map((s) => s.path)).toEqual([
      P,
      `${P}/repository/branches/main`,
      `${P}/protected_branches?per_page=100`,
    ]);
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

  it("follows a redirect only within the instance's API, never carrying the token elsewhere", async () => {
    const { gl, client } = setup({
      [`GET ${P}`]: { status: 301, headers: { location: `${API}/projects/42` } },
      [`GET /projects/42`]: { body: project(40) },
      [`GET ${P}/away`]: { status: 302, headers: { location: "https://evil.example/api/v4/x" } },
    });
    expect(await client.rest("GET", P)).toEqual(project(40));
    await expect(client.rest("GET", `${P}/away`)).rejects.toThrow(/does not send the token/u);
    expect(gl.seen.map((x) => x.path)).toEqual([P, "/projects/42", `${P}/away`]);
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
        [`GET ${P}`]: [
          { status: 429, body: { message: "Retry later" }, headers: { "retry-after": "30" } },
          { body: project(40) },
        ],
      },
      { now: () => now },
    );
    await expect(client.rest("GET", P)).rejects.toMatchObject({ code: "PROVIDER_RATE_LIMITED" });
    await expect(client.rest("GET", P)).rejects.toMatchObject({ code: "PROVIDER_RATE_LIMITED" });
    expect(gl.seen).toHaveLength(1);
    now += 31_000;
    expect(await client.rest("GET", P)).toEqual(project(40)); // the pause is over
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
    const loose = setup({
      [`GET ${P}`]: { body: project(40) },
      [`GET ${P}/repository/branches/main`]: { body: { protected: true } },
      [`GET ${P}/protected_branches?per_page=100`]: {
        body: [
          {
            name: "main",
            push_access_levels: [{ id: 1, access_level: 0 }],
            allow_force_push: false,
          },
          { name: "*", push_access_levels: [{ id: 2, access_level: 30 }] },
        ],
      },
    });
    // A wildcard rule still lets Developers push: not really protected.
    expect(await loose.p.checkAccess()).toMatchObject({ protected: false });
    const empty = setup({ [`GET ${P}`]: { body: project(40, null) } });
    await expect(empty.p.checkAccess()).rejects.toThrow(/no default branch/u);
  });

  it("protects a new default branch: no direct push, no force push, Maintainers merge", async () => {
    const { p, gl } = setup({
      [`GET ${P}`]: { body: project(40) },
      [`POST ${P}/protected_branches`]: { status: 201, body: {} },
      [`GET ${P}/protected_branches?per_page=100`]: { body: [] },
    });
    await p.protectDefaultBranch();
    expect(gl.seen.find((x) => x.method === "POST")).toMatchObject({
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
      [`GET ${P}/protected_branches?per_page=100`]: { body: [] },
    });
    await p.protectDefaultBranch();
    expect(gl.seen.find((x) => x.method === "PATCH")).toEqual(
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
        body: {
          name: "main",
          push_access_levels: [{ id: 1, access_level: 0 }],
          allow_force_push: false,
        },
      },
      [`GET ${P}/protected_branches?per_page=100`]: {
        body: [
          { name: "main", push_access_levels: [{ id: 1, access_level: 0 }] },
          { name: "release/*", push_access_levels: [{ id: 3, access_level: 40 }] }, // not main
        ],
      },
    });
    await done.p.protectDefaultBranch();
    expect(done.gl.seen.map((s) => s.method)).toEqual(["GET", "GET", "GET"]); // already tight
  });

  it("says so when a wildcard rule would still let people push to the default branch", async () => {
    const { p } = setup({
      [`GET ${P}`]: { body: project(40) },
      [`GET ${P}/protected_branches/main`]: {
        body: { name: "main", push_access_levels: [{ id: 1, access_level: 0 }] },
      },
      [`GET ${P}/protected_branches?per_page=100`]: {
        body: [{ name: "ma*", push_access_levels: [], allow_force_push: true }],
      },
    });
    await expect(p.protectDefaultBranch()).rejects.toMatchObject({
      code: "CONFLICT",
      message: expect.stringContaining("ma*") as unknown,
    });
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
    expect(await check({ status: "skipped", sha: head })).toEqual({ state: "none" });
    // Merged-results pipelines run on a temporary merge commit: still the head's result.
    expect(
      await check({ status: "success", sha: "9".repeat(40), ref: "refs/merge-requests/7/merge" }),
    ).toEqual({ state: "success" });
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

  it("reports a merge GitLab accepted but did not do, and a token whose role may not merge", async () => {
    const failed = setup({
      [`GET ${P}/merge_requests/7`]: { body: mr(7) },
      [`PUT ${P}/merge_requests/7/merge`]: {
        body: mr(7, { merge_error: "pre-receive hook declined" }),
      },
    });
    await expect(failed.p.merge(7)).rejects.toThrow(/pre-receive hook declined/u);
    const running = setup({
      [`GET ${P}/merge_requests/7`]: [{ body: mr(7) }, { body: mr(7, { state: "merged" }) }],
      [`PUT ${P}/merge_requests/7/merge`]: { body: mr(7, { state: "locked" }) },
    });
    await running.p.merge(7); // locked, then merged on a second look
    const role = setup({
      [`GET ${P}/merge_requests/7`]: { body: mr(7) },
      [`PUT ${P}/merge_requests/7/merge`]: { status: 401, body: { message: "401 Unauthorized" } },
    });
    await expect(role.p.merge(7)).rejects.toMatchObject({ code: "FORBIDDEN" });
    const busy = setup({ [`GET ${P}/merge_requests/7`]: { body: mr(7, { state: "locked" }) } });
    await expect(busy.p.merge(7)).rejects.toThrow(/already being merged/u);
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
      [`GET ${P}/merge_requests/5`]: {
        body: mr(5, { state: "merged", merge_commit_sha: sha, target_branch: "develop" }),
      },
      [`POST ${P}/repository/branches`]: { status: 201, body: {} },
      [`POST ${P}/repository/commits/${sha}/revert`]: { status: 201, body: {} },
      [`POST ${P}/merge_requests`]: { status: 201, body: mr(9) },
    });
    const pr = await p.revert(5);
    const posts = gl.seen.filter((x) => x.method === "POST").map((x) => x.body) as {
      branch?: string;
      source_branch?: string;
    }[];
    const branch = posts[0]?.branch ?? "";
    expect(branch).toMatch(/^revert-mr-5-a1b2c3d4-[0-9a-z]+$/u);
    expect(posts).toEqual([
      { branch, ref: "develop" },
      { branch },
      {
        source_branch: branch,
        target_branch: "develop",
        title: 'Revert "MR 5"',
        description: "Reverts !5.",
        remove_source_branch: true,
      },
    ]);
    expect(pr.number).toBe(9);
  });

  it("removes the revert branch when the revert itself fails; refuses ff and unmerged MRs", async () => {
    const sha = "a1b2c3d4".repeat(5);
    const { p, gl } = setup({
      [`GET ${P}/merge_requests/5`]: { body: mr(5, { state: "merged", merge_commit_sha: sha }) },
      [`POST ${P}/repository/branches`]: { status: 201, body: {} },
      [`POST ${P}/repository/commits/${sha}/revert`]: {
        status: 400,
        body: { message: "Sorry, we cannot revert this commit automatically." },
      },
    });
    await expect(p.revert(5)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(gl.seen.at(-1)?.method).toBe("DELETE");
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

describe("GitLab MR diff (ADR 0051)", () => {
  const head = "c".repeat(40);
  const compare = `${P}/repository/compare?from=main&to=${head}&straight=false`;
  const mergeBase = `${P}/repository/merge_base?refs%5B%5D=main&refs%5B%5D=${head}`;
  it("compares from the merge base with exactly the bound head; counts lines from the hunks", async () => {
    const { p } = setup({
      [`GET ${P}`]: { body: { default_branch: "main" } },
      [`GET ${compare}`]: {
        body: {
          compare_timeout: false,
          diffs: [
            {
              old_path: "logo.png",
              new_path: "logo.png",
              new_file: false,
              renamed_file: false,
              deleted_file: false,
              diff: "Binary files a/logo.png and b/logo.png differ\n",
            },
            {
              old_path: "a.ts",
              new_path: "a.ts",
              new_file: true,
              renamed_file: false,
              deleted_file: false,
              diff: "@@ -0,0 +1,2 @@\n+x\n+y\n",
            },
            {
              old_path: "old.ts",
              new_path: "b.ts",
              new_file: false,
              renamed_file: true,
              deleted_file: false,
              diff: "",
            },
            {
              old_path: "c.ts",
              new_path: "c.ts",
              new_file: false,
              renamed_file: false,
              deleted_file: true,
              diff: "@@ -1,2 +0,0 @@\n--- not a header\n-z\n",
            },
            {
              old_path: "d.ts",
              new_path: "d.ts",
              new_file: false,
              renamed_file: false,
              deleted_file: false,
              diff: "@@ -1 +1 @@\n-a\n+b\n",
              too_large: true,
            },
          ],
        },
      },
      [`GET ${mergeBase}`]: { body: { id: "d".repeat(40) } },
    });
    const diff = await p.diff(3, head);
    expect(diff.base).toBe("d".repeat(40));
    // d.ts was too large for GitLab to send: the diff says it is cut.
    expect(diff.truncated).toBe(true);
    expect(diff.files).toEqual([
      { path: "logo.png", status: "modified", additions: 0, deletions: 0 },
      {
        path: "a.ts",
        status: "added",
        additions: 2,
        deletions: 0,
        patch: "@@ -0,0 +1,2 @@\n+x\n+y\n",
      },
      { path: "b.ts", previousPath: "old.ts", status: "renamed", additions: 0, deletions: 0 },
      {
        path: "c.ts",
        status: "removed",
        additions: 0,
        deletions: 2,
        patch: "@@ -1,2 +0,0 @@\n--- not a header\n-z\n",
      },
      { path: "d.ts", status: "modified", additions: 1, deletions: 1 },
    ]);
  });

  it("says a timed-out compare is truncated, and refuses a non-sha", async () => {
    const { p } = setup({
      [`GET ${P}`]: { body: { default_branch: "main" } },
      [`GET ${compare}`]: { body: { compare_timeout: true, diffs: [] } },
      [`GET ${mergeBase}`]: { body: { id: "d".repeat(40) } },
    });
    expect((await p.diff(3, head)).truncated).toBe(true);
    await expect(p.diff(3, "--output=x")).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
  });
});
