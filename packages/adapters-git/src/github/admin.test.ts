import { describe, expect, it } from "vitest";
import { createGitlabClient } from "../gitlab/client.js";
import { createGitlabRepository } from "../gitlab/admin.js";
import { createGitlabProvider } from "../gitlab/provider.js";
import { createGithubProvider } from "./provider.js";
import { createGithubClient, createRateBudget, type FetchLike } from "./client.js";
import { createGithubRepository } from "./admin.js";

/** Creating an empty repository for the setup wizard (ADR 0064), against replayed host answers. */

const replay = (base: string, routes: Record<string, { status?: number; body: unknown }>) => {
  const seen: { method: string; path: string; body?: unknown }[] = [];
  const fetchFn: FetchLike = (url, init) => {
    const path = url.replace(base, "");
    const method = init.method ?? "GET";
    seen.push({
      method,
      path,
      ...(typeof init.body === "string" ? { body: JSON.parse(init.body) as unknown } : {}),
    });
    const reply = routes[`${method} ${path}`] ?? { status: 404, body: { message: "Not Found" } };
    return Promise.resolve(
      new Response(JSON.stringify(reply.body), {
        status: reply.status ?? 201,
        headers: { "content-type": "application/json" },
      }),
    );
  };
  return { fetchFn, seen };
};

describe("createGithubRepository", () => {
  const client = (fetchFn: FetchLike) =>
    createGithubClient({
      token: () => Promise.resolve("t"),
      budget: createRateBudget(),
      fetch: fetchFn,
    });

  it("in the token's own account, private, empty", async () => {
    const { fetchFn, seen } = replay("https://api.github.com", {
      "POST /user/repos": {
        body: { clone_url: "https://github.com/me/shop.git", default_branch: "main" },
      },
    });
    const repo = await createGithubRepository(client(fetchFn), {
      name: "shop",
      visibility: "private",
    });
    expect(repo).toEqual({ httpsUrl: "https://github.com/me/shop.git", defaultBranch: "main" });
    expect(seen[0]?.body).toEqual({ name: "shop", private: true, auto_init: false });
  });

  it("in an organisation", async () => {
    const { fetchFn, seen } = replay("https://api.github.com", {
      "POST /orgs/acme/repos": { body: { clone_url: "https://github.com/acme/shop.git" } },
    });
    const repo = await createGithubRepository(client(fetchFn), {
      owner: "acme",
      name: "shop",
      visibility: "public",
    });
    expect(repo.defaultBranch).toBe("main");
    expect(seen[0]?.body).toMatchObject({ private: false });
  });
});

describe("createGitlabRepository", () => {
  const client = (fetchFn: FetchLike) =>
    createGitlabClient({
      token: () => Promise.resolve("t"),
      budget: createRateBudget(100, "GitLab"),
      baseUrl: "https://gitlab.com",
      fetch: fetchFn,
    });

  it("in a group, found by its path", async () => {
    const { fetchFn, seen } = replay("https://gitlab.com/api/v4", {
      "GET /namespaces/acme%2Fweb": { status: 200, body: { id: 42 } },
      "POST /projects": {
        body: { http_url_to_repo: "https://gitlab.com/acme/web/shop.git", default_branch: null },
      },
    });
    const repo = await createGitlabRepository(client(fetchFn), {
      owner: "acme/web",
      name: "shop",
      visibility: "private",
    });
    expect(repo).toEqual({
      httpsUrl: "https://gitlab.com/acme/web/shop.git",
      defaultBranch: "main",
    });
    expect(seen.at(-1)?.body).toMatchObject({ namespace_id: 42, visibility: "private" });
  });

  it("an unknown group says so", async () => {
    const { fetchFn } = replay("https://gitlab.com/api/v4", {});
    await expect(
      createGitlabRepository(client(fetchFn), { owner: "nope", name: "x", visibility: "private" }),
    ).rejects.toThrow();
  });
});

describe("pull requests of one branch (open_pr, ADR 0066)", () => {
  it("GitHub asks for this repository's branch only (owner:branch)", async () => {
    const { fetchFn, seen } = replay("https://api.github.com", {
      "GET /repos/acme/shop/pulls?state=all&head=acme%3Ameera%2FM1-T01-x&per_page=100": {
        status: 200,
        body: [],
      },
    });
    const provider = createGithubProvider({
      owner: "acme",
      repo: "shop",
      client: createGithubClient({
        token: () => Promise.resolve("t"),
        budget: createRateBudget(),
        fetch: fetchFn,
      }),
    });
    expect(await provider.pullRequestsForBranch?.("meera/M1-T01-x")).toEqual([]);
    expect(seen).toHaveLength(1);
  });

  it("GitLab leaves out a fork's MR from a branch of the same name", async () => {
    const mr = (iid: number, sourceProject: number) => ({
      iid,
      title: "[M1-T01] x",
      description: null,
      state: "opened",
      sha: "a".repeat(40),
      web_url: `https://gitlab.com/acme/shop/-/merge_requests/${String(iid)}`,
      updated_at: "2026-12-05T10:00:00Z",
      source_branch: "meera/M1-T01-x",
      target_branch: "main",
      source_project_id: sourceProject,
      project_id: 5,
    });
    const { fetchFn } = replay("https://gitlab.com/api/v4", {
      "GET /projects/acme%2Fshop/merge_requests?state=all&source_branch=meera%2FM1-T01-x&per_page=100":
        { status: 200, body: [mr(1, 99), mr(2, 5)] },
    });
    const provider = createGitlabProvider({
      project: "acme/shop",
      client: createGitlabClient({
        token: () => Promise.resolve("t"),
        budget: createRateBudget(100, "GitLab"),
        baseUrl: "https://gitlab.com",
        fetch: fetchFn,
      }),
    });
    const prs = (await provider.pullRequestsForBranch?.("meera/M1-T01-x")) ?? [];
    expect(prs.map((pr) => pr.number)).toEqual([2]);
  });
});
