import { z } from "zod";
import { SandboxModeSchema } from "../states.js";
import { parseConfig } from "./parse.js";

export const SETTINGS_JSON_VERSION = 1;

/** What Telegram may notify (§1.18 "Sent"), each one a toggle in Settings. */
export const NOTIFY_EVENTS = [
  "needsYou",
  "milestoneDone",
  "gateFailed",
  "budget",
  "rateLimit",
  "watchdog",
  /** Autopilot merged a PR, or left one to the user (ADR 0086). */
  "autoMerged",
] as const;
export type NotifyEvent = (typeof NOTIFY_EVENTS)[number];

const ClockSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/u, { error: "must be HH:MM" });

/**
 * Notification choices (§1.18 "Per-event toggles and quiet hours in Settings", ADR 0056): which events
 * are sent, and a daily window in this machine's local time when nothing is sent (it may cross
 * midnight). Telegram pairing (P3-12) reads them.
 */
export const NotificationSettingsSchema = z.strictObject({
  events: z.strictObject({
    needsYou: z.boolean(),
    milestoneDone: z.boolean(),
    gateFailed: z.boolean(),
    budget: z.boolean(),
    rateLimit: z.boolean(),
    watchdog: z.boolean(),
    // Added later (ADR 0086): on when a file saved before it does not have it.
    autoMerged: z.boolean().default(true),
  } satisfies Record<NotifyEvent, z.ZodType<boolean, boolean | undefined>>),
  quietHours: z
    .strictObject({ from: ClockSchema, to: ClockSchema })
    .refine((q) => q.from !== q.to, { error: "quiet hours must start and end at different times" })
    .optional(),
});
export type NotificationSettings = z.infer<typeof NotificationSettingsSchema>;

/** Every event on, no quiet hours: what a machine that never chose has. */
export const DEFAULT_NOTIFICATIONS: NotificationSettings = {
  events: Object.fromEntries(NOTIFY_EVENTS.map((e) => [e, true])) as Record<NotifyEvent, boolean>,
};

/**
 * How long one passkey approval lasts (OQ-36, ADR 0082, the user's choice): every time, a window after
 * the last passkey, or never asked at all (the user's informed choice; Lite mode's warning applies).
 */
export const PasskeyWindowSchema = z.enum(["always", "15m", "1h", "8h", "never"]);
export type PasskeyWindow = z.infer<typeof PasskeyWindowSchema>;
/** Each window's length in milliseconds (`always` 0, `never` without end). */
export const PASSKEY_WINDOW_MS: Readonly<Record<PasskeyWindow, number>> = {
  always: 0,
  "15m": 15 * 60_000,
  "1h": 60 * 60_000,
  "8h": 8 * 60 * 60_000,
  never: Number.POSITIVE_INFINITY,
};

/**
 * `~/.kdsah-hq/settings.json`: this machine's choices (§1.17 wizard), never committed. `sandboxMode` is
 * where hired agents run; until it is chosen HQ hires no one (ADR 0037, OQ-24). `notifications` are the
 * Telegram choices (ADR 0056).
 */
export const SettingsJsonSchema = z.strictObject({
  version: z.literal(SETTINGS_JSON_VERSION),
  sandboxMode: SandboxModeSchema.optional(),
  notifications: NotificationSettingsSchema.optional(),
  /**
   * The Telegram chat paired with this machine's bot (ADR 0062, 0063): which bot account it was paired
   * through (a new bot needs pairing again) and the private chat. Never the token (SecretStore holds it).
   */
  telegram: z
    .strictObject({
      accountId: z.string().min(1).max(64),
      chatId: z.number().int(),
      botUsername: z.string().min(1).max(64).optional(),
    })
    .optional(),
  /** The setup wizard was finished on this machine (§1.17, ADR 0064); the UI stops offering it first. */
  setup: z.strictObject({ finishedAt: z.iso.datetime() }).optional(),
  /** How long a passkey approval lasts (OQ-36, ADR 0082); absent: every time. */
  approvals: z.strictObject({ passkeyWindow: PasskeyWindowSchema }).optional(),
});
export type SettingsJson = z.infer<typeof SettingsJsonSchema>;

export const parseSettingsJson = (text: string): SettingsJson =>
  parseConfig(SettingsJsonSchema, text, "json", "settings.json", SETTINGS_JSON_VERSION);
