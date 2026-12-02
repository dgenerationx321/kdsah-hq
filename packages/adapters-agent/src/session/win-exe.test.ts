import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { resolveWindowsExecutable } from "./win-exe.js";

/** Found in the first real-account run: ConPTY cannot find `claude` when the file is `claude.exe`. */

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const folder = (files: string[]): string => {
  const dir = mkdtempSync(join(tmpdir(), "kdsah-winexe-"));
  dirs.push(dir);
  for (const file of files) writeFileSync(join(dir, file), "");
  return dir;
};

describe("Windows program lookup for node-pty", () => {
  it("finds a bare name as .exe (or .com) along PATH, in PATH order", () => {
    const empty = folder([]);
    const bin = folder(["claude.exe", "claude"]); // a bash script without extension sits next to it
    const later = folder(["claude.exe"]);
    expect(resolveWindowsExecutable("claude", { PATH: `${empty};${bin};${later}` })).toBe(
      join(bin, "claude.exe"),
    );
    expect(resolveWindowsExecutable("tool", { Path: folder(["tool.com"]) })).toMatch(/tool\.com$/u);
    expect(resolveWindowsExecutable("claude.exe", { PATH: bin })).toBe(join(bin, "claude.exe"));
  });

  it("never looks in a relative PATH entry (the current folder), and accepts a quoted entry", () => {
    const bin = folder(["claude.exe"]);
    expect(resolveWindowsExecutable("claude", { PATH: `.;bin;node_modules\\.bin;"${bin}"` })).toBe(
      join(bin, "claude.exe"),
    );
    expect(() => resolveWindowsExecutable("claude", { PATH: ".;bin" })).toThrow(/not found/u);
  });

  it("takes a path as given", () => {
    expect(resolveWindowsExecutable("C:\\Program Files\\nodejs\\node.exe", {})).toBe(
      "C:\\Program Files\\nodejs\\node.exe",
    );
  });

  it("explains an npm .cmd shim and a missing program in plain words", () => {
    const shim = folder(["codex.cmd"]);
    expect(() => resolveWindowsExecutable("codex", { PATH: shim })).toThrow(/only as a script/u);
    expect(() => resolveWindowsExecutable("claude", { PATH: folder([]) })).toThrow(
      /not found on PATH/u,
    );
  });

  it("ignores a folder that happens to be named like the program", () => {
    const dir = folder([]);
    mkdirSync(join(dir, "claude.exe"));
    expect(() => resolveWindowsExecutable("claude", { PATH: dir })).toThrow(/not found/u);
  });
});
