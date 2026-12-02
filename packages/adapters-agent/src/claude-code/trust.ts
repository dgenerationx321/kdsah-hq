import { randomBytes } from "node:crypto";
import { readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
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

const mtimeOf = (path: string): number | undefined => {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return undefined;
  }
};

const readConfig = (path: string): Record<string, unknown> => {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw error;
  }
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

/**
 * Marks one agent workspace as trusted in Claude Code's own config, or removes its entry (OQ-14,
 * decided by the user 2026-12-02): Claude Code asks "Do you trust the files in this folder?" on the
 * first run in a new folder, before any hook runs, so a fresh agent would wait forever. Only that
 * folder's entry changes. Claude Code rewrites the file itself, so the change is written atomically
 * (temp file + rename, keeping the file's mode) and retried if the file changed meanwhile.
 */
export const setClaudeFolderTrust = (
  configPath: string,
  dir: string,
  trusted: boolean,
  platform: NodeJS.Platform = process.platform,
): void => {
  const key = trustKey(dir, platform);
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const before = mtimeOf(configPath);
    const config = readConfig(configPath);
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
    const temp = `${configPath}.kdsah-hq-${randomBytes(4).toString("hex")}`;
    let mode = 0o600;
    try {
      mode = statSync(configPath).mode & 0o777;
    } catch {
      // a new file: owner-only
    }
    writeFileSync(temp, text, { mode });
    if (mtimeOf(configPath) !== before) {
      rmSync(temp, { force: true }); // Claude Code wrote it meanwhile: read it again
      continue;
    }
    renameSync(temp, configPath);
    return;
  }
  throw new HqError("CONFLICT", "Claude Code kept changing its settings file; HQ left it alone", {
    fix: "Start the agent again, or answer Claude Code's trust question once in its terminal.",
  });
};
