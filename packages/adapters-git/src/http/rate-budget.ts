import { HqError } from "@kdsah-hq/shared";

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;
export type CallKind = "background" | "action";

/**
 * GitHub's rate limits for one token (one budget per connected account, ADR 0020): the last
 * `x-ratelimit-*` headers seen per resource (`core` for REST, `graphql`), and a reserve kept for the
 * user's own actions (merging, protecting a branch) so background polling can never use it up.
 */
export interface RateBudget {
  update(headers: Headers): void;
  /** Throws when background work would eat into the reserve, or a secondary limit is in force. */
  check(kind: CallKind, resource: string, now: number): void;
  /** A limit is in force: nothing until this time. */
  pause(untilMs: number): void;
}

export const createRateBudget = (reserve = 100, service = "GitHub"): RateBudget => {
  const pools = new Map<string, { remaining: number; resetMs: number }>();
  let pausedUntil = 0;
  return {
    update(headers) {
      const left = Number(headers.get("x-ratelimit-remaining"));
      const reset = Number(headers.get("x-ratelimit-reset")) * 1000;
      const resource = headers.get("x-ratelimit-resource") ?? "core";
      if (
        !Number.isFinite(left) ||
        !Number.isFinite(reset) ||
        headers.get("x-ratelimit-remaining") === null
      ) {
        return;
      }
      const pool = pools.get(resource);
      // A late answer from an earlier window must not restore a stale, higher count.
      if (pool !== undefined && reset < pool.resetMs) return;
      if (reset === pool?.resetMs && left > pool.remaining) return;
      pools.set(resource, { remaining: left, resetMs: reset });
    },
    check(kind, resource, now) {
      if (now < pausedUntil) {
        throw new HqError("PROVIDER_RATE_LIMITED", `${service} asked HQ to slow down`, {
          fix: `HQ waits until ${new Date(pausedUntil).toISOString()} and then carries on.`,
        });
      }
      const pool = pools.get(resource);
      if (pool === undefined || now >= pool.resetMs) return; // unknown yet, or the window rolled over
      const floor = kind === "background" ? reserve : 0;
      if (pool.remaining <= floor) {
        throw new HqError(
          "PROVIDER_RATE_LIMITED",
          `${service}'s API limit for this window is used up`,
          {
            fix: `It resets at ${new Date(pool.resetMs).toISOString()}; HQ carries on then.`,
          },
        );
      }
    },
    pause(untilMs) {
      pausedUntil = Math.max(pausedUntil, untilMs);
    },
  };
};
