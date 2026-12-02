import { HqError } from "@kdsah-hq/shared";
import {
  MAX_CACHED,
  MAX_HOPS,
  nextLink,
  REDIRECTS,
  resolveLocation,
  RETRYABLE,
} from "../http/common.js";
import type { CallKind, FetchLike, RateBudget } from "../http/rate-budget.js";

export interface GitlabClientOptions {
  /** The token (project access token), read from the keychain on each call. */
  token: () => Promise<string>;
  /** One budget per connected account, created with `createRateBudget(reserve, "GitLab")`. */
  budget: RateBudget;
  /**
   * The instance: `https://gitlab.com`, or a self-hosted one, possibly under a path prefix
   * (`https://git.example.com/gitlab`). The API is at `<baseUrl>/api/v4` (ADR 0021).
   */
  baseUrl?: string;
  fetch?: FetchLike;
  now?: () => number;
  timeoutMs?: number;
}

export interface GitlabClient {
  /** The instance's web address (no trailing slash). */
  readonly baseUrl: string;
  /** A REST call under `/api/v4`; GETs are conditional (ETag). */
  rest(
    method: string,
    path: string,
    options?: { body?: unknown; kind?: CallKind },
  ): Promise<unknown>;
  /** Every page of a list (`Link: rel="next"` or `x-next-page`, on the same API only). */
  pages(
    path: string,
    options?: { maxPages?: number; kind?: CallKind; until?: (item: unknown) => boolean },
  ): Promise<unknown[]>;
  /** The same client, with every call counted as the user's action (the reserve is theirs). */
  forAction(): GitlabClient;
}

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** `https://` only (the token travels with every call); plain `http://` for loopback (tests). */
export const gitlabApiBase = (baseUrl: string): string => {
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch (cause) {
    throw new HqError("VALIDATION_FAILED", `"${baseUrl}" is not a web address`, {
      cause,
      fix: "Give the GitLab address, for example https://gitlab.com or https://git.example.com/gitlab.",
    });
  }
  if (url.protocol !== "https:" && !(url.protocol === "http:" && LOOPBACK.has(url.hostname))) {
    throw new HqError("VALIDATION_FAILED", "The GitLab address must start with https://", {
      fix: "HQ sends the token with every call, so it only talks to GitLab over https.",
    });
  }
  if (url.username !== "" || url.password !== "" || url.search !== "" || url.hash !== "") {
    throw new HqError("VALIDATION_FAILED", "The GitLab address must be just the instance address", {
      fix: "Remove any user name, password, ?query or #part from it.",
    });
  }
  return `${url.origin}${url.pathname.replace(/\/+$/u, "")}/api/v4`;
};

const sayOf = async (response: Response): Promise<string> => {
  const text = await response.text().catch(() => "");
  try {
    const body = JSON.parse(text) as { message?: unknown; error?: unknown };
    const said = body.message ?? body.error;
    if (typeof said === "string") return said;
    if (said !== undefined) return JSON.stringify(said);
  } catch {
    // not JSON (a proxy page): the status says enough
  }
  return response.statusText;
};

/** GitLab's error, in plain words, with what to do (§2.8 errors). */
const plainError = (status: number, said: string, where: string): HqError => {
  switch (status) {
    case 401:
      return new HqError(
        "UNAUTHORIZED",
        "GitLab did not accept the token (wrong, expired or revoked)",
        {
          fix: "Create a new project access token (role Maintainer, scope api) and connect it again in Settings → Accounts.",
        },
      );
    case 403:
      return new HqError("FORBIDDEN", `GitLab refused ${where}: ${said}`, {
        fix: "The token needs the api scope and the Maintainer role on this project (Developer cannot protect branches).",
      });
    case 404:
      return new HqError(
        "NOT_FOUND",
        `GitLab found nothing at ${where} (or the token cannot see it)`,
        {
          fix: "Check the project path, the GitLab address, and that the token belongs to this project.",
        },
      );
    case 400:
    case 405:
    case 406:
    case 409:
    case 422:
      return new HqError("CONFLICT", `GitLab could not do ${where}: ${said}`);
    default:
      return new HqError("INTERNAL", `GitLab answered ${String(status)} to ${where}: ${said}`);
  }
};

/**
 * GitLab's `RateLimit-*` headers (seconds since the epoch for the reset) in the `x-ratelimit-*` form
 * the shared rate budget reads; GitLab has one pool per user, so the resource is always `core`.
 */
const budgetHeaders = (headers: Headers): Headers => {
  const out = new Headers();
  const remaining = headers.get("ratelimit-remaining");
  const reset = headers.get("ratelimit-reset");
  if (remaining !== null && reset !== null) {
    out.set("x-ratelimit-remaining", remaining);
    out.set("x-ratelimit-reset", reset);
    out.set("x-ratelimit-resource", "core");
  }
  return out;
};

/**
 * A minimal GitLab REST client over `fetch` (P1-14, ADR 0021), the same shape as the GitHub one:
 * conditional GETs (bounded cache), the shared rate budget with a reserve for the user's actions,
 * `429` handling (`Retry-After`, then `RateLimit-Reset`), a 30 s timeout, one retry of a GET on
 * 502/503/504, pagination that never leaves the instance's API, and errors in plain words. Works
 * for gitlab.com and self-hosted instances under a path prefix.
 */
export const createGitlabClient = (options: GitlabClientOptions): GitlabClient => {
  const apiBase = gitlabApiBase(options.baseUrl ?? "https://gitlab.com");
  const baseUrl = apiBase.slice(0, -"/api/v4".length);
  const doFetch = options.fetch ?? ((url, init) => fetch(url, init));
  const now = options.now ?? Date.now;
  const timeoutMs = options.timeoutMs ?? 30_000;
  const etags = new Map<string, { etag: string; body: unknown; headers: Headers }>();

  const remember = (url: string, entry: { etag: string; body: unknown; headers: Headers }) => {
    etags.delete(url);
    etags.set(url, entry);
    while (etags.size > MAX_CACHED) etags.delete(etags.keys().next().value ?? "");
  };

  /** A next-page address is followed only if it stays under this instance's API. */
  const sameApi = (url: string): boolean => {
    try {
      const u = new URL(url);
      const api = new URL(apiBase);
      return u.origin === api.origin && u.pathname.startsWith(`${api.pathname}/`);
    } catch {
      return false;
    }
  };

  const call = async (
    method: string,
    url: string,
    body: unknown,
    kind: CallKind,
    attempt = 0,
    hops = 0,
  ): Promise<{ body: unknown; headers: Headers }> => {
    options.budget.check(kind, "core", now());
    const cached = method === "GET" ? etags.get(url) : undefined;
    let response: Response;
    try {
      response = await doFetch(url, {
        method,
        headers: {
          accept: "application/json",
          "private-token": await options.token(),
          "user-agent": "kdsah-hq",
          ...(body === undefined ? {} : { "content-type": "application/json" }),
          ...(cached === undefined ? {} : { "if-none-match": cached.etag }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(timeoutMs),
        redirect: "manual",
      });
    } catch (cause) {
      if (method === "GET" && attempt === 0) return call(method, url, body, kind, 1, hops);
      throw new HqError("INTERNAL", "GitLab did not answer in time", {
        cause,
        fix: "Check the network and the GitLab address; HQ tries again on its next poll.",
      });
    }
    options.budget.update(budgetHeaders(response.headers));
    if (response.status === 304 && cached !== undefined) return cached;
    const where = `${method} ${url.slice(apiBase.length) || "/"}`;
    if (REDIRECTS.has(response.status)) {
      // Followed by hand: fetch would carry the token to wherever a redirect points.
      await response.body?.cancel().catch(() => undefined);
      const next = resolveLocation(response.headers.get("location"), url);
      const keepsMethod = method === "GET" || response.status === 307 || response.status === 308;
      if (next !== undefined && sameApi(next) && keepsMethod && hops < MAX_HOPS) {
        return call(method, next, body, kind, attempt, hops + 1);
      }
      throw new HqError(
        "INTERNAL",
        `GitLab redirected ${where} elsewhere; HQ does not send the token there`,
        {
          fix: "Check the GitLab address in Settings → Accounts (the instance may have moved).",
        },
      );
    }
    if (response.status === 429) {
      await response.body?.cancel().catch(() => undefined);
      const retryAfter = Number(response.headers.get("retry-after"));
      const reset = Number(response.headers.get("ratelimit-reset")) * 1000;
      const until =
        response.headers.has("retry-after") && Number.isFinite(retryAfter)
          ? now() + retryAfter * 1000
          : response.headers.has("ratelimit-reset") && Number.isFinite(reset)
            ? reset
            : now() + 60_000;
      options.budget.pause(until);
      throw new HqError("PROVIDER_RATE_LIMITED", "GitLab asked HQ to slow down", {
        fix: `HQ waits until ${new Date(until).toISOString()} and then carries on.`,
      });
    }
    if (RETRYABLE.has(response.status) && method === "GET" && attempt === 0) {
      await response.body?.cancel().catch(() => undefined);
      return call(method, url, body, kind, 1, hops);
    }
    if (!response.ok) throw plainError(response.status, await sayOf(response), where);
    let parsed: unknown;
    try {
      const text = await response.text();
      parsed = response.status === 204 || text === "" ? undefined : JSON.parse(text);
    } catch (cause) {
      throw new HqError("INTERNAL", `GitLab sent an unexpected answer to ${where}`, { cause });
    }
    const etag = response.headers.get("etag");
    if (method === "GET" && etag !== null) {
      remember(url, { etag, body: parsed, headers: response.headers });
    }
    return { body: parsed, headers: response.headers };
  };

  const make = (defaultKind: CallKind): GitlabClient => {
    const client: GitlabClient = {
      baseUrl,

      async rest(method, path, opts = {}) {
        return (await call(method, `${apiBase}${path}`, opts.body, opts.kind ?? defaultKind)).body;
      },

      async pages(path, opts = {}) {
        const items: unknown[] = [];
        let url: string | undefined = `${apiBase}${path}`;
        for (let page = 0; url !== undefined && page < (opts.maxPages ?? 10); page += 1) {
          const result = await call("GET", url, undefined, opts.kind ?? defaultKind);
          if (!Array.isArray(result.body)) {
            throw new HqError("INTERNAL", `GitLab sent an unexpected answer to GET ${path}`);
          }
          for (const item of result.body as unknown[]) {
            if (opts.until?.(item) === true) return items;
            items.push(item);
          }
          let next = nextLink(result.headers.get("link"));
          const nextPage = result.headers.get("x-next-page");
          if (next === undefined && nextPage !== null && /^\d+$/u.test(nextPage)) {
            const u: URL = new URL(url);
            u.searchParams.set("page", nextPage);
            next = u.toString();
          }
          // The token is only ever sent to this instance's API.
          url = next !== undefined && sameApi(next) ? next : undefined;
        }
        return items;
      },

      forAction: () => (defaultKind === "action" ? client : make("action")),
    };
    return client;
  };

  return make("background");
};
