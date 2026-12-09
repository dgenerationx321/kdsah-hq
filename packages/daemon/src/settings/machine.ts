import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  DEFAULT_NOTIFICATIONS,
  parseSettingsJson,
  SETTINGS_JSON_VERSION,
  SettingsJsonSchema,
  type MachineSettingsView,
  type PasskeyWindow,
  type SettingsJson,
} from "@kdsah-hq/shared";
import type { HqHome } from "../home.js";

const pathOf = (home: HqHome): string => join(home.root, "settings.json");

/** This machine's `~/.kdsah-hq/settings.json` as Settings shows it (ADR 0056); defaults when absent. */
export const readMachineSettings = (home: HqHome): MachineSettingsView => {
  const path = pathOf(home);
  if (!existsSync(path)) return { sandboxMode: null, notifications: DEFAULT_NOTIFICATIONS };
  try {
    const file = parseSettingsJson(readFileSync(path, "utf8"));
    return {
      sandboxMode: file.sandboxMode ?? null,
      notifications: file.notifications ?? DEFAULT_NOTIFICATIONS,
    };
  } catch (error) {
    return {
      sandboxMode: null,
      notifications: DEFAULT_NOTIFICATIONS,
      error: error instanceof Error ? error.message : String(error),
    };
  }
};

/**
 * Changes this machine's settings, keeping the rest of the file (ADR 0037, ADR 0056). Owner-only, written
 * beside the file and renamed over it so a running daemon never reads half a file. A file that cannot
 * be read is not overwritten: the parse error is thrown for the user to fix. A key set to undefined is
 * removed (unpairing Telegram).
 */
export const updateMachineSettings = (
  home: HqHome,
  patch: { [K in Exclude<keyof SettingsJson, "version">]?: SettingsJson[K] | undefined },
): SettingsJson => {
  const path = pathOf(home);
  const current: SettingsJson = existsSync(path)
    ? parseSettingsJson(readFileSync(path, "utf8"))
    : { version: SETTINGS_JSON_VERSION };
  mkdirSync(home.root, { recursive: true, mode: 0o700 });
  const next = SettingsJsonSchema.parse({ ...current, ...patch });
  const temp = `${path}.${String(process.pid)}.tmp`;
  try {
    writeFileSync(temp, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
    renameSync(temp, path);
  } finally {
    // Gone after a rename; left only when the write or the rename failed.
    rmSync(temp, { force: true });
  }
  return next;
};

/** The paired Telegram chat (ADR 0063); undefined when none, or when the file cannot be read. */
export const readTelegramPairing = (home: HqHome): SettingsJson["telegram"] => {
  const path = pathOf(home);
  if (!existsSync(path)) return undefined;
  try {
    return parseSettingsJson(readFileSync(path, "utf8")).telegram;
  } catch {
    return undefined;
  }
};

/**
 * How long one passkey approval lasts on this machine (OQ-36, ADR 0082). A file that cannot be read
 * counts as "every time": a broken setting never removes the passkey.
 */
export const readPasskeyWindow = (home: HqHome): PasskeyWindow => {
  const path = pathOf(home);
  if (!existsSync(path)) return "always";
  try {
    return parseSettingsJson(readFileSync(path, "utf8")).approvals?.passkeyWindow ?? "always";
  } catch {
    return "always";
  }
};
