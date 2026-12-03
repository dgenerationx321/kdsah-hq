import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, extname, join } from "node:path";
import type { FastifyInstance, FastifyReply } from "fastify";
import { RP_ID } from "../../approvals/approval-service.js";

/**
 * The web UI's built files (`packages/ui/dist`), or undefined when the package is not installed. A build
 * that is missing at request time answers a plain page saying how to make it.
 */
export const defaultUiDist = (): string | undefined => {
  try {
    return join(
      dirname(createRequire(import.meta.url).resolve("@kdsah-hq/ui/package.json")),
      "dist",
    );
  } catch {
    return undefined;
  }
};

/**
 * The browser may load only this daemon's own files and talk only to this daemon (its API and its
 * WebSocket); nothing inline, never framed (ADR 0024, ADR 0046).
 */
export const uiCsp = (port: number, nonce?: string): string =>
  [
    "default-src 'none'",
    "script-src 'self'",
    // The nonce covers the one style element Radix's scroll lock adds when a dialog opens (ADR 0046).
    nonce === undefined ? "style-src 'self'" : `style-src 'self' 'nonce-${nonce}'`,
    "font-src 'self'",
    "img-src 'self' data:",
    `connect-src 'self' ws://${RP_ID}:${String(port)} ws://127.0.0.1:${String(port)}`,
    "worker-src 'self'",
    "manifest-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join("; ");

const TYPES: Record<string, string> = {
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
  ".json": "application/json; charset=utf-8",
};

/** Vite writes flat, hashed names into `assets/`: anything else (a path, `..`) is not one of them. */
const ASSET_NAME = /^[\w-]+(\.[\w-]+)*\.[a-z0-9]+$/u;

/**
 * Client routes that load the app (the app routes inside itself). Listed, not a catch-all, so unknown
 * paths still need the token like every other route (auth.ts).
 */
const APP_ROUTES = ["/", "/__gallery", "/setup", "/setup/*", "/passkeys", "/p/*"];

/** `index.html` with the page's nonce as the first thing in `<head>` (or first in the page). */
const withNonce = (html: string, nonce: string): string => {
  const meta = `<meta name="csp-nonce" content="${nonce}">`;
  const head = /<head[^>]*>/iu.exec(html);
  if (head === null) return meta + html;
  const at = head.index + head[0].length;
  return html.slice(0, at) + meta + html.slice(at);
};

const MISSING_BUILD = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>KDSah HQ</title></head>
<body><p>The KDSah HQ interface has not been built. Run <code>pnpm build</code> in the KDSah HQ folder, then reload.</p></body></html>`;

/**
 * Serves the web UI (ADR 0046) under the `public` route mode of ADR 0024: no token is needed for these
 * files, which hold no secret (the browser token arrives in the URL fragment); the host check holds.
 */
export const registerUiRoutes = (
  app: FastifyInstance,
  deps: { distDir: string | undefined; port: () => number },
): void => {
  const publicRoute = { config: { auth: "public" as const } };
  const secure = (reply: FastifyReply, nonce?: string): FastifyReply =>
    reply
      .header("content-security-policy", uiCsp(deps.port(), nonce))
      .header("x-content-type-options", "nosniff")
      .header("x-frame-options", "DENY")
      .header("referrer-policy", "no-referrer");

  /** `index.html`, read once it exists (a later build replaces the daemon's package anyway). */
  let built: string | undefined;
  const readIndex = (): string | undefined => {
    if (built !== undefined || deps.distDir === undefined) return built;
    try {
      built = readFileSync(join(deps.distDir, "index.html"), "utf8");
    } catch {
      // Not built yet: the plain page says how.
    }
    return built;
  };

  const index = (_request: unknown, reply: FastifyReply): FastifyReply => {
    const page = readIndex();
    // A fresh nonce per page: the app hands it to the one library that adds a style element.
    const nonce = randomBytes(16).toString("base64");
    const html = page === undefined ? MISSING_BUILD : withNonce(page, nonce);
    return secure(reply, page === undefined ? undefined : nonce)
      .code(page === undefined ? 503 : 200)
      .header("content-type", "text/html; charset=utf-8")
      .header("cache-control", "no-store")
      .send(html);
  };
  for (const route of APP_ROUTES) app.get(route, publicRoute, index);

  app.get<{ Params: { name: string } }>("/assets/:name", publicRoute, (request, reply) => {
    const { name } = request.params;
    const type = TYPES[extname(name)];
    if (deps.distDir === undefined || type === undefined || !ASSET_NAME.test(name)) {
      return secure(reply).code(404).header("cache-control", "no-store").send();
    }
    let body: Buffer;
    try {
      body = readFileSync(join(deps.distDir, "assets", name));
    } catch {
      return secure(reply).code(404).header("cache-control", "no-store").send();
    }
    // Hashed names never change content: cache them for good.
    return secure(reply)
      .header("content-type", type)
      .header("cache-control", "public, max-age=31536000, immutable")
      .send(body);
  });
};
