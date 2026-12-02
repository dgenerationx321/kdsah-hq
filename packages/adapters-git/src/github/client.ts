import { HqError } from "@kdsah-hq/shared";

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

/**
 * GitHub's rate limit, shared by every project that talks to the same GitHub (§1.11 "a shared rate
 * budget"): the last `x-ratelimit-*` headers seen, and a reserve kept for the user's own actions
 * (merging, protecting a branch) so background polling can never use it up.
 */
export interface RateBudget {
  update(headers: Headers): void;
  /** Throws when background work would eat into the reserve, or a secondary limit is in force. */
  check(kind: "background" | "action", now: number): void;
  /** A secondary (abuse) limit: nothing until this time. */
  pause(untilMs: number): void;
}

export const createRateBudget = (reserve = 100): RateBudget => {
  let remaining = Number.POSITIVE_INFINITY;
  let resetMs = 0;
  let pausedUntil = 0;
  return {
    update(headers) {
      const left = headers.get("x-ratelimit-remaining");
      const reset = headers.get("x-ratelimit-reset");
      if (left !== null && Number.isFinite(Number(left))) remaining = Number(left);
      if (reset !== null && Number.isFinite(Number(reset))) resetMs = Number(reset) * 1000;
    },
    check(kind, now) {
      if (now < pausedUntil) {
        throw new HqError("PROVIDER_RATE_LIMITED", "GitHub asked HQ to slow down", {
          fix: `HQ waits until ${new Date(pausedUntil).toISOString()} and then carries on.`,
        });
      }
      if (now >= resetMs) return; // the window has rolled over
      const floor = kind === "background" ? reserve : 0;
      if (remaining <= floor) {
        throw new HqError("PROVIDER_RATE_LIMITED", "GitHub's API limit for this hour is used up", {
          fix: `It resets at ${new Date(resetMs).toISOString()}; HQ carries on then.`,
        });
      }
    },
    pause(untilMs) {
      pausedUntil = Math.max(pausedUntil, untilMs);
    },
  };
};

export interface GithubClientOptions {
  /** The token, read from the keychain on each call (never kept in memory longer). */
  token: () => Promise<string>;
  budget: RateBudget;
  baseUrl?: string;
  fetch?: FetchLike;
  now?: () => number;
}

export interface GithubClient {
  /** A REST call; GETs are conditional (ETag), so an unchanged answer costs no rate limit. */
  rest<T>(
    method: string,
    path: string,
    options?: { body?: unknown; kind?: "background" | "action" },
  ): Promise<T>;
  /** Every page of a list (follows `Link: rel="next"`), up to `maxPages`. */
  pages<T>(
    path: string,
    options?: { maxPages?: number; until?: (item: T) => boolean },
  ): Promise<T[]>;
  graphql<T>(query: string, variables: Record<string, unknown>): Promise<T>;
}

const nextLink = (link: string | null): string | undefined =>
  link
    ?.split(",")
    .map((part) => /<([^>]+)>;\s*rel="next"/u.exec(part)?.[1])
    .find((url) => url !== undefined);

/** GitHub's error, in plain words, with what to do (§2.8 errors). */
const plainError = async (response: Response, method: string, path: string): Promise<HqError> => {
  const body = (await response.json().catch(() => ({}))) as { message?: unknown };
  const said = typeof body.message === "string" ? body.message : response.statusText;
  const where = `${method} ${path}`;
  switch (response.status) {
    case 401:
      return new HqError("UNAUTHORIZED", "GitHub did not accept the token (wrong or expired)", {
        fix: "Create a new fine-grained token for this repository and connect it again in Settings → Accounts.",
      });
    case 403:
      return new HqError("FORBIDDEN", `GitHub refused ${where}: ${said}`, {
        fix: "Give the token the permission named above (Contents, Pull requests, Administration for branch protection).",
      });
    case 404:
      return new HqError(
        "NOT_FOUND",
        `GitHub found nothing at ${where} (or the token cannot see it)`,
        {
          fix: "Check the repository name and that the token was created for this repository.",
        },
      );
    case 405:
    case 409:
    case 422:
      return new HqError("CONFLICT", `GitHub could not do ${where}: ${said}`);
    default:
      return new HqError(
        "INTERNAL",
        `GitHub answered ${String(response.status)} to ${where}: ${said}`,
      );
  }
};

/**
 * A minimal GitHub client over `fetch` (P1-13): conditional GETs with `If-None-Match`, a shared rate
 * budget, secondary-limit back-off from `retry-after`, pagination, and errors in plain words. No SDK,
 * so the request and rate behaviour is HQ's own and fully testable with an injected fetch.
 */
export const createGithubClient = (options: GithubClientOptions): GithubClient => {
  const base = (options.baseUrl ?? "https://api.github.com").replace(/\/+$/u, "");
  const doFetch = options.fetch ?? ((url, init) => fetch(url, init));
  const now = options.now ?? Date.now;
  const etags = new Map<string, { etag: string; body: unknown; link: string | null }>();

  const call = async (
    method: string,
    url: string,
    body: unknown,
    kind: "background" | "action",
  ): Promise<{ body: unknown; link: string | null }> => {
    options.budget.check(kind, now());
    const cached = method === "GET" ? etags.get(url) : undefined;
    const response = await doFetch(url, {
      method,
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${await options.token()}`,
        "x-github-api-version": "2022-11-28",
        "user-agent": "kdsah-hq",
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        ...(cached === undefined ? {} : { "if-none-match": cached.etag }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    options.budget.update(response.headers);
    if (response.status === 304 && cached !== undefined) return cached;
    if (
      response.status === 429 ||
      (response.status === 403 && response.headers.has("retry-after"))
    ) {
      const seconds = Number(response.headers.get("retry-after") ?? "60");
      options.budget.pause(now() + (Number.isFinite(seconds) ? seconds : 60) * 1000);
      throw new HqError("PROVIDER_RATE_LIMITED", "GitHub asked HQ to slow down", {
        fix: "HQ waits as GitHub asks and then carries on.",
      });
    }
    if (!response.ok) throw await plainError(response, method, url.slice(base.length));
    const parsed: unknown = response.status === 204 ? undefined : await response.json();
    const link = response.headers.get("link");
    const etag = response.headers.get("etag");
    if (method === "GET" && etag !== null) etags.set(url, { etag, body: parsed, link });
    return { body: parsed, link };
  };

  return {
    async rest<T>(
      method: string,
      path: string,
      opts: { body?: unknown; kind?: "background" | "action" } = {},
    ) {
      const result = await call(method, `${base}${path}`, opts.body, opts.kind ?? "background");
      return result.body as T;
    },

    async pages<T>(path: string, opts: { maxPages?: number; until?: (item: T) => boolean } = {}) {
      const items: T[] = [];
      let url: string | undefined = `${base}${path}`;
      for (let page = 0; url !== undefined && page < (opts.maxPages ?? 10); page += 1) {
        const result = await call("GET", url, undefined, "background");
        const batch = (Array.isArray(result.body) ? result.body : []) as T[];
        for (const item of batch) {
          if (opts.until?.(item) === true) return items;
          items.push(item);
        }
        url = nextLink(result.link);
      }
      return items;
    },

    async graphql<T>(query: string, variables: Record<string, unknown>) {
      const result = await call("POST", `${base}/graphql`, { query, variables }, "action");
      const answer = result.body as { data?: T; errors?: { message?: string }[] };
      if (answer.errors !== undefined && answer.errors.length > 0) {
        throw new HqError(
          "CONFLICT",
          `GitHub refused: ${answer.errors.map((e) => e.message ?? "").join("; ")}`,
        );
      }
      if (answer.data === undefined)
        throw new HqError("INTERNAL", "GitHub's GraphQL answer had no data");
      return answer.data;
    },
  };
};
