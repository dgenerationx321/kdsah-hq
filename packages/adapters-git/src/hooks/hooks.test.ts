import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { GitCommandError, runGit } from "../git/run.js";
import { cloneRemote, createBareRemote } from "../testing/index.js";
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
    await s.git(["add", "-f", ".env"]);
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
});
