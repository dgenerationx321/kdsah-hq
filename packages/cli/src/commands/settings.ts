import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { HqHome } from "@kdsah-hq/daemon";
import {
  parseSettingsJson,
  SETTINGS_JSON_VERSION,
  SettingsJsonSchema,
  type SettingsJson,
} from "@kdsah-hq/shared";

/**
 * `kdsah-hq sandbox <sbx|lite>` (ADR 0037): records where hired agents run in this machine's
 * `~/.kdsah-hq/settings.json` (owner-only), keeping its other settings.
 */
export const writeSandboxMode = (home: HqHome, mode: "sbx" | "lite"): void => {
  const path = join(home.root, "settings.json");
  const current: SettingsJson = existsSync(path)
    ? parseSettingsJson(readFileSync(path, "utf8"))
    : { version: SETTINGS_JSON_VERSION };
  mkdirSync(home.root, { recursive: true, mode: 0o700 });
  const next = SettingsJsonSchema.parse({ ...current, sandboxMode: mode });
  writeFileSync(path, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
};
