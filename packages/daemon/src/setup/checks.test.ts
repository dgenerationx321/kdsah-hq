import { describe, expect, it } from "vitest";
import { createHarness } from "../testing/harness.js";
import { runSetupChecks, suggestedMaxAgents, type CheckEnv } from "./checks.js";
import type { Exec } from "./exec.js";

/** A fake machine: `installed` maps a program to its `--version` output. */
const env = (
  platform: NodeJS.Platform,
  installed: Record<string, string>,
  nodeVersion = "22.12.0",
): CheckEnv => {
  const exec: Exec = (command) =>
    Promise.resolve(
      command in installed
        ? { ok: true, stdout: installed[command] ?? "" }
        : { ok: false, stdout: "" },
    );
  return { platform, release: "1.0", totalMemBytes: 16 * 1024 ** 3, cpus: 8, nodeVersion, exec };
};

const everything = {
  git: "git version 2.47.1",
  gh: "gh version 2.63.0 (2024-11-27)",
  tmux: "tmux 3.5a",
  sbx: "sbx 0.4.0",
};

describe("suggested maximum agents (OQ-9)", () => {
  it.each([
    [8, 16, 6],
    [8, 32, 7],
    [4, 8, 2],
    [2, 4, 1],
    [1, 2, 1],
    [16, 12, 4],
  ])("%d CPUs, %d GB → %d", (cpus, ram, expected) => {
    expect(suggestedMaxAgents(cpus, ram)).toBe(expected);
  });
});

describe("setup checks", () => {
  it("pass on a fully set up Mac, with versions", async () => {
    const report = await runSetupChecks(env("darwin", everything));
    expect(report.ok).toBe(true);
    expect(report.machine).toMatchObject({
      os: "macos",
      ramGb: 16,
      cpus: 8,
      suggestedMaxAgents: 6,
    });
    expect(report.checks.find((c) => c.id === "git")).toMatchObject({
      status: "ok",
      version: "2.47.1",
    });
    expect(report.checks.every((c) => c.fix === undefined)).toBe(true);
  });

  it("git older than 2.31 is outdated (HQ's own clone reads config from the environment)", async () => {
    const report = await runSetupChecks(env("linux", { ...everything, git: "git version 2.30.2" }));
    expect(report.checks.find((c) => c.id === "git")).toMatchObject({ status: "outdated" });
    expect(report.ok).toBe(false);
  });

  it("give each missing tool the install command for this OS", async () => {
    const linux = await runSetupChecks(env("linux", {}));
    expect(linux.ok).toBe(false);
    expect(linux.checks.find((c) => c.id === "git")?.fix).toBe("sudo apt install -y git");
    expect(linux.checks.find((c) => c.id === "tmux")?.fix).toBe("sudo apt install -y tmux");
    const windows = await runSetupChecks(env("win32", {}));
    expect(windows.checks.find((c) => c.id === "git")?.fix).toBe("winget install --id Git.Git -e");
    expect(windows.checks.find((c) => c.id === "gh-or-glab")?.fix).toMatch(
      /winget install --id GitHub.cli/,
    );
    const mac = await runSetupChecks(env("darwin", {}));
    expect(mac.checks.find((c) => c.id === "sbx")?.fix).toMatch(/brew install docker\/tap\/sbx/);
  });

  it("skip tmux on Windows and do not require it", async () => {
    const report = await runSetupChecks(env("win32", { git: everything.git, gh: everything.gh }));
    expect(report.checks.find((c) => c.id === "tmux")).toMatchObject({
      status: "skipped",
      required: false,
    });
    expect(report.ok).toBe(true);
  });

  it("accept glab when gh is absent", async () => {
    const report = await runSetupChecks(
      env("linux", { git: everything.git, glab: "glab version 1.50.0", tmux: everything.tmux }),
    );
    expect(report.checks.find((c) => c.id === "gh-or-glab")).toMatchObject({
      status: "ok",
      version: "1.50.0",
    });
  });

  it("flag an old Node as outdated, and treat sbx as optional", async () => {
    const report = await runSetupChecks(
      env("linux", { git: "git version 2.40.0", gh: "gh 2.0.0", tmux: "tmux 3.3" }, "20.11.0"),
    );
    expect(report.checks.find((c) => c.id === "node")).toMatchObject({
      status: "outdated",
      required: true,
    });
    expect(report.checks.find((c) => c.id === "sbx")).toMatchObject({
      status: "missing",
      required: false,
    });
    expect(report.ok).toBe(false);
  });

  it("need tmux 3.2 or newer, and no longer require gh or glab (HQ uses their APIs)", async () => {
    const report = await runSetupChecks(env("linux", { git: everything.git, tmux: "tmux 3.1c" }));
    expect(report.checks.find((c) => c.id === "tmux")).toMatchObject({
      status: "outdated",
      version: "3.1",
      required: true,
    });
    expect(report.checks.find((c) => c.id === "gh-or-glab")).toMatchObject({
      status: "missing",
      required: false,
    });
    expect(report.ok).toBe(false);
    const fine = await runSetupChecks(env("linux", { git: everything.git, tmux: "tmux 3.2a" }));
    expect(fine.ok).toBe(true);
  });

  it("check the OS keychain and pass on its plain reason and fix", async () => {
    const locked = {
      ...env("linux", everything),
      keychain: () =>
        Promise.resolve({
          message: "The OS keychain did not answer (it may be locked or waiting for a prompt)",
          fix: "Install and unlock a Secret Service keyring",
        }),
    };
    const report = await runSetupChecks(locked);
    expect(report.checks.find((c) => c.id === "keychain")).toMatchObject({
      status: "missing",
      required: true,
      fix: "Install and unlock a Secret Service keyring",
    });
    expect(report.ok).toBe(false);
    const ready = await runSetupChecks({
      ...env("linux", everything),
      keychain: () => Promise.resolve(undefined),
    });
    expect(ready.checks.find((c) => c.id === "keychain")?.status).toBe("ok");
    expect(ready.ok).toBe(true);
  });

  it("explain every tool in one plain sentence", async () => {
    const report = await runSetupChecks(env("darwin", {}));
    for (const check of report.checks) expect(check.explain).toMatch(/^[A-Z].+\.$/);
  });
});

describe("GET /api/setup/checks", () => {
  it("needs a token and returns the report", async () => {
    const h = createHarness();
    try {
      // A fake machine: the route is under test here, not the CI runner's installed tools.
      const daemon = await h.daemon(h.home(), { checkEnv: () => env("linux", everything) });
      expect((await fetch(`${daemon.url}/api/setup/checks`)).status).toBe(401);
      const report = (await (await h.api(daemon, "/api/setup/checks")).json()) as {
        checks: unknown[];
        machine: object;
      };
      expect(report.checks).toHaveLength(6);
      expect(report.machine).toHaveProperty("suggestedMaxAgents");
    } finally {
      await h.cleanup();
    }
  });
});
