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
import { z } from "zod";
import { HqError, type ApprovalProof, type Clock, type Logger } from "@kdsah-hq/shared";
import { newOpaqueId } from "../crypto.js";
import type { PasskeyRow, PasskeyStore } from "./passkey-store.js";

/** WebAuthn needs a domain, not an IP: the UI is served at http://localhost:<port> (ADR 0011). */
export const RP_ID = "localhost";
const CHALLENGE_TTL_MS = 5 * 60_000;
const MAX_PENDING = 256;
const MAX_REGISTRATIONS = 32;

/**
 * What one approval confirms: exactly one decision on one Inbox item — with a hash of its payload and,
 * for a merge, the PR head it will merge — or adding a passkey.
 */
export type ApprovalBinding =
  | {
      kind: "action";
      projectId: string;
      actionId: string;
      decision: string;
      payloadHash: string;
      head?: string;
    }
  | { kind: "add-passkey" }
  /** A settings change that widens what HQ may do (ADR 0043): from exactly these settings to those. */
  | { kind: "settings"; projectId: string; fromHash: string; toHash: string }
  /** Decisions on detected stack domains that allow at least one (OQ-20, ADR 0065). */
  | { kind: "stack-domains"; projectId: string; decisionsHash: string }
  /** Changing how long a passkey approval lasts (ADR 0082): always confirmed with the passkey. */
  | { kind: "approval-policy"; window: string };

export type { ApprovalProof };

export interface PasskeySummary {
  id: string;
  name: string;
  createdAt: string;
  lastUsedAt?: string;
}

export interface ApprovalService {
  hasPasskey(): boolean;
  /** True once the passkey list in global.db no longer matches what HQ registered (ADR 0011). */
  tampered(): boolean;
  list(): PasskeySummary[];
  /**
   * Options to register a passkey. The first one only while no agent is alive (`agentsAlive`
   * false); every later one needs an approval from an existing passkey.
   */
  registrationOptions(input: {
    agentsAlive: boolean;
    approval?: ApprovalProof;
  }): Promise<{ registrationId: string; options: PublicKeyCredentialCreationOptionsJSON }>;
  /** Saves a passkey; the same rule as for its options is checked again now. */
  register(input: {
    registrationId: string;
    response: RegistrationResponseJSON;
    name: string;
    agentsAlive: boolean;
  }): Promise<PasskeySummary>;
  /** A challenge bound to one decision; the browser answers it with the user's passkey. */
  approvalOptions(binding: ApprovalBinding): Promise<{
    challengeId: string;
    options: PublicKeyCredentialRequestOptionsJSON;
  }>;
  /**
   * Checks a passkey approval for exactly `binding`; the challenge is used up either way. Returns the id
   * of the passkey that confirmed it (as `list()` shows it), for the audit (ADR 0045).
   */
  verify(
    proof: ApprovalProof | undefined,
    binding: ApprovalBinding,
  ): Promise<{ passkeyId: string }>;
  /** Removes every passkey (the caller stops every agent first). */
  reset(): void;
}

const bindingKey = (b: ApprovalBinding): string => {
  switch (b.kind) {
    case "add-passkey":
      return "add-passkey";
    case "settings":
      return ["settings", b.projectId, b.fromHash, b.toHash].join("\u0000");
    case "stack-domains":
      return ["stack-domains", b.projectId, b.decisionsHash].join("\u0000");
    case "approval-policy":
      return ["approval-policy", b.window].join("\u0000");
    case "action":
      return ["action", b.projectId, b.actionId, b.decision, b.payloadHash, b.head ?? ""].join(
        "\u0000",
      );
  }
};

const required = (what: string): HqError =>
  new HqError("APPROVAL_REQUIRED", `${what} needs a passkey confirmation`, {
    fix: "Confirm it in the HQ browser tab with your passkey (Windows Hello, Touch ID or a security key).",
  });

const TransportsSchema = z.array(z.string().max(32)).max(16);

interface PinnedKey {
  credentialId: string;
  publicKey: string;
  transports: string[];
  fingerprint: string;
}

/** Stored transports, or none when the column holds anything unexpected. */
const parseTransports = (raw: string | null): string[] => {
  if (raw === null) return [];
  try {
    const parsed = TransportsSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : [];
  } catch {
    return [];
  }
};

/** The fields that make a passkey a passkey: any change outside HQ is tampering. */
const fingerprint = (r: PasskeyRow): string => `${r.id}\u0000${r.credentialId}\u0000${r.publicKey}`;

/** What HQ remembers of a passkey it registered. */
const pin = (r: PasskeyRow): PinnedKey => ({
  credentialId: r.credentialId,
  publicKey: r.publicKey,
  transports: parseTransports(r.transports),
  fingerprint: fingerprint(r),
});

/**
 * Passkey approvals (OQ-13, ADR 0011). Every approval point is confirmed with a WebAuthn assertion
 * with user verification on the user's device. Challenges are single-use, expire in 5 minutes and are
 * bound to one decision (payload and merge head included). The passkey list is pinned in memory: if
 * global.db changes outside HQ (an agent inserting its own key), every approval is refused until the
 * user resets passkeys — a tamper alarm, not a boundary, in Lite mode (ADR 0011).
 */
export const createApprovalService = (deps: {
  store: PasskeyStore;
  clock: Clock;
  /** The daemon's port: the expected WebAuthn origin is http://localhost:<port>. */
  port: () => number;
  logger?: Logger;
}): ApprovalService => {
  const { store, clock, logger } = deps;
  const origin = (): string => `http://${RP_ID}:${String(deps.port())}`;
  const now = (): number => clock.now().getTime();
  /**
   * The passkeys HQ knows, keyed by credential id: loaded at start, changed only by register and
   * reset. Verification uses the public key pinned here, never one read back from the database.
   */
  let pinned = new Map<string, PinnedKey>(store.all().map((r) => [r.credentialId, pin(r)]));
  let alarm = false;
  const pending = new Map<
    string,
    { challenge: string; binding: ApprovalBinding; expiresAt: number }
  >();
  const registrations = new Map<
    string,
    { challenge: string; expiresAt: number; approved: boolean }
  >();

  const checkTampering = (): void => {
    if (alarm) return;
    const rows = store.all();
    const same =
      rows.length === pinned.size &&
      rows.every((r) => pinned.get(r.credentialId)?.fingerprint === fingerprint(r));
    if (!same) {
      alarm = true;
      logger?.error(
        { known: pinned.size, found: rows.length },
        "passkey list changed outside HQ; approvals frozen",
      );
    }
  };
  const tamperError = () =>
    new HqError(
      "FORBIDDEN",
      "HQ's passkey list was changed outside HQ, so every approval is frozen",
      {
        fix: "Stop the agents, check this machine, then run npx kdsah-hq passkeys reset and add your passkey again.",
      },
    );
  const evictOldest = (map: Map<string, unknown>, max: number) => {
    while (map.size > max) map.delete(map.keys().next().value ?? "");
  };
  const prune = () => {
    for (const [id, p] of pending) if (p.expiresAt < now()) pending.delete(id);
    for (const [id, r] of registrations) if (r.expiresAt < now()) registrations.delete(id);
    evictOldest(pending, MAX_PENDING);
    evictOldest(registrations, MAX_REGISTRATIONS);
  };
  /** The registration rule: with a passkey, only an approved slot; without one, no agent alive. */
  const ruleHolds = (approved: boolean, agentsAlive: boolean): boolean =>
    service.hasPasskey() ? approved : !agentsAlive;

  const service: ApprovalService = {
    hasPasskey: () => pinned.size > 0,
    tampered: () => {
      checkTampering();
      return alarm;
    },

    list: () =>
      store
        .all()
        .filter((r) => pinned.has(r.credentialId))
        .map((r) => ({
          id: r.id,
          name: r.name,
          createdAt: r.createdAt,
          ...(r.lastUsedAt === null ? {} : { lastUsedAt: r.lastUsedAt }),
        })),

    async registrationOptions({ agentsAlive, approval }) {
      if (service.tampered()) throw tamperError();
      let approved = false;
      if (service.hasPasskey()) {
        await service.verify(approval, { kind: "add-passkey" });
        approved = true;
      } else if (agentsAlive) {
        throw new HqError(
          "CONFLICT",
          "The first passkey can be added only while no agent is running",
          {
            fix: "Stop the project's agents (npx kdsah-hq stop), add the passkey, then start them again.",
          },
        );
      }
      prune();
      const options = await generateRegistrationOptions({
        rpName: "KDSah-HQ",
        rpID: RP_ID,
        userName: "kdsah-hq-user",
        userDisplayName: "KDSah-HQ",
        attestationType: "none",
        authenticatorSelection: { userVerification: "required", residentKey: "preferred" },
        excludeCredentials: [...pinned.keys()].map((id) => ({ id })),
      });
      const registrationId = newOpaqueId("reg");
      registrations.set(registrationId, {
        challenge: options.challenge,
        expiresAt: now() + CHALLENGE_TTL_MS,
        approved,
      });
      evictOldest(registrations, MAX_REGISTRATIONS);
      return { registrationId, options };
    },

    async register({ registrationId, response, name, agentsAlive }) {
      if (service.tampered()) throw tamperError();
      const slot = registrations.get(registrationId);
      registrations.delete(registrationId);
      if (slot === undefined || slot.expiresAt < now()) {
        throw new HqError("APPROVAL_REQUIRED", "Ask for new passkey options first; these expired");
      }
      const changed = () =>
        new HqError(
          "CONFLICT",
          "The passkey rule changed since these options were issued; start again",
        );
      // The rule again, now: someone may have registered meanwhile, or an agent may have started.
      if (!ruleHolds(slot.approved, agentsAlive)) throw changed();
      const result = await verifyRegistrationResponse({
        response,
        expectedChallenge: slot.challenge,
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
      // And once more after the await: another registration may have finished while this one verified.
      if (service.tampered()) throw tamperError();
      if (!ruleHolds(slot.approved, agentsAlive)) throw changed();
      const { credential } = result.registrationInfo;
      const row: PasskeyRow = {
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
      pinned = new Map(pinned).set(row.credentialId, pin(row));
      logger?.warn({ passkeyId: row.id, name: row.name }, "passkey added");
      return { id: row.id, name: row.name, createdAt: row.createdAt };
    },

    async approvalOptions(binding) {
      if (service.tampered()) throw tamperError();
      if (!service.hasPasskey()) {
        throw new HqError("APPROVAL_REQUIRED", "No passkey is registered yet", {
          fix: "Open HQ in your browser and add a passkey (Windows Hello, Touch ID or a security key).",
        });
      }
      prune();
      // One open challenge per decision: asking again replaces it.
      const key = bindingKey(binding);
      for (const [id, p] of pending) if (bindingKey(p.binding) === key) pending.delete(id);
      const challengeId = newOpaqueId("apr");
      const options = await generateAuthenticationOptions({
        rpID: RP_ID,
        challenge: randomBytes(32).toString("base64url"),
        userVerification: "required",
        allowCredentials: [...pinned.values()].map((p) => ({
          id: p.credentialId,
          ...(p.transports.length === 0 ? {} : { transports: p.transports }),
        })),
      });
      pending.set(challengeId, {
        challenge: options.challenge,
        binding,
        expiresAt: now() + CHALLENGE_TTL_MS,
      });
      evictOldest(pending, MAX_PENDING);
      return { challengeId, options };
    },

    async verify(proof, binding) {
      const what =
        binding.kind === "action"
          ? "This decision"
          : binding.kind === "settings"
            ? "This settings change"
            : binding.kind === "stack-domains"
              ? "Allowing these domains"
              : binding.kind === "approval-policy"
                ? "Changing how long a passkey approval lasts"
                : "Adding a passkey";
      if (service.tampered()) throw tamperError();
      if (proof === undefined) throw required(what);
      const entry = pending.get(proof.challengeId);
      pending.delete(proof.challengeId); // single use, even when the check fails
      if (
        entry === undefined ||
        entry.expiresAt < now() ||
        bindingKey(entry.binding) !== bindingKey(binding)
      ) {
        throw required(what);
      }
      const key = pinned.get(proof.response.id);
      if (key === undefined) throw required(what);
      // Only the signature counter comes from the database; a missing row is tampering.
      const row = store.byCredentialId(key.credentialId);
      if (row === undefined) {
        checkTampering();
        throw tamperError();
      }
      const { authenticatorAttachment, response: assertion, ...rest } = proof.response;
      const { userHandle, ...signed } = assertion;
      const response: AuthenticationResponseJSON = {
        ...rest,
        response: { ...signed, ...(userHandle === undefined ? {} : { userHandle }) },
        ...(authenticatorAttachment === undefined ? {} : { authenticatorAttachment }),
      };
      const result = await verifyAuthenticationResponse({
        response,
        expectedChallenge: entry.challenge,
        expectedOrigin: origin(),
        expectedRPID: RP_ID,
        requireUserVerification: true,
        credential: {
          id: key.credentialId,
          publicKey: new Uint8Array(Buffer.from(key.publicKey, "base64url")),
          counter: row.counter,
          ...(key.transports.length === 0 ? {} : { transports: key.transports }),
        },
      }).catch((error: unknown) => {
        logger?.debug({ err: error }, "passkey approval failed verification");
        return { verified: false as const, authenticationInfo: undefined };
      });
      if (!result.verified) throw required(what);
      store.touch(row.id, result.authenticationInfo.newCounter, clock.now().toISOString());
      return { passkeyId: row.id };
    },

    reset: () => {
      store.clear();
      pinned = new Map();
      alarm = false;
      pending.clear();
      registrations.clear();
      logger?.warn("every passkey was removed (passkeys reset)");
    },
  };
  return service;
};
