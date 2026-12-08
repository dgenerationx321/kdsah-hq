import {
  lstatSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  claudeConfigPath,
  isClaudeFolderTrusted,
  setClaudeFolderTrust,
  trustKey,
} from "./trust.js";

/** OQ-14: HQ marks only its agent's folder as trusted in a copy of Claude Code's config (never the real one). */

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const configFile = (content?: string): string => {
  const dir = mkdtempSync(join(tmpdir(), "kdsah-claude-cfg-"));
  dirs.push(dir);
  const path = join(dir, ".claude.json");
  if (content !== undefined) writeFileSync(path, content, { mode: 0o600 });
  return path;
};
const read = (path: string): Record<string, unknown> =>
  JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;

describe("Claude Code folder trust (OQ-14)", () => {
  it("reads the trust back: lost when another Claude Code session rewrote the file (ADR 0075)", () => {
    const ws = "/home/me/.kdsah-hq/projects/shop/agents/pooja";
    const path = configFile(JSON.stringify({ projects: {} }));
    expect(isClaudeFolderTrusted(path, ws, "linux")).toBe(false);
    setClaudeFolderTrust(path, ws, true, "linux");
    expect(isClaudeFolderTrusted(path, ws, "linux")).toBe(true);
    // Another session writes its own older copy back: the entry is gone.
    writeFileSync(
      path,
      JSON.stringify({ projects: { "/home/me/own": { hasTrustDialogAccepted: true } } }),
    );
    expect(isClaudeFolderTrusted(path, ws, "linux")).toBe(false);
    expect(isClaudeFolderTrusted(configFile(), ws, "linux")).toBe(false);
    // A file HQ cannot read is unknown, never "lost": HQ does not act on a guess.
    expect(isClaudeFolderTrusted(configFile("{ not json"), ws, "linux")).toBeUndefined();
    expect(
      isClaudeFolderTrusted(
        configFile(
          JSON.stringify({
            projects: { [trustKey("D:\\hq\\a", "win32")]: { hasTrustDialogAccepted: true } },
          }),
        ),
        "D:\\hq\\a",
        "win32",
      ),
    ).toBe(true);
  });

  it("adds the folder's trust and keeps everything else in the file", () => {
    const path = configFile(
      JSON.stringify({
        numStartups: 7,
        projects: { "/home/me/own": { hasTrustDialogAccepted: true, history: ["x"] } },
      }),
    );
    setClaudeFolderTrust(path, "/home/me/.kdsah-hq/projects/shop/agents/ravi", true, "linux");
    expect(read(path)).toEqual({
      numStartups: 7,
      projects: {
        "/home/me/own": { hasTrustDialogAccepted: true, history: ["x"] },
        "/home/me/.kdsah-hq/projects/shop/agents/ravi": { hasTrustDialogAccepted: true },
      },
    });
    if (process.platform !== "win32") expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  it("creates the file when there is none, does nothing when already trusted, and removes the entry", () => {
    const path = configFile();
    setClaudeFolderTrust(path, "/w/ravi", true, "linux");
    expect(read(path)).toEqual({ projects: { "/w/ravi": { hasTrustDialogAccepted: true } } });
    const before = readFileSync(path, "utf8");
    setClaudeFolderTrust(path, "/w/ravi", true, "linux");
    expect(readFileSync(path, "utf8")).toBe(before);
    setClaudeFolderTrust(path, "/w/ravi", false, "linux");
    expect(read(path)).toEqual({ projects: {} });
    setClaudeFolderTrust(path, "/w/ravi", false, "linux"); // already gone: fine
  });

  it.skipIf(process.platform === "win32")(
    "keeps a symlinked config a symlink and writes the real file; leaves no temp file",
    () => {
      const real = configFile(JSON.stringify({ projects: {} }));
      const linkDir = mkdtempSync(join(tmpdir(), "kdsah-claude-link-"));
      dirs.push(linkDir);
      const link = join(linkDir, ".claude.json");
      symlinkSync(real, link);
      setClaudeFolderTrust(link, "/w/ravi", true, "linux");
      expect(lstatSync(link).isSymbolicLink()).toBe(true);
      expect(read(real)).toEqual({ projects: { "/w/ravi": { hasTrustDialogAccepted: true } } });
      expect(readdirSync(linkDir)).toEqual([".claude.json"]);
    },
  );

  it("never leaves its temp file next to the user's config", () => {
    const path = configFile(JSON.stringify({ projects: {} }));
    setClaudeFolderTrust(path, "/w/ravi", true, "linux");
    setClaudeFolderTrust(path, "/w/ravi", false, "linux");
    expect(readdirSync(join(path, ".."))).toEqual([".claude.json"]);
  });

  it("never overwrites a file it cannot read", () => {
    const path = configFile("{ not json");
    expect(() => {
      setClaudeFolderTrust(path, "/w/ravi", true, "linux");
    }).toThrow(/could not be read/u);
    expect(readFileSync(path, "utf8")).toBe("{ not json");
  });

  it("finds Claude Code's config and files Windows folders with forward slashes", () => {
    expect(claudeConfigPath({}, "/home/me")).toBe(join("/home/me", ".claude.json"));
    expect(claudeConfigPath({ CLAUDE_CONFIG_DIR: "/cfg" }, "/home/me")).toBe(
      join("/cfg", ".claude.json"),
    );
    expect(trustKey("C:\\Users\\me\\ravi", "win32")).toBe("C:/Users/me/ravi");
    expect(trustKey("/w/ravi", "linux")).toBe("/w/ravi");
  });
});
