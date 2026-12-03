import type { FastifyInstance, FastifyReply } from "fastify";
import { PASSKEY_CSS, PASSKEY_HTML, PASSKEY_JS } from "../pages/passkey-page.js";
import type { DaemonTokens } from "../auth.js";
import { RP_ID } from "../../approvals/approval-service.js";

/** The page may load only its own script and style, talk only to this daemon, and never be framed. */
const CSP =
  "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'none'; " +
  "base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

const send = (reply: FastifyReply, type: string, body: string): FastifyReply =>
  reply
    .header("content-type", `${type}; charset=utf-8`)
    .header("content-security-policy", CSP)
    .header("x-content-type-options", "nosniff")
    .header("x-frame-options", "DENY")
    .header("referrer-policy", "no-referrer")
    .header("cache-control", "no-store")
    .send(body);

/**
 * The passkey page (P1-18) and the link the CLI opens: `GET /api/browser-link` (local CLI only) returns
 * `http://localhost:<port>/passkey#t=<browser token>` — localhost, because WebAuthn needs a domain
 * (ADR 0011), and the token in the fragment, which the browser never sends to a server.
 */
export const registerPasskeyPage = (
  app: FastifyInstance,
  tokens: DaemonTokens,
  port: () => number,
): void => {
  const asset = { config: { auth: "public" as const } };
  app.get("/passkey", asset, (_request, reply) => send(reply, "text/html", PASSKEY_HTML));
  app.get("/passkey.js", asset, (_request, reply) => send(reply, "text/javascript", PASSKEY_JS));
  app.get("/passkey.css", asset, (_request, reply) => send(reply, "text/css", PASSKEY_CSS));
  app.get("/api/browser-link", { config: { auth: "local" } }, () => ({
    url: `http://${RP_ID}:${String(port())}/passkey#t=${tokens.browser}`,
    // The web UI (ADR 0046), with the same token in the fragment.
    appUrl: `http://${RP_ID}:${String(port())}/#t=${tokens.browser}`,
  }));
};
