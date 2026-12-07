import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

/**
 * Real processes on every CI OS: the built CLI starts a detached daemon, registers a folder, lists,
 * pauses, resumes and stops it (§1.4, §1.17). Needs `pnpm build` (CI's typecheck step builds dist).
 */
const repoRoot = resolve(import.meta.dirname, "../..");
const CLI = join(repoRoot, "packages/cli/dist/bin.js");
if (!existsSync(CLI)) throw new Error(`Build first: ${CLI} is missing (run pnpm build)`);

const base = realpathSync.native(mkdtempSync(join(tmpdir(), "kdsah-hq-cli-")));
const homes: string[] = [];

interface Run {
  code: number;
  out: string;
  err: string;
}

const run = (home: string, cwd: string, args: string[]): Promise<Run> =>
  new Promise((done) => {
    execFile(
      process.execPath,
      [CLI, ...args],
      {
        cwd,
        env: {
          ...process.env,
          KDSAH_HQ_HOME: home,
          KDSAH_HQ_KEYCHAIN_CHECK: "skip",
          KDSAH_HQ_BROWSER: "none",
          // Never the developer's real Claude Code config (OQ-14 writes folder trust there).
          CLAUDE_CONFIG_DIR: join(home, "claude-config"),
        },
        timeout: 60_000,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        const code = error === null ? 0 : typeof error.code === "number" ? error.code : 1;
        done({ code, out: stdout, err: stderr });
      },
    );
  });

const git = (cwd: string, args: string[]): Promise<void> =>
  new Promise((done, fail) => {
    execFile("git", args, { cwd }, (error) => {
      if (error === null) done();
      else fail(new Error(error.message));
    });
  });

const repo = async (name: string, remote?: string): Promise<string> => {
  const dir = join(base, "repos", name);
  mkdirSync(dir, { recursive: true });
  await git(dir, ["init", "-q", "-b", "main"]);
  await git(dir, [
    "-c",
    "user.name=t",
    "-c",
    "user.email=t@example.com",
    "commit",
    "-q",
    "--allow-empty",
    "-m",
    "init",
  ]);
  if (remote !== undefined) await git(dir, ["remote", "add", "origin", remote]);
  return dir;
};

const home = (name: string): string => {
  const dir = join(base, "homes", name);
  homes.push(dir);
  return dir;
};

afterAll(async () => {
  // Never leave detached daemons behind on CI machines.
  for (const dir of homes) await run(dir, base, ["stop"]);
  // Windows keeps a folder locked for a moment after the process using it (a stopped daemon) exits.
  try {
    rmSync(base, { recursive: true, force: true, maxRetries: 30, retryDelay: 500 });
  } catch (error) {
    // A leftover temp folder is not a test failure; the OS cleans its temp folder.
    console.warn(`could not remove ${base}: ${String(error)}`);
  }
});

describe("kdsah-hq CLI (real processes)", () => {
  it("starts a detached daemon, registers the folder, and reuses both on the next run", async () => {
    const h = home("main");
    const dir = await repo("shop");
    const first = await run(h, dir, ["--port", "0"]);
    expect(first.err).toBe("");
    expect(first.code).toBe(0);
    expect(first.out).toMatch(/Registered project shop-[0-9a-f]{6} \(shop\)/);
    expect(first.out).toMatch(/Started daemon: http:\/\/127\.0\.0\.1:\d+/);
    const id = /project (shop-[0-9a-f]{6})/.exec(first.out)?.[1];
    const daemon = JSON.parse(readFileSync(join(h, "daemon.json"), "utf8")) as { pid: number };

    const second = await run(h, dir, []);
    expect(second.code).toBe(0);
    expect(second.out).toContain(`Opened project ${String(id)}`);
    expect(JSON.parse(readFileSync(join(h, "daemon.json"), "utf8"))).toMatchObject({
      pid: daemon.pid,
    });

    const list = await run(h, dir, ["list"]);
    expect(list.out).toMatch(new RegExp(`${String(id)}\\s+active\\s+shop`));

    expect((await run(h, dir, ["pause", "shop"])).out).toContain("is now paused");
    expect((await run(h, dir, ["resume", String(id)])).out).toContain("is now active");

    const stop = await run(h, dir, ["stop"]);
    expect(stop.out).toContain("Daemon stopped.");
    expect(existsSync(join(h, "daemon.json"))).toBe(false);
    expect((await run(h, dir, ["stop"])).out).toContain("No KDSah-HQ daemon is running");
    expect((await run(h, dir, ["list"])).out).toContain("No KDSah-HQ daemon is running");
  }, 120_000);

  it("asks for --existing or --new when a second folder has the same remote (no terminal)", async () => {
    const h = home("conflict");
    const remote = "https://github.com/kumar/blog.git";
    expect((await run(h, await repo("blog", remote), ["--port", "0"])).code).toBe(0);
    const copy = await repo("blog-copy", remote);
    const conflict = await run(h, copy, []);
    expect(conflict.code).toBe(1);
    expect(conflict.err).toMatch(/already uses this remote/);
    expect(conflict.err).toMatch(/Fix: .*--existing.*--new/);
    expect((await run(h, copy, ["--new"])).out).toMatch(/Registered project blog-copy-/);
  }, 120_000);

  it("reports a taken port with the daemon's own fix", async () => {
    const blocker = createServer();
    await new Promise<void>((done) => blocker.listen(0, "127.0.0.1", done));
    const address = blocker.address();
    if (address === null || typeof address === "string") throw new Error("no port");
    try {
      const result = await run(home("busy"), await repo("busy"), ["--port", String(address.port)]);
      expect(result.code).toBe(1);
      expect(result.err).toMatch(/already used by another program/);
      expect(result.err).toMatch(/Fix: .*--port/);
    } finally {
      await new Promise<void>((done) =>
        blocker.close(() => {
          done();
        }),
      );
    }
  }, 120_000);

  it("rejects bad usage with exit code 2 and prints the usage", async () => {
    const result = await run(home("usage"), base, ["frobnicate"]);
    expect(result.code).toBe(2);
    expect(result.err).toMatch(/Unknown command: frobnicate/);
    expect(result.err).toMatch(/Usage: npx kdsah-hq/);
  });

  it("doctor prints every check, with a fix for anything missing", async () => {
    const result = await run(home("doctor"), base, ["doctor"]);
    expect([0, 1]).toContain(result.code);
    expect(result.out).toMatch(/Suggested maximum agents at once: \d+/);
    expect(result.out).toMatch(/\[(ok|MISSING|TOO OLD)\] git/);
    if (result.code === 1) expect(result.out).toMatch(/Fix: /);
  });
});

describe("kdsah-hq CLI (review of PR #9)", () => {
  it("two simultaneous first runs both succeed and share one daemon", async () => {
    const h = home("race");
    const [a, b] = await Promise.all([
      run(h, await repo("race-a"), ["--port", "0"]),
      run(h, await repo("race-b"), ["--port", "0"]),
    ]);
    expect([a.code, b.code]).toEqual([0, 0]);
    const list = await run(h, base, ["list"]);
    expect(list.out).toMatch(/race-a/);
    expect(list.out).toMatch(/race-b/);
  }, 120_000);

  it("the started daemon writes stderr to a log file under the home, not to the CLI", async () => {
    const h = home("stderr");
    expect((await run(h, await repo("quiet"), ["--port", "0"])).code).toBe(0);
    expect(existsSync(join(h, "logs", "daemon-stderr.log"))).toBe(true);
  }, 120_000);
});
