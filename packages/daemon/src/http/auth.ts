import type { FastifyInstance, FastifyRequest } from "fastify";
import { HqError } from "@kdsah-hq/shared";
import { safeEqual } from "../crypto.js";

/** Who is calling: the local CLI (token from daemon.json) or the browser (per-start token). */
export type Caller = "local" | "browser";

/**
 * How a route is protected. Every route gets "token" unless it says otherwise:
 * - "token": local or browser token in `Authorization: Bearer`
 * - "local": local CLI token only (e.g. shutdown)
 * - "agent": the route checks the agent's own token itself (hooks, MCP — P0-09)
 * - "ws": WebSocket upgrade — token in the `bearer.<token>` subprotocol, plus the Origin check
 * - "public": a static page asset with no secret in it (the passkey page, P1-18); the host check holds
 */
export type RouteAuth = "token" | "local" | "agent" | "ws" | "public";

/** The subprotocol a client offers next to its token, and the one the server answers with. */
export const WS_PROTOCOL = "kdsah-hq.v1";

declare module "fastify" {
  interface FastifyRequest {
    caller: Caller | null;
  }
  interface FastifyContextConfig {
    auth?: RouteAuth;
  }
}

export interface DaemonTokens {
  local: string;
  browser: string;
}

export const bearerToken = (request: FastifyRequest): string | undefined => {
  const header = request.headers.authorization;
  if (header === undefined) return undefined;
  return /^Bearer (\S+)$/.exec(header)?.[1];
};

/**
 * Browsers cannot set headers on a WebSocket, and a token in the query string would end up in
 * logs, so the token travels as a subprotocol: `new WebSocket(url, ["kdsah-hq.v1",
 * "bearer.<token>"])` (ADR 0005).
 */
const subprotocolToken = (request: FastifyRequest): string | undefined => {
  const header = request.headers["sec-websocket-protocol"];
  const offered = (Array.isArray(header) ? header.join(",") : (header ?? ""))
    .split(",")
    .map((protocol) => protocol.trim());
  return offered.find((protocol) => protocol.startsWith("bearer."))?.slice("bearer.".length);
};

/**
 * Host check, then token check (§1.13 "local UI hijack", §2.3).
 *
 * - Binding to 127.0.0.1 does not stop a web page from reaching the daemon through DNS rebinding,
 *   so a request whose `Host` is not this daemon's loopback address is refused first.
 * - Deny by default: the decision comes from the matched route's `config.auth`, never from the raw
 *   URL text (the router decodes `/%61pi/...` to `/api/...`, so a prefix check can be bypassed).
 *   Unknown routes need a token too, so nothing is reachable anonymously by accident.
 * - WebSocket upgrades from another site's Origin are refused (§2.3); the CLI sends no Origin.
 */
export const registerAuth = (
  app: FastifyInstance,
  tokens: DaemonTokens,
  port: () => number,
): void => {
  app.decorateRequest("caller", null);

  app.addHook("onRequest", (request, _reply, done) => {
    const hosts = [`127.0.0.1:${String(port())}`, `localhost:${String(port())}`];
    if (!hosts.includes(request.headers.host ?? "")) {
      done(new HqError("FORBIDDEN", "Requests must be addressed to 127.0.0.1 or localhost"));
      return;
    }
    const mode: RouteAuth = request.routeOptions.config.auth ?? "token";
    if (mode === "agent" || mode === "public") {
      done();
      return;
    }
    if (mode === "ws") {
      const origin = request.headers.origin;
      if (origin !== undefined && !hosts.map((host) => `http://${host}`).includes(origin)) {
        done(new HqError("FORBIDDEN", "WebSocket connections from other sites are not allowed"));
        return;
      }
    }
    const token = mode === "ws" ? subprotocolToken(request) : bearerToken(request);
    if (token !== undefined && safeEqual(token, tokens.local)) request.caller = "local";
    else if (token !== undefined && safeEqual(token, tokens.browser)) request.caller = "browser";
    else {
      done(new HqError("UNAUTHORIZED", "Missing or invalid token"));
      return;
    }
    if (mode === "local" && request.caller !== "local") {
      done(new HqError("FORBIDDEN", "Only the local KDSah-HQ CLI may do this"));
      return;
    }
    done();
  });
};
