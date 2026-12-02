import type { HookEvent, RateLimitInfo } from "@kdsah-hq/shared";

/** The text of a signal: terminal output as it is, or a hook payload's message / error fields. */
export const signalText = (signal: HookEvent | string): string => {
  if (typeof signal === "string") return signal;
  const payload = signal.payload;
  if (typeof payload !== "object" || payload === null) return "";
  const fields = payload as Record<string, unknown>;
  return ["message", "error", "reason"]
    .map((key) => fields[key])
    .filter((value): value is string => typeof value === "string")
    .join("\n");
};

const AUTH_PATTERNS: readonly RegExp[] = [
  /please run \/login/iu,
  /not logged in/iu,
  /oauth token has expired/iu,
  /invalid api key/iu,
  /authentication_error/iu,
  /\b401\b.*\b(?:unauthori[sz]ed|invalid x-api-key)/iu,
];

/** Whether Claude Code reports it is not signed in, its login expired or its API key is wrong. */
export const isClaudeAuthError = (signal: HookEvent | string): boolean => {
  const text = signalText(signal);
  return AUTH_PATTERNS.some((pattern) => pattern.test(text));
};

const LIMIT = /usage limit reached|limit reached\s*[∙·•|-]|rate_limit_error|\b429\b/iu;
const EPOCH = /limit reached\|(\d{10})\b/iu;
const WALL_CLOCK =
  /reset(?:s| at)\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)\s*(?:\(([A-Za-z_]+(?:\/[A-Za-z_+-]+)*)\))?/iu;

/** Minutes since midnight of `date` as a wall clock in `timeZone`. */
const wallMinutes = (date: Date, timeZone: string): number => {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hour: "numeric",
    minute: "numeric",
    hourCycle: "h23",
  }).formatToParts(date);
  const value = (type: string): number => Number(parts.find((p) => p.type === type)?.value ?? "0");
  return value("hour") * 60 + value("minute");
};

/**
 * The next time the wall clock in `timeZone` shows `hour:minute`, as an ISO time; undefined for an
 * unknown time zone.
 */
export const nextWallClock = (
  now: Date,
  hour: number,
  minute: number,
  timeZone: string,
): string | undefined => {
  try {
    let wait = hour * 60 + minute - wallMinutes(now, timeZone);
    if (wait <= 0) wait += 24 * 60;
    const at = new Date(now.getTime() + wait * 60_000);
    at.setUTCSeconds(0, 0);
    return at.toISOString();
  } catch {
    return undefined;
  }
};

/**
 * Whether Claude Code hit a usage or rate limit, and when it resets when it says so: an epoch stamp
 * (`…limit reached|1764669600`) or a wall-clock time (`resets 3pm (Asia/Kolkata)`; the local time
 * zone when none is named).
 */
export const isClaudeRateLimited = (
  signal: HookEvent | string,
  now: () => Date = () => new Date(),
): RateLimitInfo | null => {
  const text = signalText(signal);
  if (!LIMIT.test(text)) return null;
  const epoch = EPOCH.exec(text);
  if (epoch?.[1] !== undefined) return { resetAt: new Date(Number(epoch[1]) * 1000).toISOString() };
  const clock = WALL_CLOCK.exec(text);
  if (clock?.[1] === undefined || clock[3] === undefined) return {};
  const hour12 = Number(clock[1]) % 12;
  const hour = clock[3].toLowerCase() === "pm" ? hour12 + 12 : hour12;
  const zone = clock[4] ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const resetAt = nextWallClock(now(), hour, Number(clock[2] ?? "0"), zone);
  return resetAt === undefined ? {} : { resetAt };
};
