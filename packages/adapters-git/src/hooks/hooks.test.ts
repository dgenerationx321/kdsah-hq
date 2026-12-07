import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { GitCommandError, runGit } from "../git/run.js";
import { cloneRemote, createBareRemote, TEST_IDENTITY } from "../testing/index.js";
import { agentIdentity, installGitHooks } from "./install.js";

/** The installed hooks with real git (§1.11, §2.6): what they stop, and the normal task flow. */

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

const identity = agentIdentity({ agentId: "meera", agentName: "Meera", projectId: "shop-7f3a2c" });

const setup = async () => {
  const dir = mkdtempSync(join(tmpdir(), "kdsah-hooks-"));
  dirs.push(dir);
  const bare = await createBareRemote({ dir });
  const clone = await cloneRemote(bare, join(dir, "meera"));
  await installGitHooks({
    workspace: clone,
    config: {
      agentId: "meera",
      authorName: identity.name,
      authorEmail: identity.email,
      defaultBranch: "main",
    },
  });
  const git = (args: string[], env?: Record<string, string>) =>
    runGit(args, { cwd: clone, ...(env === undefined ? {} : { env }) });
  /** stderr of a git command that must fail. */
  const refused = async (args: string[], env?: Record<string, string>): Promise<string> => {
    const error: unknown = await git(args, env).catch((e: unknown) => e);
    if (!(error instanceof GitCommandError)) throw new Error(`git ${args.join(" ")} was allowed`);
    return error.stderr;
  };
  const write = (path: string, content: string) => {
    writeFileSync(join(clone, path), content);
  };
  return { dir, bare, clone, git, refused, write };
};

describe("agent clone git hooks", () => {
  it("lets a normal task commit through, adds the HQ-Task trailer and pushes the task branch", async () => {
    const s = await setup();
    await s.git(["switch", "--quiet", "-c", "meera/M1-T03-login-form"]);
    s.write("login.ts", "export const login = () => true;\n");
    await s.git(["add", "login.ts"]);
    await s.git(["commit", "--quiet", "-m", "Add login"]);
    const message = (await s.git(["log", "-1", "--format=%B"])).stdout;
    expect(message).toContain("HQ-Task: M1-T03");
    expect((await s.git(["log", "-1", "--format=%an <%ae>"])).stdout.trim()).toBe(
      `${identity.name} <${identity.email}>`,
    );
    await s.git(["push", "--quiet", "-u", "origin", "meera/M1-T03-login-form"]);
    // A fast-forward push of a second commit is fine too.
    s.write("login.ts", "export const login = () => false;\n");
    await s.git(["commit", "--quiet", "-am", "Fix login"]);
    await s.git(["push", "--quiet"]);
  });

  it("refuses commits off a task branch, under another author, and with secrets", async () => {
    const s = await setup();
    s.write("a.ts", "1\n");
    await s.git(["add", "a.ts"]);
    expect(await s.refused(["commit", "-m", "on main"])).toMatch(/not a task branch/u);
    await s.git(["switch", "--quiet", "-c", "meera/M1-T03-login"]);
    expect(
      await s.refused(["-c", "user.name=Somebody", "commit", "-m", "as someone else"]),
    ).toMatch(/authored as Meera \(KDSah-HQ\)/u);
    s.write("config.ts", `export const token = "ghp_${"x".repeat(36)}";\n`);
    await s.git(["add", "config.ts"]);
    expect(await s.refused(["commit", "-m", "token"])).toMatch(/GitHub token/u);
    await s.git(["rm", "--cached", "--quiet", "config.ts"]);
    s.write(".env", "DB_PASSWORD=hunter2\n");
    await s.git(["add", ".env"]);
    expect(await s.refused(["commit", "-m", "env"])).toMatch(/\.env holds secrets/u);
  });

  it("refuses pushes to the default branch, force pushes, deletions, tags and foreign branches", async () => {
    const s = await setup();
    await s.git(["switch", "--quiet", "-c", "meera/M1-T03-login"]);
    s.write("a.ts", "1\n");
    await s.git(["add", "a.ts"]);
    await s.git(["commit", "--quiet", "-m", "one"]);
    await s.git(["push", "--quiet", "-u", "origin", "meera/M1-T03-login"]);

    expect(await s.refused(["push", "origin", "HEAD:main"])).toMatch(/default branch/u);
    expect(await s.refused(["push", "origin", "HEAD:ravi/M1-T04-x"])).toMatch(/another agent/u);
    expect(await s.refused(["push", "origin", "--delete", "meera/M1-T03-login"])).toMatch(
      /Deleting/u,
    );
    await s.git(["tag", "v1"]);
    expect(await s.refused(["push", "origin", "v1"])).toMatch(/Only task branches/u);
    // Rewrite history, then try to force it over the pushed branch.
    s.write("a.ts", "2\n");
    await s.git(["commit", "--quiet", "--amend", "-am", "rewritten"]);
    expect(await s.refused(["push", "--force", "origin", "meera/M1-T03-login"])).toMatch(
      /Force-pushing/u,
    );
  });

  it("stays active when the user's global git config points core.hooksPath elsewhere", async () => {
    const s = await setup();
    const global = join(s.dir, "global.gitconfig");
    writeFileSync(
      global,
      `[core]\n\thooksPath = ${join(s.dir, "nowhere").replaceAll("\\", "/")}\n`,
    );
    s.write("a.ts", "1\n");
    await s.git(["add", "a.ts"]);
    expect(await s.refused(["commit", "-m", "on main"], { GIT_CONFIG_GLOBAL: global })).toMatch(
      /not a task branch/u,
    );
  });

  it("refuses everything when its settings file is damaged", async () => {
    const s = await setup();
    writeFileSync(join(s.clone, ".git", "kdsah-hq", "hooks.json"), "{ nope");
    await s.git(["switch", "--quiet", "-c", "meera/M1-T03-login"]);
    s.write("a.ts", "1\n");
    await s.git(["add", "a.ts"]);
    expect(await s.refused(["commit", "-m", "x"])).toMatch(/missing or damaged/u);
    expect(readFileSync(join(s.clone, ".git", "hooks", "pre-push"), "utf8")).toContain(
      "Written by KDSah-HQ",
    );
  });
  it("puts the HQ-Task trailer after a merge commit's message, not on its subject", async () => {
    const s = await setup();
    await s.git(["switch", "--quiet", "-c", "meera/M1-T03-login"]);
    s.write("a.ts", "1\n");
    await s.git(["add", "a.ts"]);
    await s.git(["commit", "--quiet", "-m", "one"]);
    // Upstream moves on (another clone, without HQ's hooks), then the agent merges it in.
    const other = await cloneRemote(s.bare, join(s.dir, "other"));
    writeFileSync(join(other, "b.ts"), "2\n");
    await runGit(["add", "b.ts"], { cwd: other });
    await runGit([...TEST_IDENTITY, "commit", "--quiet", "-m", "upstream"], { cwd: other });
    await runGit(["push", "--quiet", "origin", "main"], { cwd: other });
    await s.git(["fetch", "--quiet", "origin"]);
    await s.git(["merge", "--no-edit", "--quiet", "origin/main"]);
    expect((await s.git(["log", "-1", "--format=%s"])).stdout.trim()).not.toContain("HQ-Task");
    expect(
      (await s.git(["log", "-1", "--format=%(trailers:key=HQ-Task,valueonly)"])).stdout.trim(),
    ).toBe("M1-T03");
    // The upstream commit (by someone else) is already on the remote: the push is allowed.
    await s.git(["push", "--quiet", "-u", "origin", "meera/M1-T03-login"]);
  });

  it("re-checks every pushed commit: a cherry-picked foreign commit with a token cannot be pushed", async () => {
    const s = await setup();
    // A commit made outside the hooks (another author, a token, no trailer) on a local side branch.
    await s.git(["switch", "--quiet", "-c", "side"]);
    s.write("leak.ts", `export const t = "ghp_${"y".repeat(36)}";\n`);
    await s.git(["add", "leak.ts"]);
    await s.git([...TEST_IDENTITY, "commit", "--quiet", "--no-verify", "-m", "leak"]);
    const leak = (await s.git(["rev-parse", "HEAD"])).stdout.trim();
    await s.git(["switch", "--quiet", "-c", "meera/M1-T03-login", "main"]);
    await s.git(["cherry-pick", leak]); // cherry-pick runs no pre-commit / commit-msg hook
    const stderr = await s.refused(["push", "origin", "meera/M1-T03-login"]);
    expect(stderr).toMatch(/authored by Test/u);
    expect(stderr).toMatch(/no "HQ-Task: M1-T03" trailer/u);
    expect(stderr).toMatch(/GitHub token/u);
  });

  it("finds a token on an added line that starts with ++, and honours the allow marker", async () => {
    const s = await setup();
    await s.git(["switch", "--quiet", "-c", "meera/M1-T03-login"]);
    s.write("notes.txt", `++ghp_${"z".repeat(36)}\n`);
    await s.git(["add", "notes.txt"]);
    expect(await s.refused(["commit", "-m", "x"])).toMatch(/GitHub token/u);
    s.write("notes.txt", `fake = "ghp_${"z".repeat(36)}" # kdsah-hq:allow-secret test data\n`);
    await s.git(["add", "notes.txt"]);
    await s.git(["commit", "--quiet", "-m", "test data"]);
  });

  it("refuses another author given with --author", async () => {
    const s = await setup();
    await s.git(["switch", "--quiet", "-c", "meera/M1-T03-login"]);
    s.write("a.ts", "1\n");
    await s.git(["add", "a.ts"]);
    expect(await s.refused(["commit", "--author", "Evil <e@x.example>", "-m", "x"])).toMatch(
      /authored as/u,
    );
  });

  it("works in a linked worktree", async () => {
    const s = await setup();
    const tree = join(s.dir, "wt");
    await s.git(["worktree", "add", "--quiet", "-b", "meera/M1-T04-other", tree, "main"]);
    writeFileSync(join(tree, "c.ts"), "3\n");
    await runGit(["add", "c.ts"], { cwd: tree });
    await runGit(["commit", "--quiet", "-m", "in a worktree"], { cwd: tree });
    expect(
      (
        await runGit(["log", "-1", "--format=%(trailers:key=HQ-Task,valueonly)"], { cwd: tree })
      ).stdout.trim(),
    ).toBe("M1-T04");
  });
});

describe("git hooks of an agent in an sbx VM (ADR 0072)", () => {
  it("writes shims that run the VM client with VM paths, and points core.hooksPath at the VM's folder", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kdsah-hooks-vm-"));
    dirs.push(dir);
    const bare = await createBareRemote({ dir });
    const clone = await cloneRemote(bare, join(dir, "zoya"));
    await installGitHooks({
      workspace: clone,
      config: {
        agentId: "zoya",
        authorName: "Zoya (KDSah-HQ)",
        authorEmail: "zoya+shop@kdsah-hq.invalid",
        defaultBranch: "main",
      },
      vm: {
        hqUrl: "http://host.docker.internal:7420",
        agentId: "zoya",
        tokenFile: "/d/hq/agents/zoya/.git/kdsah-hq/agent.json",
        script: "/d/hq/agents/zoya/.git/kdsah-hq/bin/git-hook.py",
        hooksPath: "/d/hq/agents/zoya/.git/hooks",
      },
    });
    const shim = readFileSync(join(clone, ".git", "hooks", "pre-push"), "utf8");
    expect(shim).toContain(
      "exec python3 -I '/d/hq/agents/zoya/.git/kdsah-hq/bin/git-hook.py' 'http://host.docker.internal:7420' 'zoya' '/d/hq/agents/zoya/.git/kdsah-hq/agent.json' pre-push \"$@\"",
    );
    const hooksPath = await runGit(["config", "--local", "core.hooksPath"], { cwd: clone });
    expect(hooksPath.stdout.trim()).toBe("/d/hq/agents/zoya/.git/hooks");
  });
});
