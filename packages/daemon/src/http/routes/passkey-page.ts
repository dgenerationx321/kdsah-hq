import type { FastifyInstance } from "fastify";
import type { DaemonTokens } from "../auth.js";
import { RP_ID } from "../../approvals/approval-service.js";

/**
 * The passkey link (P1-18, ADR 0051). The P1-18 page gave way to the web UI's Passkeys screen:
 * `/passkey` answers a redirect there (a browser keeps the `#t=` fragment across it), and
 * `GET /api/browser-link` (local CLI only) returns `http://localhost:<port>/passkeys#t=<browser token>` —
 * localhost, because WebAuthn needs a domain (ADR 0011), and the token in the fragment, which the
 * browser never sends to a server.
 */
export const registerPasskeyPage = (
  app: FastifyInstance,
  tokens: DaemonTokens,
  port: () => number,
): void => {
  app.get("/passkey", { config: { auth: "public" } }, (_request, reply) =>
    reply.header("cache-control", "no-store").redirect("/passkeys", 302),
  );
  app.get("/api/browser-link", { config: { auth: "local" } }, () => ({
    url: `http://${RP_ID}:${String(port())}/passkeys#t=${tokens.browser}`,
    // The web UI (ADR 0046), with the same token in the fragment.
    appUrl: `http://${RP_ID}:${String(port())}/#t=${tokens.browser}`,
  }));
};
