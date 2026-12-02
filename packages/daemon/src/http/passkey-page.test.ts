import { request as httpRequest } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import type { PublicKeyCredentialCreationOptionsJSON } from "@simplewebauthn/server";
import { createHarness } from "../testing/harness.js";
import { PASSKEY_JS } from "./pages/passkey-page.js";
import { createTestAuthenticator } from "../testing/test-authenticator.js";

/** The passkey page (P1-18): the one screen before the Phase 3 UI, and the link the CLI opens. */

let h = createHarness();
afterEach(async () => {
  await h.cleanup();
  h = createHarness();
});

/** A raw GET with a chosen Host header (fetch does not allow setting it). */
const getWithHost = (port: number, path: string, host: string): Promise<number> =>
  new Promise((resolve, reject) => {
    const req = httpRequest({ host: "127.0.0.1", port, path, headers: { host } }, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.once("error", reject);
    req.end();
  });

describe("passkey page (P1-18)", () => {
  it("ships a script that parses (it runs only in a browser)", () => {
    // eslint-disable-next-line @typescript-eslint/no-implied-eval -- parsed, never run
    expect(() => new Function(PASSKEY_JS)).not.toThrow();
  });

  it("serves its page, script and style without a token, locked down, with no secret in them", async () => {
    const daemon = await h.daemon(h.home());
    for (const [path, type] of [
      ["/passkey", "text/html"],
      ["/passkey.js", "text/javascript"],
      ["/passkey.css", "text/css"],
    ] as const) {
      const res = await fetch(`${daemon.url}${path}`);
      expect(res.status, path).toBe(200);
      expect(res.headers.get("content-type")).toContain(type);
      expect(res.headers.get("content-security-policy")).toContain("default-src 'none'");
      expect(res.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
      expect(res.headers.get("x-frame-options")).toBe("DENY");
      const body = await res.text();
      expect(body).not.toContain(daemon.browserToken);
      expect(body).not.toContain(daemon.localToken);
    }
    // The host check still holds (DNS rebinding): another name for this address is refused.
    for (const host of [
      "evil.example:80",
      `127.0.0.1.evil:${String(daemon.port)}`,
      "localhost:1",
    ]) {
      expect(await getWithHost(daemon.port, "/passkey", host), host).toBe(403);
    }
    // Everything else still needs a token.
    expect((await fetch(`${daemon.url}/api/passkeys`)).status).toBe(401);
  });

  it("gives the browser link to the local CLI only: localhost, with the token in the fragment", async () => {
    const daemon = await h.daemon(h.home());
    const asBrowser = await fetch(`${daemon.url}/api/browser-link`, {
      headers: { authorization: `Bearer ${daemon.browserToken}` },
    });
    expect(asBrowser.status).toBe(403);
    const { url } = (await (await h.api(daemon, "/api/browser-link")).json()) as { url: string };
    expect(url).toBe(`http://localhost:${String(daemon.port)}/passkey#t=${daemon.browserToken}`);
  });

  it("lets the token from the link register the first passkey through the API the page uses", async () => {
    const daemon = await h.daemon(h.home());
    const { url } = (await (await h.api(daemon, "/api/browser-link")).json()) as { url: string };
    const token = new URLSearchParams(new URL(url).hash.slice(1)).get("t") ?? "";
    const call = (path: string, body?: unknown) =>
      fetch(`${daemon.url}${path}`, {
        method: body === undefined ? "GET" : "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    const auth = createTestAuthenticator({ origin: new URL(url).origin });
    const { registrationId, options } = (await (
      await call("/api/passkeys/options", {})
    ).json()) as {
      registrationId: string;
      options: PublicKeyCredentialCreationOptionsJSON;
    };
    const res = await call("/api/passkeys", {
      registrationId,
      name: "This computer",
      response: auth.register(options),
    });
    expect(res.status).toBe(201);
    expect(daemon.approvals.hasPasskey()).toBe(true);
    expect(((await (await call("/api/passkeys")).json()) as unknown[]).length).toBe(1);
  });
});
