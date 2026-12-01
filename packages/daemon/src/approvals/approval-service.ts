import { randomBytes } from "node:crypto";
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
  type RegistrationResponseJSON,
} from "@simplewebauthn/server";
import { HqError, type Clock } from "@kdsah-hq/shared";
import { newOpaqueId } from "../crypto.js";
import type { PasskeyStore } from "./passkey-store.js";

/** WebAuthn needs a domain, not an IP: the UI is served at http://localhost:<port> (ADR 0011). */
export const RP_ID = "localhost";
const CHALLENGE_TTL_MS = 5 * 60_000;
const MAX_PENDING = 64;

/** What one approval confirms: exactly one decision on one Inbox item, or adding a passkey. */
export type ApprovalBinding =
  | { kind: "action"; projectId: string; actionId: string; decision: string }
  | { kind: "add-passkey" };

export interface ApprovalProof {
  challengeId: string;
  response: AuthenticationResponseJSON;
}

export interface PasskeySummary {
  id: string;
  name: string;
  createdAt: string;
  lastUsedAt?: string;
}

export interface ApprovalService {
  hasPasskey(): boolean;
  list(): PasskeySummary[];
  /**
   * Options to register a passkey. The first one may be registered only while no agent runs
   * (`agentsRunning` false); every later one needs an approval from an existing passkey.
   */
  registrationOptions(input: {
    agentsRunning: boolean;
    approval?: ApprovalProof;
  }): Promise<PublicKeyCredentialCreationOptionsJSON>;
  register(response: RegistrationResponseJSON, name: string): Promise<PasskeySummary>;
  /** A challenge bound to one decision; the browser answers it with the user's passkey. */
  approvalOptions(binding: ApprovalBinding): Promise<{
    challengeId: string;
    options: PublicKeyCredentialRequestOptionsJSON;
  }>;
  /** Checks a passkey approval for exactly `binding`; the challenge is used up either way. */
  verify(proof: ApprovalProof | undefined, binding: ApprovalBinding): Promise<void>;
  /** Removes every passkey (the caller stops every agent first). */
  reset(): void;
}

const sameBinding = (a: ApprovalBinding, b: ApprovalBinding): boolean =>
  JSON.stringify(a) === JSON.stringify(b);

const required = (what: string): HqError =>
  new HqError("APPROVAL_REQUIRED", `${what} needs a passkey confirmation`, {
    fix: "Confirm it in the HQ browser tab with your passkey (Windows Hello, Touch ID or a security key).",
  });

/**
 * Passkey approvals (OQ-13, ADR 0011). Every approval point is confirmed with a WebAuthn assertion
 * with user verification (biometric or PIN) on the user's device — something an agent cannot produce,
 * even one that reads every file HQ writes. Challenges are single-use, expire in 5 minutes and are
 * bound to one decision, so a confirmation can never be replayed for another.
 */
export const createApprovalService = (deps: {
  store: PasskeyStore;
  clock: Clock;
  /** The daemon's port: the expected WebAuthn origin is http://localhost:<port>. */
  port: () => number;
}): ApprovalService => {
  const { store, clock } = deps;
  const origin = (): string => `http://${RP_ID}:${String(deps.port())}`;
  const pending = new Map<
    string,
    { challenge: string; binding: ApprovalBinding; expiresAt: number }
  >();
  let registration: { challenge: string; expiresAt: number } | undefined;

  const now = (): number => clock.now().getTime();
  const prune = () => {
    for (const [id, p] of pending) if (p.expiresAt < now()) pending.delete(id);
    while (pending.size > MAX_PENDING) pending.delete(pending.keys().next().value ?? "");
  };

  const service: ApprovalService = {
    hasPasskey: () => store.all().length > 0,

    list: () =>
      store.all().map((r) => ({
        id: r.id,
        name: r.name,
        createdAt: r.createdAt,
        ...(r.lastUsedAt === null ? {} : { lastUsedAt: r.lastUsedAt }),
      })),

    async registrationOptions({ agentsRunning, approval }) {
      if (service.hasPasskey()) {
        await service.verify(approval, { kind: "add-passkey" });
      } else if (agentsRunning) {
        throw new HqError(
          "CONFLICT",
          "The first passkey can be added only while no agent is running",
          {
            fix: "Stop the project's agents (npx kdsah-hq stop), add the passkey, then start them again.",
          },
        );
      }
      const options = await generateRegistrationOptions({
        rpName: "KDSah-HQ",
        rpID: RP_ID,
        userName: "kdsah-hq-user",
        userDisplayName: "KDSah-HQ",
        attestationType: "none",
        authenticatorSelection: { userVerification: "required", residentKey: "preferred" },
        excludeCredentials: store.all().map((r) => ({ id: r.credentialId })),
      });
      registration = { challenge: options.challenge, expiresAt: now() + CHALLENGE_TTL_MS };
      return options;
    },

    async register(response, name) {
      const expected = registration;
      registration = undefined;
      if (expected === undefined || expected.expiresAt < now()) {
        throw new HqError("APPROVAL_REQUIRED", "Ask for new passkey options first; these expired");
      }
      const result = await verifyRegistrationResponse({
        response,
        expectedChallenge: expected.challenge,
        expectedOrigin: origin(),
        expectedRPID: RP_ID,
        requireUserVerification: true,
      }).catch((error: unknown) => {
        throw new HqError("VALIDATION_FAILED", "The passkey could not be registered", {
          cause: error,
        });
      });
      if (!result.verified)
        throw new HqError("VALIDATION_FAILED", "The passkey could not be verified");
      const { credential } = result.registrationInfo;
      const row = {
        id: newOpaqueId("pk"),
        credentialId: credential.id,
        publicKey: Buffer.from(credential.publicKey).toString("base64url"),
        counter: credential.counter,
        transports:
          credential.transports === undefined ? null : JSON.stringify(credential.transports),
        name: name.trim() === "" ? "Passkey" : name.trim().slice(0, 60),
        createdAt: clock.now().toISOString(),
        lastUsedAt: null,
      };
      store.add(row);
      return { id: row.id, name: row.name, createdAt: row.createdAt };
    },

    async approvalOptions(binding) {
      prune();
      const challengeId = newOpaqueId("apr");
      const challenge = randomBytes(32).toString("base64url");
      const options = await generateAuthenticationOptions({
        rpID: RP_ID,
        challenge,
        userVerification: "required",
        allowCredentials: store.all().map((r) => ({ id: r.credentialId })),
      });
      pending.set(challengeId, {
        challenge: options.challenge,
        binding,
        expiresAt: now() + CHALLENGE_TTL_MS,
      });
      return { challengeId, options };
    },

    async verify(proof, binding) {
      const what = binding.kind === "action" ? "This decision" : "Adding a passkey";
      if (proof === undefined) throw required(what);
      const entry = pending.get(proof.challengeId);
      pending.delete(proof.challengeId); // single use, even when the check fails
      if (entry === undefined || entry.expiresAt < now() || !sameBinding(entry.binding, binding)) {
        throw required(what);
      }
      const row = store.byCredentialId(proof.response.id);
      if (row === undefined) throw required(what);
      const result = await verifyAuthenticationResponse({
        response: proof.response,
        expectedChallenge: entry.challenge,
        expectedOrigin: origin(),
        expectedRPID: RP_ID,
        requireUserVerification: true,
        credential: {
          id: row.credentialId,
          publicKey: new Uint8Array(Buffer.from(row.publicKey, "base64url")),
          counter: row.counter,
          ...(row.transports === null
            ? {}
            : { transports: JSON.parse(row.transports) as string[] }),
        },
      }).catch(() => ({ verified: false as const, authenticationInfo: undefined }));
      if (!result.verified) throw required(what);
      store.touch(row.id, result.authenticationInfo.newCounter, clock.now().toISOString());
    },

    reset: () => {
      store.clear();
      pending.clear();
      registration = undefined;
    },
  };
  return service;
};
