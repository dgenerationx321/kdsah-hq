import type { FastifyInstance, FastifyRequest } from "fastify";
import { HqError } from "@kdsah-hq/shared";
import { safeEqual } from "../crypto.js";

/** Who is calling: the local CLI (token from daemon.json) or the browser (per-start token). */
export type Caller = "local" | "browser";

declare module "fastify" {
  interface FastifyRequest {
    caller: Caller | null;
  }
}

export interface DaemonTokens {
  local: string;
  browser: string;
}

const bearer = (request: FastifyRequest): string | undefined => {
  const header = request.headers.authorization;
  if (header === undefined) return undefined;
  const match = /^Bearer (\S+)$/.exec(header);
  return match?.[1];
};

/**
 * Host check, then token check (§1.13 "local UI hijack", §2.3).
 *
 * Binding to 127.0.0.1 does not stop a web page from reaching the daemon through DNS rebinding, so a
 * request whose `Host` is not this daemon's loopback address is refused before anything else.
 * Every `/api/*` route needs a token; agent routes (`/hooks`, `/mcp`) use agent tokens (P0-09).
 */
export const registerAuth = (
  app: FastifyInstance,
  tokens: DaemonTokens,
  port: () => number,
): void => {
  app.decorateRequest("caller", null);

  app.addHook("onRequest", (request, _reply, done) => {
    const allowed = [`127.0.0.1:${String(port())}`, `localhost:${String(port())}`];
    if (!allowed.includes(request.headers.host ?? "")) {
      done(new HqError("FORBIDDEN", "Requests must be addressed to 127.0.0.1 or localhost"));
      return;
    }
    if (request.url.startsWith("/api/")) {
      const token = bearer(request);
      if (token !== undefined && safeEqual(token, tokens.local)) request.caller = "local";
      else if (token !== undefined && safeEqual(token, tokens.browser)) request.caller = "browser";
      else {
        done(new HqError("UNAUTHORIZED", "Missing or invalid token"));
        return;
      }
    }
    done();
  });
};

/** For routes only the local CLI may call (e.g. shutdown). */
export const requireLocal = (request: FastifyRequest): void => {
  if (request.caller !== "local") {
    throw new HqError("FORBIDDEN", "Only the local KDSah-HQ CLI may do this");
  }
};
