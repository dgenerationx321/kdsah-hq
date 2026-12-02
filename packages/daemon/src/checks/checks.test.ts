import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runGit } from "@kdsah-hq/adapters-git";
import { cloneRemote, commitFile, createBareRemote } from "@kdsah-hq/adapters-git/testing";
import type { PullRequest } from "@kdsah-hq/shared";
import { prepareChecksClone } from "./clone.js";
import { checkCommands } from "./commands.js";
import { checksEnv, runCommand } from "./exec.js";
import { createChecksRunner } from "./runner.js";

/** P2-10: HQ's checks runner (§2.5, ADR 0029). */

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
});

const temp = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "kdsah-checks-"));
  dirs.push(dir);
  return dir;
};

const node = (code: string): string => `node -e "${code}"`;
/** A path usable inside a single-quoted JS string on every OS. */
const slash = (path: string): string => path.replaceAll("\\", "/");

const head = async (repo: string): Promise<string> =>
  (await runGit(["rev-parse", "HEAD"], { cwd: repo })).stdout.trim();

/** An author's workspace with files committed; returns it and its head. */
const authorWith = async (files: Record<string, string>) => {
  const dir = temp();
  const bare = await createBareRemote({ dir });
  const workspace = await cloneRemote(bare, join(dir, "author"));
  for (const [path, text] of Object.entries(files)) await commitFile(workspace, path, text);
  return { workspace, sha: await head(workspace) };
};

const pr = (headSha: string): PullRequest => ({
  number: 7,
  branch: "meera/M1-T01-x",
  title: "[M1-T01] x",
  state: "open",
  headSha,
  updatedAt: "2026-12-03T10:00:00Z",
});

describe("one check command", () => {
  it("returns the exit code and the end of the output", async () => {
    const ok = await runCommand(node("console.log('hello')"), {
      cwd: temp(),
      timeoutMs: 30_000,
      maxOutput: 1024,
    });
    expect(ok).toMatchObject({ exitCode: 0, timedOut: false });
    expect(ok.output).toContain("hello");
    const long = await runCommand(
      node("console.log('x'.repeat(5000)); console.error('last words'); process.exit(3)"),
      {
        cwd: temp(),
        timeoutMs: 30_000,
        maxOutput: 100,
      },
    );
    expect(long.exitCode).toBe(3);
    expect(long.output.length).toBeLessThanOrEqual(100);
    expect(long.output).toContain("last words");
  });

  it("never waits for a process it left running in the background", async () => {
    const started = Date.now();
    const result = await runCommand(
      node(
        "require('child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { stdio: 'inherit', detached: true, cwd: require('os').tmpdir() }).unref(); console.log('parent done')",
      ),
      { cwd: temp(), timeoutMs: 60_000, maxOutput: 1024 },
    );
    expect(result.exitCode).toBe(0);
    expect(result.output).toContain("parent done");
    expect(Date.now() - started).toBeLessThan(15_000);
  });

  it("is stopped with everything it started when it runs too long", async () => {
    const started = Date.now();
    const result = await runCommand(node("setInterval(() => {}, 1000)"), {
      cwd: temp(),
      timeoutMs: 500,
      maxOutput: 1024,
    });
    expect(result.timedOut).toBe(true);
    expect(Date.now() - started).toBeLessThan(15_000);
  });

  it("gets the OS basics and CI=1, never HQ's or anyone's secrets", () => {
    const env = checksEnv({
      PATH: "/bin",
      HOME: "/home/x",
      HQ_AGENT_TOKEN: "secret",
      KDSAH_HQ_HOME: "/x",
      GITHUB_TOKEN: "ghp_secret",
      AWS_SECRET_ACCESS_KEY: "s",
    });
    expect(env).toEqual({ CI: "1", FORCE_COLOR: "0", PATH: "/bin", HOME: "/home/x" });
  });
});

describe("which commands run (ADR 0029 §2)", () => {
  it("prefers project.json per check, detects package.json scripts, installs first", () => {
    const clone = temp();
    writeFileSync(
      join(clone, "package.json"),
      JSON.stringify({ scripts: { lint: "eslint .", test: "vitest", dev: "vite" } }),
    );
    writeFileSync(join(clone, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
    expect(checkCommands({ checks: { test: "pnpm test:unit" } }, clone)).toEqual([
      { name: "install", command: "pnpm install --frozen-lockfile", from: "package.json" },
      { name: "lint", command: "pnpm run lint", from: "package.json" },
      { name: "test", command: "pnpm test:unit", from: "project.json" },
    ]);
  });

  it("uses each package manager's frozen install; nothing configured runs nothing", () => {
    const yarn = temp();
    writeFileSync(join(yarn, "package.json"), JSON.stringify({ scripts: { build: "tsc" } }));
    writeFileSync(join(yarn, "yarn.lock"), "__metadata:\n  version: 8\n");
    expect(checkCommands(undefined, yarn).map((c) => c.command)).toEqual([
      "yarn install --immutable",
      "yarn run build",
    ]);
    const npm = temp();
    writeFileSync(join(npm, "package.json"), JSON.stringify({ scripts: { test: "jest" } }));
    writeFileSync(join(npm, "package-lock.json"), "{}");
    expect(checkCommands(undefined, npm).map((c) => c.command)).toEqual(["npm ci", "npm run test"]);
    expect(checkCommands(undefined, temp())).toEqual([]);
    expect(checkCommands({ checks: { test: "go test ./..." } }, temp())).toEqual([
      { name: "test", command: "go test ./...", from: "project.json" },
    ]);
  });
});

describe("the checks clone (ADR 0029 §1)", () => {
  it("checks out exactly the PR head from the author's workspace and cleans old files", async () => {
    const { workspace, sha } = await authorWith({ "a.txt": "one" });
    const dir = join(temp(), "checks");
    await prepareChecksClone({ dir, source: workspace, headSha: sha });
    expect(await head(dir)).toBe(sha);
    writeFileSync(join(dir, "leftover.txt"), "from a previous run");
    await commitFile(workspace, "b.txt", "two");
    const next = await head(workspace);
    await prepareChecksClone({ dir, source: workspace, headSha: next });
    expect(await head(dir)).toBe(next);
    expect(existsSync(join(dir, "leftover.txt"))).toBe(false);
    expect(existsSync(join(dir, "b.txt"))).toBe(true);
  });

  it("refuses a head the author does not have, and a workspace that is gone", async () => {
    const { workspace } = await authorWith({ "a.txt": "one" });
    const dir = join(temp(), "checks");
    await expect(
      prepareChecksClone({ dir, source: workspace, headSha: "f".repeat(40) }),
    ).rejects.toThrow(/does not have the PR head/u);
    await expect(
      prepareChecksClone({ dir, source: join(temp(), "gone"), headSha: "f".repeat(40) }),
    ).rejects.toThrow(/workspace is gone/u);
  });
});

describe("a checks run (§2.5)", () => {
  const runner = (
    workspace: string,
    checks: Record<string, string>,
    sandboxMode: "lite" | "sbx" = "lite",
  ) =>
    createChecksRunner({
      cloneDir: join(temp(), "checks"),
      authorOf: () => ({ workspace, sandboxMode }),
      config: () => ({ checks }),
    });

  it("passes when every check passes", async () => {
    const { workspace, sha } = await authorWith({ "a.txt": "one" });
    const marker = join(temp(), "build-ran");
    const result = await runner(workspace, {
      lint: node("process.exit(0)"),
      test: node("process.exit(0)"),
      build: node(`require('fs').writeFileSync('${slash(marker)}', 'x')`),
    }).runChecks(pr(sha));
    expect(result).toEqual({ ok: true, report: { verdict: "pass", findings: [] } });
    expect(existsSync(marker)).toBe(true); // the commands really run (the other tests rely on it)
  });

  it("stops at the first failure and quotes the end of its output", async () => {
    const { workspace, sha } = await authorWith({ "a.txt": "one" });
    const marker = join(temp(), "build-ran");
    const result = await runner(workspace, {
      lint: node("console.error('src/a.ts:3 no-unused-vars'); process.exit(1)"),
      build: node(`require('fs').writeFileSync('${slash(marker)}', 'x')`),
    }).runChecks(pr(sha));
    expect(result.ok).toBe(false);
    expect(result.report.findings[0]?.message).toMatch(
      /^lint \(`.*`\) failed with exit code 1\.\n\n.*no-unused-vars/su,
    );
    expect(existsSync(marker)).toBe(false);
  });

  it("never runs an sbx author's PR on the host; says when nothing is configured", async () => {
    const { workspace, sha } = await authorWith({ "a.txt": "one" });
    const marker = join(temp(), "ran");
    const sbx = await runner(
      workspace,
      { test: node(`require('fs').writeFileSync('${slash(marker)}', 'x')`) },
      "sbx",
    ).runChecks(pr(sha));
    expect(sbx.ok).toBe(true);
    expect(sbx.report.findings[0]?.message).toMatch(/OQ-21/u);
    expect(existsSync(marker)).toBe(false);
    const none = await runner(workspace, {}).runChecks(pr(sha));
    expect(none.ok).toBe(true);
    expect(none.report.findings[0]?.message).toMatch(/No checks are configured/u);
  });

  it("reports HQ's own trouble as an error, never as a red PR", async () => {
    const { workspace } = await authorWith({ "a.txt": "one" });
    const result = await runner(workspace, { test: node("0") }).runChecks(pr("e".repeat(40)));
    expect(result.error).toMatch(/does not have the PR head/u);
    expect(result.report.findings).toEqual([]);
    const orphan = await createChecksRunner({
      cloneDir: join(temp(), "checks"),
      authorOf: () => undefined,
      config: () => ({ checks: {} }),
    }).runChecks(pr("e".repeat(40)));
    expect(orphan.error).toMatch(/no author agent/u);
  });

  it("stops a run when asked (a newer push, HQ stopping)", async () => {
    const { workspace, sha } = await authorWith({ "a.txt": "one" });
    const checks = runner(workspace, { test: node("setInterval(() => {}, 1000)") });
    const controller = new AbortController();
    const started = Date.now();
    const run = checks.runChecks(pr(sha), controller.signal);
    setTimeout(() => {
      controller.abort();
    }, 1_500);
    const result = await run;
    expect(result.error).toMatch(/stopped before it finished/u);
    expect(Date.now() - started).toBeLessThan(20_000);
    const closing = checks.runChecks(pr(sha));
    setTimeout(() => checks.close?.(), 1_500);
    expect((await closing).error).toMatch(/stopped before it finished/u);
  });

  it("never trusts dependencies a failed run or a PR without a lockfile left behind", async () => {
    const { workspace, sha } = await authorWith({ "a.txt": "one" });
    const cloneDir = join(temp(), "checks");
    const checks = createChecksRunner({
      cloneDir,
      authorOf: () => ({ workspace, sandboxMode: "lite" }),
      config: () => ({ checks: { lint: node("process.exit(1)") } }),
    });
    await checks.runChecks(pr(sha));
    writeFileSync(join(cloneDir, "node_modules-marker"), "x");
    mkdirSync(join(cloneDir, "node_modules"), { recursive: true });
    writeFileSync(join(cloneDir, "node_modules", "tampered.js"), "x");
    await checks.runChecks(pr(sha));
    expect(existsSync(join(cloneDir, "node_modules", "tampered.js"))).toBe(false);
    expect(existsSync(join(cloneDir, "node_modules-marker"))).toBe(false);
  });
});
