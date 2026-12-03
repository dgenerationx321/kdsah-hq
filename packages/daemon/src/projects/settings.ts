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
 * The settings `project.json` and `network.yaml` describe in the user's checkout. `project.json` must exist
 * and parse (a missing one — a moved folder, an unmounted drive, a deleted file — is unreadable, never
 * "defaults"); a missing `network.yaml` is the default preset (§1.7). A broken `network.yaml` is an error,
 * or with `strictNetwork` the strict preset with no list (the seed, ADR 0017's fail-closed rule).
 */
export const readFileSettings = (
  repoRoot: string,
  options: { strictNetwork?: boolean } = {},
): FileSettings => {
  const projectText = readOptional(join(repoRoot, PROJECT_JSON_PATH));
  const networkText = readOptional(join(repoRoot, NETWORK_YAML_PATH));
  if (projectText === undefined) return { error: `${PROJECT_JSON_PATH} is missing` };
  try {
    const projectJson = parseProjectJson(projectText);
    let settings: ProjectSettings;
    try {
      settings = settingsFromFiles(
        projectJson,
        networkText === undefined ? undefined : parseNetworkYaml(networkText),
      );
    } catch (error) {
      if (options.strictNetwork !== true) throw error;
      settings = {
        ...settingsFromFiles(projectJson, undefined),
        network: { preset: "strict", project: [] },
      };
    }
    return { settings, hash: settingsHash(settings) };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
};

/** Per runtime, the files' content of the last seeding that failed (not parsed again until it changes). */
const failedSeeds = new WeakMap<ProjectRuntime, string>();

/**
 * The project's settings row. A project whose log has none yet (registered now, or before ADR 0043) is
 * seeded once from its committed files, so it keeps the values it had; while `project.json` cannot be read
 * nothing is seeded and undefined is returned (callers keep what the files give them, as before).
 */
export const ensureSettings = (
  runtime: ProjectRuntime,
  repoRoot: string,
): SettingsRow | undefined => {
  const current = runtime.engine.state("settings").current;
  if (current !== undefined) return current;
  const content = [PROJECT_JSON_PATH, NETWORK_YAML_PATH]
    .map((path) => readOptional(join(repoRoot, path)) ?? "\u0000")
    .join("\u0001");
  if (failedSeeds.get(runtime) === content) return undefined;
  const file = readFileSettings(repoRoot, { strictNetwork: true });
  // Warned about once per file content by the readers of project.json and network.yaml.
  if ("error" in file) {
    failedSeeds.set(runtime, content);
    return undefined;
  }
  runtime.store.append(
    { type: "settings.changed", settings: file.settings, source: "file", fileHash: file.hash },
    { actor: "hq" },
  );
  return runtime.engine.state("settings").current;
};
