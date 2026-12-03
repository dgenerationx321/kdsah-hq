import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  NETWORK_YAML_PATH,
  parseNetworkYaml,
  parseProjectJson,
  PROJECT_JSON_PATH,
  settingsFromFiles,
  type ProjectSettings,
  type SettingsRow,
} from "@kdsah-hq/shared";
import { payloadHash } from "../approvals/binding.js";
import type { ProjectRuntime } from "./runtime.js";

/** The committed files' settings (OQ-28, ADR 0043): their values and hash, or why they cannot be read. */
export type FileSettings = { settings: ProjectSettings; hash: string } | { error: string };

const readOptional = (path: string): string | undefined => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
};

/** The hash of a settings value (canonical JSON, so key order never matters). */
export const settingsHash = (settings: ProjectSettings): string => payloadHash(settings);

/**
 * The settings `project.json` and `network.yaml` describe in the user's checkout (defaults for a missing
 * file or field). An invalid file gives its error instead: HQ never guesses from a broken file.
 */
export const readFileSettings = (repoRoot: string): FileSettings => {
  const projectText = readOptional(join(repoRoot, PROJECT_JSON_PATH));
  const networkText = readOptional(join(repoRoot, NETWORK_YAML_PATH));
  try {
    const settings = settingsFromFiles(
      projectText === undefined ? undefined : parseProjectJson(projectText),
      networkText === undefined ? undefined : parseNetworkYaml(networkText),
    );
    return { settings, hash: settingsHash(settings) };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
};

/**
 * The project's settings row. A project whose log has none yet (registered now, or before ADR 0043) is
 * seeded once from its committed files, so it keeps the values it had; while those files cannot be read
 * nothing is seeded and undefined is returned (callers keep their defaults, as before).
 */
export const ensureSettings = (
  runtime: ProjectRuntime,
  repoRoot: string,
): SettingsRow | undefined => {
  const current = runtime.engine.state("settings").current;
  if (current !== undefined) return current;
  const file = readFileSettings(repoRoot);
  // Warned about once per file content by the readers of project.json and network.yaml.
  if ("error" in file) return undefined;
  runtime.store.append(
    { type: "settings.changed", settings: file.settings, source: "file", fileHash: file.hash },
    { actor: "hq" },
  );
  return runtime.engine.state("settings").current;
};
