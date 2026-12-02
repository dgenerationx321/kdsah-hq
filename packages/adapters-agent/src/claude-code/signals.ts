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

/**
 * Claude Code's own sign-in error formats only — anchored to its framing ("· Please run /login",
 * "API Error: 401", the OAuth expiry sentence), so an agent's code that mentions "not logged in" or an
 * "invalid API key" in its terminal output is never taken for a sign-in problem.
 */
const AUTH_PATTERNS: readonly RegExp[] = [
  /·\s*please run \/login/iu,
  /\bOAuth token has expired\b/u,
  /API Error:\s*401\b/u,
  /"type"\s*:\s*"authentication_error"/u,
];

/** Whether Claude Code reports it is not signed in, its login expired or its API key is wrong. */
export const isClaudeAuthError = (signal: HookEvent | string): boolean => {
  const text = signalText(signal);
  return AUTH_PATTERNS.some((pattern) => pattern.test(text));
};

const LIMIT =
  /usage limit reached|(?:\d+-hour|weekly|opus) limit reached|hit your (?:usage |weekly )?limit|"type"\s*:\s*"rate_limit_error"|API Error:\s*429\b/iu;
const EPOCH = /limit reached\|(\d{10})\b/iu;
const ZONE = String.raw`(?:\s*\(([A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+)*)\))?`;
const TIME = String.raw`(\d{1,2})(?::(\d{2}))?\s*(am|pm)`;
const WALL_CLOCK = new RegExp(String.raw`reset(?:s| at)\s+${TIME}${ZONE}`, "iu");
const DATED = new RegExp(
  String.raw`reset(?:s| at)\s+([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s+(?:at\s+)?${TIME}${ZONE}`,
  "iu",
);
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** The wall clock of `date` in `timeZone`: month (0-11), day, and minutes since midnight. */
const wallClock = (
  date: Date,
  timeZone: string,
): { month: number; day: number; minutes: number } => {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    hourCycle: "h23",
  }).formatToParts(date);
  const value = (type: string): number => Number(parts.find((p) => p.type === type)?.value ?? "0");
  return {
    month: value("month") - 1,
    day: value("day"),
    minutes: value("hour") * 60 + value("minute"),
  };
};

/** Moves `at` so its wall clock in `timeZone` shows `target` minutes (corrects a DST change in between). */
const settle = (at: Date, target: number, timeZone: string): Date => {
  let drift = target - wallClock(at, timeZone).minutes;
  if (drift > 12 * 60) drift -= 24 * 60;
  if (drift < -12 * 60) drift += 24 * 60;
  return new Date(at.getTime() + drift * 60_000);
};

/**
 * The next time the wall clock in `timeZone` shows `hour:minute` (optionally on `month`/`day`), as an
 * ISO time; undefined for an unknown time zone.
 */
export const nextWallClock = (
  now: Date,
  hour: number,
  minute: number,
  timeZone: string,
  date?: { month: number; day: number },
): string | undefined => {
  try {
    const target = hour * 60 + minute;
    let wait = target - wallClock(now, timeZone).minutes;
    if (wait <= 0) wait += 24 * 60;
    let at = settle(new Date(now.getTime() + wait * 60_000), target, timeZone);
    if (date !== undefined) {
      for (let days = 0; days < 400; days += 1) {
        const clock = wallClock(at, timeZone);
        if (clock.month === date.month && clock.day === date.day) break;
        at = settle(new Date(at.getTime() + 24 * 60 * 60_000), target, timeZone);
      }
    }
    at.setUTCSeconds(0, 0);
    return at.toISOString();
  } catch {
    return undefined;
  }
};

const to24 = (hour: string, half: string): number =>
  (Number(hour) % 12) + (half.toLowerCase() === "pm" ? 12 : 0);

/**
 * Whether Claude Code hit a usage or rate limit, and when it resets when it says so: an epoch stamp
 * (`…limit reached|1764669600`), a time (`resets 3pm (Asia/Kolkata)`) or a date and time (`resets Oct 6,
 * 1pm`); the local time zone when none is named.
 */
export const isClaudeRateLimited = (
  signal: HookEvent | string,
  now: () => Date = () => new Date(),
): RateLimitInfo | null => {
  const text = signalText(signal);
  if (!LIMIT.test(text)) return null;
  const epoch = EPOCH.exec(text);
  if (epoch?.[1] !== undefined) return { resetAt: new Date(Number(epoch[1]) * 1000).toISOString() };
  const local = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const dated = DATED.exec(text);
  if (
    dated?.[1] !== undefined &&
    dated[2] !== undefined &&
    dated[3] !== undefined &&
    dated[5] !== undefined
  ) {
    const month = MONTHS.indexOf(dated[1].toLowerCase());
    if (month !== -1) {
      const resetAt = nextWallClock(
        now(),
        to24(dated[3], dated[5]),
        Number(dated[4] ?? "0"),
        dated[6] ?? local,
        {
          month,
          day: Number(dated[2]),
        },
      );
      return resetAt === undefined ? {} : { resetAt };
    }
  }
  const clock = WALL_CLOCK.exec(text);
  if (clock?.[1] === undefined || clock[3] === undefined) return {};
  const resetAt = nextWallClock(
    now(),
    to24(clock[1], clock[3]),
    Number(clock[2] ?? "0"),
    clock[4] ?? local,
  );
  return resetAt === undefined ? {} : { resetAt };
};
