import { mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { resolveHome } from "@kdsah-hq/daemon";
import { parseCli } from "../args.js";
import { writeSandboxMode } from "./settings.js";

/** P2-09: `kdsah-hq sandbox <sbx|lite>` (ADR 0037). */

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("sandbox command", () => {
  it("parses sbx and lite, and refuses anything else", () => {
    expect(parseCli(["sandbox", "sbx"])).toEqual({ command: "sandbox", sandboxMode: "sbx" });
    expect(parseCli(["sandbox", "lite"])).toEqual({ command: "sandbox", sandboxMode: "lite" });
    expect(() => parseCli(["sandbox"])).toThrow(/sandbox sbx, or npx kdsah-hq sandbox lite/u);
    expect(() => parseCli(["sandbox", "docker"])).toThrow(/sandbox sbx/u);
  });

  it("writes the mode into settings.json, owner-only, and keeps the file valid", () => {
    const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "kdsah-hq-settings-")));
    dirs.push(dir);
    const home = resolveHome({ KDSAH_HQ_HOME: dir });
    writeSandboxMode(home, "lite");
    writeSandboxMode(home, "sbx");
    const path = join(dir, "settings.json");
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ version: 1, sandboxMode: "sbx" });
    if (process.platform !== "win32") expect(statSync(path).mode & 0o777).toBe(0o600);
  });
});
