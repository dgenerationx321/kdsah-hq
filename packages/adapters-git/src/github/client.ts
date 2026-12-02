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

export interface GithubClientOptions {
  /** The token, read from the keychain on each call (never kept in memory longer). */
  token: () => Promise<string>;
  budget: RateBudget;
  /** `https://api.github.com`, or `https://<host>/api/v3` for GitHub Enterprise Server. */
  baseUrl?: string;
  fetch?: FetchLike;
  now?: () => number;
  timeoutMs?: number;
}

export interface GithubClient {
  /** A REST call; GETs are conditional (ETag), so an unchanged answer costs no rate limit. */
  rest(
    method: string,
    path: string,
    options?: { body?: unknown; kind?: CallKind },
  ): Promise<unknown>;
  /** Every page of a list (follows `Link: rel="next"` on the same host), up to `maxPages`. */
  pages(
    path: string,
    options?: {
      maxPages?: number;
      kind?: CallKind;
      /** The list inside each page (default: the page itself must be an array). */
      items?: (page: unknown) => unknown[];
      until?: (item: unknown) => boolean;
    },
  ): Promise<unknown[]>;
  graphql(query: string, variables: Record<string, unknown>): Promise<unknown>;
  /** The same client, with every call counted as the user's action (the reserve is theirs). */
  forAction(): GithubClient;
}

const nextLink = (link: string | null): string | undefined =>
  link
    ?.split(",")
    .map((part) => /<([^>]+)>;\s*rel="next"/u.exec(part)?.[1])
    .find((url) => url !== undefined);

const MAX_CACHED = 500;
const RETRYABLE = new Set([502, 503, 504]);

const sayOf = async (response: Response): Promise<string> => {
  const text = await response.text().catch(() => "");
  try {
    const body = JSON.parse(text) as { message?: unknown };
    if (typeof body.message === "string") return body.message;
  } catch {
    // not JSON (a proxy page): the status says enough
  }
  return response.statusText;
};

/** GitHub's error, in plain words, with what to do (§2.8 errors). */
const plainError = (status: number, said: string, where: string): HqError => {
  switch (status) {
    case 401:
      return new HqError("UNAUTHORIZED", "GitHub did not accept the token (wrong or expired)", {
        fix: "Create a new fine-grained token for this repository and connect it again in Settings → Accounts.",
      });
    case 403:
      if (/upgrade to github pro|make this repository public/iu.test(said)) {
        return new HqError("FORBIDDEN", `GitHub's plan does not allow ${where}: ${said}`, {
          fix: "Branch protection on a private repository needs a paid GitHub plan; HQ's own checks still apply.",
        });
      }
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
      return new HqError("INTERNAL", `GitHub answered ${String(status)} to ${where}: ${said}`);
  }
};

/**
 * A minimal GitHub client over `fetch` (P1-13, ADR 0020): conditional GETs with `If-None-Match` (a
 * bounded cache), a rate budget per resource with a reserve for the user's actions, primary and
 * secondary limit handling, a 30 s timeout, one retry of a GET on 502/503/504, pagination on the same
 * host only, and errors in plain words. No SDK, so request and rate behaviour is HQ's own.
 */
export const createGithubClient = (options: GithubClientOptions): GithubClient => {
  const base = (options.baseUrl ?? "https://api.github.com").replace(/\/+$/u, "");
  const origin = new URL(base).origin;
  // GitHub Enterprise Server serves REST at /api/v3 and GraphQL at /api/graphql.
  const graphqlUrl = base.endsWith("/api/v3")
    ? `${base.slice(0, -"/v3".length)}/graphql`
    : `${base}/graphql`;
  const doFetch = options.fetch ?? ((url, init) => fetch(url, init));
  const now = options.now ?? Date.now;
  const timeoutMs = options.timeoutMs ?? 30_000;
  const etags = new Map<string, { etag: string; body: unknown; link: string | null }>();

  const remember = (url: string, entry: { etag: string; body: unknown; link: string | null }) => {
    etags.delete(url);
    etags.set(url, entry);
    while (etags.size > MAX_CACHED) etags.delete(etags.keys().next().value ?? "");
  };

  const call = async (
    method: string,
    url: string,
    body: unknown,
    kind: CallKind,
    resource: "core" | "graphql",
    attempt = 0,
  ): Promise<{ body: unknown; link: string | null }> => {
    options.budget.check(kind, resource, now());
    const cached = method === "GET" ? etags.get(url) : undefined;
    let response: Response;
    try {
      response = await doFetch(url, {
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
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (cause) {
      if (method === "GET" && attempt === 0) return call(method, url, body, kind, resource, 1);
      throw new HqError("INTERNAL", "GitHub did not answer in time", {
        cause,
        fix: "Check the network; HQ tries again on its next poll.",
      });
    }
    options.budget.update(response.headers);
    if (response.status === 304 && cached !== undefined) return cached;
    const where = `${method} ${url.slice(origin.length)}`;
    if (response.status === 403 || response.status === 429) {
      const said = await sayOf(response);
      const retryAfter = Number(response.headers.get("retry-after"));
      const remaining = response.headers.get("x-ratelimit-remaining");
      const reset = Number(response.headers.get("x-ratelimit-reset")) * 1000;
      const limited =
        response.status === 429 ||
        (Number.isFinite(retryAfter) && response.headers.has("retry-after")) ||
        remaining === "0" ||
        /rate limit/iu.test(said);
      if (limited) {
        const until = response.headers.has("retry-after")
          ? now() + (Number.isFinite(retryAfter) ? retryAfter : 60) * 1000
          : remaining === "0" && Number.isFinite(reset)
            ? reset
            : now() + 60_000;
        options.budget.pause(until);
        throw new HqError("PROVIDER_RATE_LIMITED", "GitHub asked HQ to slow down", {
          fix: `HQ waits until ${new Date(until).toISOString()} and then carries on.`,
        });
      }
      throw plainError(response.status, said, where);
    }
    if (RETRYABLE.has(response.status) && method === "GET" && attempt === 0) {
      return call(method, url, body, kind, resource, 1);
    }
    if (!response.ok) throw plainError(response.status, await sayOf(response), where);
    let parsed: unknown;
    try {
      parsed = response.status === 204 ? undefined : await response.json();
    } catch (cause) {
      throw new HqError("INTERNAL", `GitHub sent an unexpected answer to ${where}`, { cause });
    }
    const link = response.headers.get("link");
    const etag = response.headers.get("etag");
    if (method === "GET" && etag !== null) remember(url, { etag, body: parsed, link });
    return { body: parsed, link };
  };

  const make = (defaultKind: CallKind): GithubClient => {
    const client: GithubClient = {
      async rest(method, path, opts = {}) {
        return (await call(method, `${base}${path}`, opts.body, opts.kind ?? defaultKind, "core"))
          .body;
      },

      async pages(path, opts = {}) {
        const items: unknown[] = [];
        const extract =
          opts.items ??
          ((page: unknown): unknown[] => (Array.isArray(page) ? (page as unknown[]) : []));
        let url: string | undefined = `${base}${path}`;
        for (let page = 0; url !== undefined && page < (opts.maxPages ?? 10); page += 1) {
          const result = await call("GET", url, undefined, opts.kind ?? defaultKind, "core");
          for (const item of extract(result.body)) {
            if (opts.until?.(item) === true) return items;
            items.push(item);
          }
          const next = nextLink(result.link);
          // The token is only ever sent to GitHub itself.
          url = next !== undefined && new URL(next).origin === origin ? next : undefined;
        }
        return items;
      },

      async graphql(query, variables) {
        const result = await call("POST", graphqlUrl, { query, variables }, "action", "graphql");
        const answer = result.body as {
          data?: unknown;
          errors?: { type?: string; message?: string }[];
        };
        const errors = answer.errors ?? [];
        if (errors.some((e) => e.type === "RATE_LIMITED")) {
          throw new HqError("PROVIDER_RATE_LIMITED", "GitHub's GraphQL limit is used up", {
            fix: "HQ carries on when it resets (within the hour).",
          });
        }
        if (errors.length > 0) {
          throw new HqError(
            "CONFLICT",
            `GitHub refused: ${errors.map((e) => e.message ?? "").join("; ")}`,
          );
        }
        if (answer.data === undefined || answer.data === null) {
          throw new HqError("INTERNAL", "GitHub's GraphQL answer had no data");
        }
        return answer.data;
      },

      forAction: () => (defaultKind === "action" ? client : make("action")),
    };
    return client;
  };

  return make("background");
};
