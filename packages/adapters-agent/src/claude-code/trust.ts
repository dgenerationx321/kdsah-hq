import { randomBytes } from "node:crypto";
import { readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { HqError } from "@kdsah-hq/shared";

/** Claude Code's own config file: `$CLAUDE_CONFIG_DIR/.claude.json`, else `~/.claude.json`. */
export const claudeConfigPath = (
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): string =>
  env.CLAUDE_CONFIG_DIR === undefined || env.CLAUDE_CONFIG_DIR === ""
    ? join(home, ".claude.json")
    : join(env.CLAUDE_CONFIG_DIR, ".claude.json");

/** Claude Code files a folder under its absolute path, with forward slashes on Windows. */
export const trustKey = (dir: string, platform: NodeJS.Platform = process.platform): string =>
  platform === "win32" ? dir.replaceAll("\\", "/") : dir;

/** The file as it is now (`undefined`: none yet). */
const readText = (path: string): string | undefined => {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
};

const parseConfig = (text: string | undefined): Record<string, unknown> => {
  if (text === undefined) return {};
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (cause) {
    // Never overwrite a file HQ cannot read: it is the user's own Claude Code configuration.
    throw new HqError("CONFLICT", "Claude Code's settings file (.claude.json) could not be read", {
      cause,
      fix: "Open the agent's terminal in the sign-in queue and answer Claude Code's trust question once.",
    });
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new HqError("CONFLICT", "Claude Code's settings file (.claude.json) is not an object");
  }
  return value as Record<string, unknown>;
};

/** A dotfile manager may link `~/.claude.json` elsewhere: HQ writes the real file, keeping the link. */
const realTarget = (path: string): string => {
  try {
    return realpathSync(path);
  } catch {
    return path; // no file yet
  }
};

/** Windows refuses a rename while another program has the file open; that passes. */
const BUSY = new Set(["EPERM", "EBUSY", "EACCES"]);

/**
 * Whether Claude Code's config still marks this folder trusted (ADR 0075). Claude Code sessions rewrite
 * the file from their own copy, so an entry HQ wrote can be lost before a new session reads it. A file
 * that cannot be read answers `undefined` (unknown): HQ never acts on a guess.
 */
export const isClaudeFolderTrusted = (
  configPath: string,
  dir: string,
  platform: NodeJS.Platform = process.platform,
): boolean | undefined => {
  let config: Record<string, unknown>;
  try {
    config = parseConfig(readText(realTarget(configPath)));
  } catch {
    return undefined;
  }
  const projects = config.projects;
  if (typeof projects !== "object" || projects === null) return false;
  const entry = (projects as Record<string, unknown>)[trustKey(dir, platform)];
  return (
    typeof entry === "object" &&
    entry !== null &&
    (entry as Record<string, unknown>).hasTrustDialogAccepted === true
  );
};

/**
 * Marks one agent workspace as trusted in Claude Code's own config, or removes its entry (OQ-14,
 * decided by the user 2026-12-02): Claude Code asks "Do you trust the files in this folder?" on the
 * first run in a new folder, before any hook runs, so a fresh agent would wait forever. Only that
 * folder's entry changes. Claude Code rewrites the file itself, so the change goes to a temp file next
 * to the real file (keeping its mode) and replaces it only if the file still reads exactly as it did
 * (else HQ reads it again); the temp file never stays behind.
 */
export const setClaudeFolderTrust = (
  configPath: string,
  dir: string,
  trusted: boolean,
  platform: NodeJS.Platform = process.platform,
): void => {
  const key = trustKey(dir, platform);
  const target = realTarget(configPath);
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const original = readText(target);
    const config = parseConfig(original);
    const projects: Record<string, unknown> =
      typeof config.projects === "object" && config.projects !== null
        ? { ...(config.projects as Record<string, unknown>) }
        : {};
    const entry = projects[key];
    const current =
      typeof entry === "object" && entry !== null ? (entry as Record<string, unknown>) : undefined;
    if (trusted ? current?.hasTrustDialogAccepted === true : current === undefined) return;
    const updated = trusted
      ? { ...projects, [key]: { ...current, hasTrustDialogAccepted: true } }
      : Object.fromEntries(Object.entries(projects).filter(([k]) => k !== key));
    const text = `${JSON.stringify({ ...config, projects: updated }, null, 2)}\n`;
    const temp = `${target}.kdsah-hq-${randomBytes(4).toString("hex")}`;
    let mode = 0o600;
    try {
      mode = statSync(target).mode & 0o777;
    } catch {
      // a new file: owner-only
    }
    try {
      writeFileSync(temp, text, { mode });
      // Changed since HQ read it (by content, not a coarse timestamp): read it again.
      if (readText(target) !== original) continue;
      try {
        renameSync(temp, target);
        return;
      } catch (error) {
        if (BUSY.has((error as NodeJS.ErrnoException).code ?? "")) continue;
        throw error;
      }
    } finally {
      rmSync(temp, { force: true });
    }
  }
  throw new HqError(
    "CONFLICT",
    "Claude Code kept changing or holding its settings file; HQ left it alone",
    {
      fix: "Start the agent again, or answer Claude Code's trust question once in its terminal.",
    },
  );
};
