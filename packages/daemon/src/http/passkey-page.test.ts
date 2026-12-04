import { request as httpRequest } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import type { PublicKeyCredentialCreationOptionsJSON } from "@simplewebauthn/server";
import { createHarness } from "../testing/harness.js";
import { createTestAuthenticator } from "../testing/test-authenticator.js";

/** The passkey link the CLI opens (P1-18), now into the web UI's Passkeys screen (ADR 0051). */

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

describe("passkey link (P1-18, ADR 0051)", () => {
  it("redirects the old page to the Passkeys screen without a token, host check kept", async () => {
    const daemon = await h.daemon(h.home());
    const res = await fetch(`${daemon.url}/passkey`, { redirect: "manual" });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/passkeys");
    expect(await res.text()).not.toContain(daemon.browserToken);
    // The host check still holds (DNS rebinding): another name for this address is refused.
    for (const host of [
      "evil.example:80",
      `127.0.0.1.evil:${String(daemon.port)}`,
      "localhost:1",
    ]) {
      expect(await getWithHost(daemon.port, "/passkey", host), host).toBe(403);
    }
    // The old script and style are gone; everything else still needs a token.
    expect((await fetch(`${daemon.url}/passkey.js`)).status).toBe(401);
    expect((await fetch(`${daemon.url}/api/passkeys`)).status).toBe(401);
  });

  it("gives the browser link to the local CLI only: localhost, with the token in the fragment", async () => {
    const daemon = await h.daemon(h.home());
    const asBrowser = await fetch(`${daemon.url}/api/browser-link`, {
      headers: { authorization: `Bearer ${daemon.browserToken}` },
    });
    expect(asBrowser.status).toBe(403);
    const { url } = (await (await h.api(daemon, "/api/browser-link")).json()) as { url: string };
    expect(url).toBe(`http://localhost:${String(daemon.port)}/passkeys#t=${daemon.browserToken}`);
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
