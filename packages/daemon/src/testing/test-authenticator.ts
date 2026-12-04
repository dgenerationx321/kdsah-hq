import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { isoCBOR } from "@simplewebauthn/server/helpers";
import type {
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
  RegistrationResponseJSON,
} from "@simplewebauthn/server";
import type { ApprovalProof } from "@kdsah-hq/shared";

const b64u = (b: Uint8Array): string => Buffer.from(b).toString("base64url");
const sha256 = (b: Uint8Array | string): Buffer => createHash("sha256").update(b).digest();

/** Authenticator data flags: user present, user verified, attested credential data included. */
const UP = 0x01;
const UV = 0x04;
const AT = 0x40;

/**
 * A software passkey for tests (never used by the product): it answers registration and approval
 * challenges exactly like a platform authenticator with user verification, so the real WebAuthn
 * verification runs in tests. `userVerified: false` simulates an authenticator that skipped the PIN.
 */
export const createTestAuthenticator = (options: { origin: string; rpId?: string }) => {
  const rpId = options.rpId ?? "localhost";
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = publicKey.export({ format: "jwk" }) as { x: string; y: string };
  const credentialId = randomBytes(16);
  let counter = 0;

  const coseKey = isoCBOR.encode(
    new Map<number, number | Uint8Array>([
      [1, 2], // kty: EC2
      [3, -7], // alg: ES256
      [-1, 1], // crv: P-256
      [-2, new Uint8Array(Buffer.from(jwk.x, "base64url"))],
      [-3, new Uint8Array(Buffer.from(jwk.y, "base64url"))],
    ]),
  );

  const authData = (flags: number, attested: boolean): Buffer => {
    counter += 1;
    const count = Buffer.alloc(4);
    count.writeUInt32BE(counter);
    const parts = [sha256(rpId), Buffer.from([flags]), count];
    if (attested) {
      const len = Buffer.alloc(2);
      len.writeUInt16BE(credentialId.length);
      parts.push(Buffer.alloc(16), len, credentialId, Buffer.from(coseKey));
    }
    return Buffer.concat(parts);
  };

  const clientData = (type: string, challenge: string, origin = options.origin): Buffer =>
    Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false }));

  return {
    credentialId: b64u(credentialId),

    /**
     * The key in the shape Chrome's virtual authenticator takes (CDP `WebAuthn.addCredential`: standard
     * base64, PKCS#8), so a browser test can confirm with this same passkey. Test-only, like the rest.
     */
    exportForBrowser(): { credentialId: string; privateKey: string; signCount: number } {
      return {
        credentialId: credentialId.toString("base64"),
        privateKey: privateKey.export({ format: "der", type: "pkcs8" }).toString("base64"),
        signCount: counter,
      };
    },

    register(creation: PublicKeyCredentialCreationOptionsJSON): RegistrationResponseJSON {
      const attestationObject = isoCBOR.encode(
        new Map<string, unknown>([
          ["fmt", "none"],
          ["attStmt", new Map()],
          ["authData", new Uint8Array(authData(UP | UV | AT, true))],
        ]) as never,
      );
      return {
        id: b64u(credentialId),
        rawId: b64u(credentialId),
        type: "public-key",
        clientExtensionResults: {},
        response: {
          clientDataJSON: b64u(clientData("webauthn.create", creation.challenge)),
          attestationObject: b64u(attestationObject),
          transports: ["internal"],
        },
      };
    },

    assert(
      request: PublicKeyCredentialRequestOptionsJSON,
      opts: { userVerified?: boolean; origin?: string } = {},
    ): ApprovalProof["response"] {
      const data = authData(opts.userVerified === false ? UP : UP | UV, false);
      const client = clientData("webauthn.get", request.challenge, opts.origin);
      const signature = sign("sha256", Buffer.concat([data, sha256(client)]), privateKey);
      return {
        id: b64u(credentialId),
        rawId: b64u(credentialId),
        type: "public-key",
        clientExtensionResults: {},
        response: {
          clientDataJSON: b64u(client),
          authenticatorData: b64u(data),
          signature: b64u(signature),
        },
      };
    },
  };
};

export type TestAuthenticator = ReturnType<typeof createTestAuthenticator>;
