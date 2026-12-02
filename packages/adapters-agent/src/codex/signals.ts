import type { HookEvent, RateLimitInfo } from "@kdsah-hq/shared";
import { nextWallClock, signalText } from "../claude-code/signals.js";

/** Codex's own sign-in error wording only, so an agent's code mentioning "401" is not a sign-in problem. */
const AUTH_PATTERNS: readonly RegExp[] = [
  /please run `?codex login`?/iu,
  /\bnot signed in\b.*codex/iu,
  /unexpected status 401 Unauthorized/u,
  /refresh token has expired/iu,
];

export const isCodexAuthError = (signal: HookEvent | string): boolean => {
  const text = signalText(signal);
  return AUTH_PATTERNS.some((pattern) => pattern.test(text));
};

// Codex's own wording only: a bare "429 Too Many Requests" also appears in an agent's test output.
const LIMIT = /hit your usage limit|usage limit reached|exceeded retry limit, last status: 429\b/iu;
const IN = /try again in\s+(?:(\d+)\s*days?)?\s*(?:(\d+)\s*hours?)?\s*(?:(\d+)\s*minutes?)?/iu;
const AT = /try again at\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)/iu;

/**
 * Whether Codex hit a usage or rate limit, and when it resets when it says so: "try again in 2 hours
 * 15 minutes" (from now) or "try again at 3:45 PM" (local time).
 */
export const isCodexRateLimited = (
  signal: HookEvent | string,
  now: () => Date = () => new Date(),
): RateLimitInfo | null => {
  const text = signalText(signal);
  if (!LIMIT.test(text)) return null;
  const inMatch = IN.exec(text);
  if (inMatch !== null && (inMatch[1] ?? inMatch[2] ?? inMatch[3]) !== undefined) {
    const minutes =
      Number(inMatch[1] ?? "0") * 24 * 60 +
      Number(inMatch[2] ?? "0") * 60 +
      Number(inMatch[3] ?? "0");
    const at = new Date(now().getTime() + minutes * 60_000);
    at.setUTCSeconds(0, 0);
    return { resetAt: at.toISOString() };
  }
  const atMatch = AT.exec(text);
  if (atMatch?.[1] !== undefined && atMatch[3] !== undefined) {
    const hour = (Number(atMatch[1]) % 12) + (atMatch[3].toLowerCase() === "pm" ? 12 : 0);
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const resetAt = nextWallClock(now(), hour, Number(atMatch[2] ?? "0"), zone);
    return resetAt === undefined ? {} : { resetAt };
  }
  return {};
};
