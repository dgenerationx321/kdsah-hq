import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { SkillFiles } from "@kdsah-hq/core";
import { HqError } from "@kdsah-hq/shared";

/** Limits for a skill folder (ADR 0028 §4): a skill is instructions, not a code base. */
export const MAX_SKILL_FILES = 200;
export const MAX_SKILL_BYTES = 5 * 1024 * 1024;

export interface SkillFile {
  /** POSIX path relative to the skill folder. */
  path: string;
  bytes: Buffer;
}

const sha256 = (data: Buffer | string): string => createHash("sha256").update(data).digest("hex");

/**
 * Every file of a skill folder, sorted by path. Refuses symbolic links (a link could point anywhere on
 * the machine), more than 200 files or more than 5 MB. `.git` is skipped.
 */
export const readSkillFolder = (dir: string): SkillFile[] => {
  const files: SkillFile[] = [];
  let total = 0;
  const walk = (abs: string, rel: string): void => {
    for (const entry of readdirSync(abs, { withFileTypes: true })) {
      if (entry.name === ".git") continue;
      const path = rel === "" ? entry.name : `${rel}/${entry.name}`;
      const full = join(abs, entry.name);
      const stat = lstatSync(full);
      if (stat.isSymbolicLink()) {
        throw new HqError("VALIDATION_FAILED", `The skill contains a symbolic link (${path})`, {
          fix: "Skills are copied, never linked; remove the link from the skill.",
        });
      }
      if (stat.isDirectory()) {
        walk(full, path);
        continue;
      }
      if (!stat.isFile()) continue;
      total += stat.size;
      if (files.length >= MAX_SKILL_FILES || total > MAX_SKILL_BYTES) {
        throw new HqError(
          "VALIDATION_FAILED",
          `The skill is too large (at most ${String(MAX_SKILL_FILES)} files and 5 MB)`,
        );
      }
      if (!isSafeSkillPath(path)) {
        throw new HqError("VALIDATION_FAILED", `The skill has an unsafe file name (${path})`);
      }
      files.push({ path, bytes: readFileSync(full) });
    }
  };
  walk(dir, "");
  assertNoCollisions(files.map((f) => f.path));
  return files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
};

/**
 * The skill's content hash (ADR 0028 §4): SHA-256 over `<sha256 of the file>  <path>\n` lines sorted by
 * POSIX path — the `sha256sum` manifest — so it is the same on every OS.
 */
export const hashSkillFiles = (files: readonly SkillFile[]): string =>
  sha256(
    [...files]
      .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
      .map((f) => `${sha256(f.bytes)}  ${f.path}\n`)
      .join(""),
  );

const SCRIPT_EXTENSIONS =
  /\.(?:sh|bash|zsh|fish|py|pyw|js|mjs|cjs|ts|mts|cts|ps1|psm1|bat|cmd|rb|pl|php)$/iu;

/** Files that can run (listed to the user before install): `scripts/`, script extensions, `#!`. */
export const listScripts = (files: readonly SkillFile[]): string[] =>
  files
    .filter(
      (f) =>
        f.path.startsWith("scripts/") ||
        f.path.includes("/scripts/") ||
        SCRIPT_EXTENSIONS.test(f.path) ||
        f.bytes.subarray(0, 2).toString("latin1") === "#!",
    )
    .map((f) => f.path);

/** Text files as text, others as their hash (for an update's diff). */
export const toSkillFiles = (files: readonly SkillFile[]): SkillFiles => {
  const out: Record<string, string | { sha256: string }> = {};
  for (const f of files) {
    const text = f.bytes.includes(0)
      ? undefined
      : new TextDecoder("utf-8", { fatal: false }).decode(f.bytes);
    out[f.path] =
      text === undefined || text.includes("\uFFFD") ? { sha256: sha256(f.bytes) } : text;
  }
  return out;
};

const WINDOWS_DEVICE = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\..*)?$/iu;

/**
 * Whether a skill's relative POSIX path is safe to write on every OS: plain segments only — no `.`/`..`,
 * no backslash or colon (a Windows separator or alternate data stream), no control characters, no
 * trailing dot or space (Windows aliases), no device names (CON, NUL, COM1…).
 */
export const isSafeSkillPath = (path: string): boolean =>
  path !== "" &&
  path
    .split("/")
    .every(
      (part) =>
        part !== "" &&
        part !== "." &&
        part !== ".." &&
        !Array.from(part).some(
          (c) => c === "\\" || c === ":" || c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127,
        ) &&
        !/[. ]$/u.test(part) &&
        !WINDOWS_DEVICE.test(part),
    );

/** Writes a skill file under `base`, refusing any path that would land outside it. */
export const writeSkillFile = (base: string, file: SkillFile): void => {
  if (!isSafeSkillPath(file.path)) {
    throw new HqError("VALIDATION_FAILED", `The skill has an unsafe file name (${file.path})`);
  }
  const target = resolve(base, ...file.path.split("/"));
  const rel = relative(resolve(base), target);
  if (rel === "" || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new HqError("VALIDATION_FAILED", `The skill file ${file.path} would leave its folder`);
  }
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, file.bytes);
};

/**
 * Refuses two paths that are one file on Windows or macOS (case, Unicode normalization) — the agent
 * would read whichever was written last, not what the user reviewed. Every prefix is compared, so a
 * file and a folder differing only in case are caught too.
 */
export const assertNoCollisions = (paths: readonly string[]): void => {
  const seen = new Map<string, string>();
  for (const path of paths) {
    const parts = path.split("/");
    for (let i = 1; i <= parts.length; i += 1) {
      const prefix = parts.slice(0, i).join("/");
      const key = prefix.normalize("NFC").toLowerCase();
      const other = seen.get(key);
      if (other !== undefined && other !== prefix) {
        throw new HqError(
          "VALIDATION_FAILED",
          `The skill has two files that are one on Windows and macOS (${other} and ${prefix})`,
        );
      }
      seen.set(key, prefix);
    }
  }
};
