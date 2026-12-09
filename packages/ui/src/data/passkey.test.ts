import { describe, expect, it } from "vitest";
import type { Api } from "./api.js";
import {
  assertionToJSON,
  confirmWithPasskey,
  fromB64url,
  isCancelled,
  passkeySupport,
  registerPasskey,
  registrationToJSON,
  toB64url,
  toCreationOptions,
  toRequestOptions,
  type CredentialLike,
  type Credentials,
} from "./passkey.js";

/** The browser half of the passkey ceremony (ADR 0011, ADR 0051). */

const bytes = (...values: number[]): ArrayBuffer => new Uint8Array(values).buffer;

const assertion = (): CredentialLike => ({
  id: "cred-1",
  rawId: bytes(1, 2, 3),
  type: "public-key",
  authenticatorAttachment: "platform",
  getClientExtensionResults: () => ({}),
  response: {
    clientDataJSON: bytes(4),
    authenticatorData: bytes(5),
    signature: bytes(250, 251, 252),
    userHandle: null,
  },
});

const registration = (): CredentialLike => ({
  id: "cred-2",
  rawId: bytes(9),
  type: "public-key",
  authenticatorAttachment: null,
  getClientExtensionResults: () => ({ credProps: { rk: true } }),
  response: {
    clientDataJSON: bytes(6),
    attestationObject: bytes(7),
    getTransports: () => ["internal"],
  },
});

/** An API that answers by path and records each call. */
const fakeApi = (answers: Record<string, unknown>) => {
  const calls: { path: string; body: unknown }[] = [];
  const api = {
    send: (_method: string, path: string, body?: unknown) => {
      calls.push({ path, body });
      return Promise.resolve(answers[path]);
    },
  } as unknown as Api;
  return { api, calls };
};

const options = {
  challenge: toB64url(bytes(42)),
  allowCredentials: [{ id: "AQID", type: "public-key" as const }],
};

describe("base64url", () => {
  it("round-trips bytes without padding or URL-unsafe characters", () => {
    const value = bytes(0, 250, 251, 252, 253, 254, 255);
    const text = toB64url(value);
    expect(text).not.toMatch(/[+/=]/u);
    expect([...new Uint8Array(fromB64url(text))]).toEqual([...new Uint8Array(value)]);
    expect(toB64url(new Uint8Array([1, 2, 3, 4]).subarray(1, 3))).toBe(toB64url(bytes(2, 3)));
  });
});

describe("options and credentials", () => {
  it("turns the daemon's JSON options into binary ones", () => {
    const request = toRequestOptions(options);
    expect([...new Uint8Array(request.challenge as ArrayBuffer)]).toEqual([42]);
    expect([...new Uint8Array(request.allowCredentials?.[0]?.id as ArrayBuffer)]).toEqual([
      1, 2, 3,
    ]);
    const creation = toCreationOptions({
      challenge: "Kg",
      rp: { id: "localhost", name: "KDSah-HQ" },
      user: { id: "AQ", name: "u", displayName: "U" },
      pubKeyCredParams: [{ type: "public-key", alg: -7 }],
    });
    expect([...new Uint8Array(creation.user.id as ArrayBuffer)]).toEqual([1]);
    expect(creation.excludeCredentials).toEqual([]);
  });

  it("turns the device's answers into JSON for the daemon", () => {
    expect(assertionToJSON(assertion())).toEqual({
      id: "cred-1",
      rawId: "AQID",
      type: "public-key",
      clientExtensionResults: {},
      authenticatorAttachment: "platform",
      response: { clientDataJSON: "BA", authenticatorData: "BQ", signature: "-vv8" },
    });
    expect(registrationToJSON(registration())).toEqual({
      id: "cred-2",
      rawId: "CQ",
      type: "public-key",
      clientExtensionResults: { credProps: { rk: true } },
      response: { clientDataJSON: "Bg", attestationObject: "Bw", transports: ["internal"] },
    });
    expect(() => assertionToJSON(registration())).toThrow();
  });
});

describe("ceremonies", () => {
  it("confirms a decision: a challenge bound to it, then the device's signature as the proof", async () => {
    const { api, calls } = fakeApi({
      "/api/approvals/options": { challengeId: "apr_1", options },
    });
    const asked: CredentialRequestOptions[] = [];
    const credentials: Credentials = {
      create: () => Promise.reject(new Error("not used")),
      get: (o) => {
        asked.push(o);
        return Promise.resolve(assertion() as unknown as Credential);
      },
    };
    const request = {
      projectId: "shop",
      actionId: "act_1",
      decision: "answer" as const,
      payload: { text: "Yes" },
    };
    const proof = await confirmWithPasskey(api, request, credentials);
    expect(calls).toEqual([{ path: "/api/approvals/options", body: request }]);
    expect(asked).toHaveLength(1);
    expect(proof?.challengeId).toBe("apr_1");
    expect(proof?.response.response.signature).toBe("-vv8");
  });

  it("asks the device nothing when the user's passkey window covers the decision (ADR 0082)", async () => {
    let asked = 0;
    const api = {
      send: () => Promise.resolve({ skip: true }),
    } as unknown as Parameters<typeof confirmWithPasskey>[0];
    const credentials = {
      get: () => {
        asked += 1;
        return Promise.resolve(null);
      },
    } as unknown as Credentials;
    const proof = await confirmWithPasskey(
      api,
      { projectId: "shop", actionId: "act_1", decision: "approve" },
      credentials,
    );
    expect(proof).toBeUndefined();
    expect(asked).toBe(0);
  });

  it("adds the first passkey directly, and a later one only after an existing passkey confirms", async () => {
    const answers = {
      "/api/approvals/options": { challengeId: "apr_2", options },
      "/api/passkeys/options": {
        registrationId: "reg_1",
        options: {
          challenge: "Kg",
          rp: { name: "KDSah-HQ" },
          user: { id: "AQ", name: "u", displayName: "U" },
          pubKeyCredParams: [],
        },
      },
      "/api/passkeys": { id: "pk_1", name: "Laptop", createdAt: "2026-12-04T10:00:00Z" },
    };
    const credentials: Credentials = {
      create: () => Promise.resolve(registration() as unknown as Credential),
      get: () => Promise.resolve(assertion() as unknown as Credential),
    };
    const first = fakeApi(answers);
    expect(await registerPasskey(first.api, "Laptop", false, credentials)).toMatchObject({
      id: "pk_1",
    });
    expect(first.calls.map((c) => c.path)).toEqual(["/api/passkeys/options", "/api/passkeys"]);
    expect(first.calls[0]?.body).toEqual({});

    const later = fakeApi(answers);
    await registerPasskey(later.api, "Phone", true, credentials);
    expect(later.calls.map((c) => c.path)).toEqual([
      "/api/approvals/options",
      "/api/passkeys/options",
      "/api/passkeys",
    ]);
    expect(later.calls[0]?.body).toEqual({ purpose: "add-passkey" });
    expect(later.calls[1]?.body).toMatchObject({ approval: { challengeId: "apr_2" } });
    expect(later.calls[2]?.body).toMatchObject({ registrationId: "reg_1", name: "Phone" });
  });

  it("tells a cancelled prompt from an error, and says when passkeys cannot work here", () => {
    const cancelled = new Error("x");
    cancelled.name = "NotAllowedError";
    expect(isCancelled(cancelled)).toBe(true);
    expect(isCancelled(new Error("boom"))).toBe(false);
    expect(passkeySupport({ location: { hostname: "localhost" }, PublicKeyCredential: {} })).toBe(
      "ok",
    );
    expect(passkeySupport({ location: { hostname: "127.0.0.1" }, PublicKeyCredential: {} })).toBe(
      "notLocalhost",
    );
    expect(passkeySupport({ location: { hostname: "localhost" } })).toBe("unsupported");
  });
});
