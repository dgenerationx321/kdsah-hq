import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { updateMachineSettings } from "@kdsah-hq/daemon";
import { createHarness } from "@kdsah-hq/daemon/testing";
import type { CliIo } from "./io.js";
import { projectLink, runCli } from "./main.js";

/** `kdsah-hq` opens the browser on the project (§1.4 step 2, ADR 0068). */

let h = createHarness();
afterEach(async () => {
  await h.cleanup();
  h = createHarness();
});

const io = () => {
  const out: string[] = [];
  const value: CliIo = {
    out: (t) => out.push(t),
    err: (t) => out.push(t),
    interactive: false,
    ask: () => Promise.resolve(""),
  };
  return { value, out };
};

const repo = (root: string): string => {
  const dir = join(root, "shop");
  mkdirSync(dir, { recursive: true });
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: dir });
  return dir;
};

describe("projectLink", () => {
  it("leads to the setup wizard for the project on a first run, otherwise to the project", () => {
    const app = "http://localhost:7420/#t=tok";
    expect(projectLink(app, "shop-7f3a2c", true)).toBe(
      "http://localhost:7420/setup?project=shop-7f3a2c#t=tok",
    );
    expect(projectLink(app, "shop-7f3a2c", false)).toBe(
      "http://localhost:7420/p/shop-7f3a2c#t=tok",
    );
  });
});

describe("kdsah-hq in a project folder", () => {
  it("opens the setup wizard for that project on a first run, never printing the link", async () => {
    const home = h.home();
    const daemon = await h.daemon(home);
    const opened: string[] = [];
    const t = io();
    const code = await runCli([], {
      io: t.value,
      home,
      cwd: repo(home.root),
      cliVersion: "0.1.0",
      openUrl: (url) => {
        opened.push(url);
        return Promise.resolve(true);
      },
    });
    expect(code).toBe(0);
    expect(opened).toHaveLength(1);
    const link = new URL(opened[0] ?? "");
    expect(link.origin).toBe(`http://localhost:${String(daemon.port)}`);
    expect(link.pathname).toBe("/setup");
    expect(link.searchParams.get("project")).toMatch(/^shop-[0-9a-f]{6}$/u);
    expect(link.hash).toBe(`#t=${daemon.browserToken}`);
    expect(t.out.join("\n")).toMatch(/Opened the setup wizard/u);
    expect(t.out.join("\n")).not.toContain(daemon.browserToken);
  });

  it("prints the link for the user when no browser could be opened", async () => {
    const home = h.home();
    const daemon = await h.daemon(home);
    const t = io();
    const code = await runCli([], {
      io: t.value,
      home,
      cwd: repo(home.root),
      cliVersion: "0.1.0",
      openUrl: () => Promise.resolve(false),
    });
    expect(code).toBe(0);
    expect(t.out.join("\n")).toMatch(/keep it private/u);
    expect(t.out.at(-1)).toContain(`#t=${daemon.browserToken}`);
  });

  it("starts no browser and prints no link when the browser is turned off", async () => {
    const home = h.home();
    const daemon = await h.daemon(home);
    let opened = false;
    const t = io();
    const code = await runCli([], {
      io: t.value,
      home,
      cwd: repo(home.root),
      cliVersion: "0.1.0",
      noBrowser: true,
      openUrl: () => {
        opened = true;
        return Promise.resolve(true);
      },
    });
    expect(code).toBe(0);
    expect(opened).toBe(false);
    expect(t.out.join("\n")).toMatch(/Browser not opened \(KDSAH_HQ_BROWSER=none\)/u);
    expect(t.out.join("\n")).not.toContain(daemon.browserToken);
  });

  it("opens the project itself once the machine has finished setup", async () => {
    const home = h.home();
    const daemon = await h.daemon(home);
    updateMachineSettings(home, { setup: { finishedAt: "2026-12-07T00:00:00.000Z" } });
    const opened: string[] = [];
    const t = io();
    const code = await runCli([], {
      io: t.value,
      home,
      cwd: repo(home.root),
      cliVersion: "0.1.0",
      openUrl: (url) => {
        opened.push(url);
        return Promise.resolve(true);
      },
    });
    expect(code).toBe(0);
    const link = new URL(opened[0] ?? "");
    expect(link.pathname).toMatch(/^\/p\/shop-[0-9a-f]{6}$/u);
    expect(link.search).toBe("");
    expect(link.hash).toBe(`#t=${daemon.browserToken}`);
    expect(t.out.join("\n")).toMatch(/Opened HQ in your browser/u);
  });

  it("still succeeds for a registered project when opening the browser fails", async () => {
    const home = h.home();
    const daemon = await h.daemon(home);
    const t = io();
    const code = await runCli([], {
      io: t.value,
      home,
      cwd: repo(home.root),
      cliVersion: "0.1.0",
      openUrl: () => Promise.reject(new Error("opener crashed")),
    });
    expect(code).toBe(0);
    expect(t.out.join("\n")).toMatch(/Registered project/u);
    expect(t.out.join("\n")).toMatch(/Could not open the browser \(opener crashed\)/u);
    expect(t.out.join("\n")).not.toContain(daemon.browserToken);
  });
});
