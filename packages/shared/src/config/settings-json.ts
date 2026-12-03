import { z } from "zod";
import { SandboxModeSchema } from "../states.js";
import { parseConfig } from "./parse.js";

export const SETTINGS_JSON_VERSION = 1;

/**
 * `~/.kdsah-hq/settings.json`: this machine's choices (§1.17 wizard), never committed. `sandboxMode` is
 * where hired agents run; until it is chosen HQ hires no one (ADR 0037, OQ-24).
 */
export const SettingsJsonSchema = z.strictObject({
  version: z.literal(SETTINGS_JSON_VERSION),
  sandboxMode: SandboxModeSchema.optional(),
});
export type SettingsJson = z.infer<typeof SettingsJsonSchema>;

export const parseSettingsJson = (text: string): SettingsJson =>
  parseConfig(SettingsJsonSchema, text, "json", "settings.json", SETTINGS_JSON_VERSION);
