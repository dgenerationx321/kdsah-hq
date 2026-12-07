import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { vmPath } from "@kdsah-hq/adapters-agent";
import { agentIdentity, installGitHooks, runGit } from "@kdsah-hq/adapters-git";
import { cloneRemote, createBareRemote } from "@kdsah-hq/adapters-git/testing";
import { mintAgentToken } from "../agents/tokens.js";
import { createAgentWorld, fixtureEvent } from "../testing/agent-world.js";
import { createHarness } from "../testing/harness.js";

/** An sbx agent's git hooks run on the host through HQ (ADR 0072), with real git and the real runner. */

let h = createHarness();
afterEach(async () => {
  await h.cleanup();
  h = createHarness();
});

const setup = async () => {
  const w = await createAgentWorld(h);
  const { token, tokenHash } = mintAgentToken();
  w.runtime.store.append(
    fixtureEvent("agent.hired", {
      agentId: "zoya",
      name: "Zoya",
      role: "frontend-dev",
      sandboxMode: "sbx",
      tokenHash,
    }),
    { actor: "hq" },
  );
  const ws = w.workspaceOf("zoya");
  mkdirSync(dirname(ws), { recursive: true });
  const bare = await createBareRemote({ dir: dirname(ws) });
  await cloneRemote(bare, ws);
  const identity = agentIdentity({ agentId: "zoya", agentName: "Zoya", projectId: w.project.id });
  await installGitHooks({
    workspace: ws,
    config: {
      agentId: "zoya",
      authorName: identity.name,
      authorEmail: identity.email,
      defaultBranch: "main",
    },
  });
  const git = (args: string[]) => runGit(args, { cwd: ws });
  await git(["switch", "--quiet", "-c", "zoya/M1-T02-cart"]);
  const call = async (hook: string, body: unknown, as = token) => {
    const res = await fetch(`${w.daemon.url}/git-hooks/zoya/${hook}`, {
      method: "POST",
      headers: { authorization: `Bearer ${as}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as { code?: number; stderr?: string } };
  };
  return { w, ws, git, call, token };
};

describe("git hooks of an sbx agent (ADR 0072)", () => {
  it("runs pre-commit in the agent's clone: a clean change passes, a secret is refused", async () => {
    const s = await setup();
    writeFileSync(join(s.ws, "cart.ts"), "export const cart = [];\n");
    await s.git(["add", "cart.ts"]);
    const clean = await s.call("pre-commit", { args: [], stdin: "", env: {} });
    expect(clean).toEqual({ status: 200, body: { code: 0, stderr: "" } });

    writeFileSync(join(s.ws, "config.ts"), `export const token = "ghp_${"x".repeat(36)}";\n`);
    await s.git(["add", "config.ts"]);
    const secret = await s.call("pre-commit", { args: [], stdin: "", env: {} });
    expect(secret.body.code).toBe(1);
    expect(secret.body.stderr).toContain("looks like");
  });

  it("adds the HQ-Task trailer to the message file named as the VM sees it", async () => {
    const s = await setup();
    const file = join(s.ws, ".git", "COMMIT_EDITMSG");
    writeFileSync(file, "Add the cart\n");
    const res = await s.call("commit-msg", { args: [vmPath(file)], stdin: "", env: {} });
    expect(res.body.code).toBe(0);
    expect(readFileSync(file, "utf8")).toContain("HQ-Task: M1-T02");
  });

  it("refuses files outside the clone's git dir, other agents' tokens, and non-sbx agents", async () => {
    const s = await setup();
    const outside = await s.call("commit-msg", {
      args: [join(s.w.home.root, "settings.json")],
      stdin: "",
      env: {},
    });
    expect(outside.status).toBe(403);
    const index = await s.call("pre-commit", {
      args: [],
      stdin: "",
      env: { GIT_INDEX_FILE: join(s.ws, "cart.ts") },
    });
    expect(index.status).toBe(403);
    // Meera's token for Zoya's hook, and Meera (Lite) for her own: both refused.
    expect(
      (await s.call("pre-commit", { args: [], stdin: "", env: {} }, s.w.tokens.meera)).status,
    ).toBe(403);
    const lite = await fetch(`${s.w.daemon.url}/git-hooks/meera/pre-commit`, {
      method: "POST",
      headers: { authorization: `Bearer ${s.w.tokens.meera}`, "content-type": "application/json" },
      body: JSON.stringify({ args: [], stdin: "", env: {} }),
    });
    expect(lite.status).toBe(403);
    // A body that is not the schema's, or an unknown hook.
    expect(
      (await s.call("pre-commit", { args: [], stdin: "", env: { GIT_DIR: "/x" } })).status,
    ).toBe(400);
    expect((await s.call("post-merge", { args: [], stdin: "", env: {} })).status).toBe(404);
  });
});
