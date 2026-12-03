import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { HqEvent, ProjectSettings, SettingsRow } from "@kdsah-hq/shared";
import { currentSettings } from "../http/routes/settings.js";
import type { ProjectRegistry } from "./registry.js";
import type { ProjectRuntime } from "./runtime.js";
import { ensureSettings, readFileSettings } from "./settings.js";

/** Reading the committed files and seeding the settings (ADR 0043). */

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const repo = (files: { project?: string; network?: string }): string => {
  const dir = mkdtempSync(join(tmpdir(), "kdsah-settings-"));
  dirs.push(dir);
  mkdirSync(join(dir, ".kdsah-hq"));
  if (files.project !== undefined)
    writeFileSync(join(dir, ".kdsah-hq", "project.json"), files.project);
  if (files.network !== undefined)
    writeFileSync(join(dir, ".kdsah-hq", "network.yaml"), files.network);
  return dir;
};

const PROJECT = JSON.stringify({
  version: 1,
  id: "shop-7f3a2c",
  name: "Shop",
  defaultBranch: "main",
  limits: { maxParallel: 2, dailyBudgetUsd: 10 },
});

/** A runtime with an empty settings projection that records what is appended. */
const fakeRuntime = () => {
  const appended: HqEvent[] = [];
  let current: SettingsRow | undefined;
  const runtime = {
    engine: { state: () => (current === undefined ? {} : { current }) },
    store: {
      append: (event: HqEvent) => {
        appended.push(event);
        if (event.type === "settings.changed") {
          current = { settings: event.settings, source: event.source, changedAt: "now" };
        }
      },
    },
  } as unknown as ProjectRuntime;
  return { runtime, appended };
};

describe("readFileSettings", () => {
  it("reads project.json and network.yaml (a missing network.yaml is the default preset)", () => {
    const file = readFileSettings(repo({ project: PROJECT }));
    expect("hash" in file && file.settings).toMatchObject({
      limits: { maxParallel: 2, dailyBudgetUsd: 10 },
      network: { preset: "balanced", project: [] },
    });
  });

  it("treats a missing project.json as unreadable, never as defaults", () => {
    expect(readFileSettings(repo({}))).toEqual({ error: ".kdsah-hq/project.json is missing" });
    expect("error" in readFileSettings(join(tmpdir(), "no-such-folder-kdsah"))).toBe(true);
  });

  it("reports a broken network.yaml, or seeds strict from it (fail closed)", () => {
    const dir = repo({ project: PROJECT, network: "preset: [nope\n" });
    expect("error" in readFileSettings(dir)).toBe(true);
    const seed = readFileSettings(dir, { strictNetwork: true });
    expect("hash" in seed && seed.settings.network).toEqual({ preset: "strict", project: [] });
    expect("hash" in seed && seed.settings.limits.dailyBudgetUsd).toBe(10);
  });
});

describe("ensureSettings", () => {
  it("seeds nothing while project.json is missing, and seeds once it is back", () => {
    const dir = repo({});
    const { runtime, appended } = fakeRuntime();
    expect(ensureSettings(runtime, dir)).toBeUndefined();
    expect(ensureSettings(runtime, dir)).toBeUndefined();
    expect(appended).toEqual([]);
    writeFileSync(join(dir, ".kdsah-hq", "project.json"), PROJECT);
    expect(ensureSettings(runtime, dir)?.settings.limits.dailyBudgetUsd).toBe(10);
    expect(appended).toHaveLength(1);
    expect(appended[0]).toMatchObject({ type: "settings.changed", source: "file" });
  });
});

describe("currentSettings", () => {
  it("refuses a change while the project has no settings (never measured from defaults)", () => {
    const registry = { settings: () => undefined } as unknown as ProjectRegistry;
    expect(() => currentSettings(registry, "shop-7f3a2c")).toThrow(/no settings yet/u);
    const settings = { mode: "copilot" } as ProjectSettings;
    const seeded = { settings: () => settings } as unknown as ProjectRegistry;
    expect(currentSettings(seeded, "shop-7f3a2c")).toBe(settings);
  });
});
