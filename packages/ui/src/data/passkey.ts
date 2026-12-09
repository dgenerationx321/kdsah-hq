import type {
  ApprovalProof,
  JsonValue,
  PasskeyWindow,
  ProjectSettings,
  ResolveDecision,
  StackDomainDecision,
} from "@kdsah-hq/shared";
import type { Api } from "./api.js";

/**
 * The passkey ceremony in the browser (ADR 0011, phase-3.md §3 "Approvals"): every approval point and
 * every passkey added after the first is confirmed on the user's device. HQ issues a challenge bound to
 * exactly one decision; the browser answers it with `navigator.credentials`. Nothing secret passes
 * through here: the private key never leaves the authenticator.
 */

/** What a confirmation is for: one Inbox decision, adding a passkey, or a widening settings change. */
export type ApprovalRequest =
  | {
      projectId: string;
      actionId: string;
      decision: ResolveDecision;
      payload?: JsonValue;
      /** For a merge: the head whose diff the user saw (ADR 0051); refused if the PR moved on. */
      head?: string;
    }
  | { purpose: "add-passkey" }
  | { projectId: string; purpose: "settings"; settings: ProjectSettings }
  | { projectId: string; purpose: "stack-domains"; decisions: StackDomainDecision[] }
  /** Changing how long a passkey approval lasts (ADR 0082): always confirmed. */
  | { purpose: "approval-policy"; window: PasskeyWindow };

/** A passkey as `GET /api/passkeys` lists it. */
export interface PasskeySummary {
  id: string;
  name: string;
  createdAt: string;
  lastUsedAt?: string;
}

/** Why this browser cannot confirm, or `ok`. WebAuthn accepts only `localhost` here (ADR 0011). */
export type PasskeySupport = "ok" | "notLocalhost" | "unsupported";

export const passkeySupport = (
  win: { location: { hostname: string }; PublicKeyCredential?: unknown } = window,
): PasskeySupport => {
  if (win.PublicKeyCredential === undefined) return "unsupported";
  return win.location.hostname === "localhost" ? "ok" : "notLocalhost";
};

/** The user closed the device prompt, or it timed out: not an error to report, just "try again". */
export const isCancelled = (error: unknown): boolean =>
  error instanceof Error && (error.name === "NotAllowedError" || error.name === "AbortError");

// --- base64url ---------------------------------------------------------------------------------

export const fromB64url = (value: string): ArrayBuffer => {
  const b64 = value.replace(/-/gu, "+").replace(/_/gu, "/");
  const binary = atob(b64.padEnd(Math.ceil(b64.length / 4) * 4, "="));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
};

export const toB64url = (buffer: ArrayBuffer | ArrayBufferView): string => {
  const bytes =
    buffer instanceof ArrayBuffer
      ? new Uint8Array(buffer)
      : new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/gu, "-").replace(/\//gu, "_").replace(/=+$/u, "");
};

// --- options from the daemon (JSON) → what navigator.credentials takes ---------------------------

interface DescriptorJSON {
  id: string;
  type: "public-key";
  transports?: string[];
}

/** `PublicKeyCredentialCreationOptionsJSON` as the daemon sends it (only the fields read here). */
export interface CreationOptionsJSON {
  challenge: string;
  rp: { id?: string; name: string };
  user: { id: string; name: string; displayName: string };
  pubKeyCredParams: { type: "public-key"; alg: number }[];
  timeout?: number;
  excludeCredentials?: DescriptorJSON[];
  authenticatorSelection?: Record<string, unknown>;
  attestation?: string;
  extensions?: Record<string, unknown>;
}

/** `PublicKeyCredentialRequestOptionsJSON` as the daemon sends it. */
export interface RequestOptionsJSON {
  challenge: string;
  rpId?: string;
  timeout?: number;
  allowCredentials?: DescriptorJSON[];
  userVerification?: string;
  extensions?: Record<string, unknown>;
}

const descriptor = (d: DescriptorJSON): PublicKeyCredentialDescriptor => ({
  type: d.type,
  id: fromB64url(d.id),
  ...(d.transports === undefined ? {} : { transports: d.transports as AuthenticatorTransport[] }),
});

export const toCreationOptions = (o: CreationOptionsJSON): PublicKeyCredentialCreationOptions =>
  ({
    ...o,
    challenge: fromB64url(o.challenge),
    user: { ...o.user, id: fromB64url(o.user.id) },
    excludeCredentials: (o.excludeCredentials ?? []).map(descriptor),
  }) as PublicKeyCredentialCreationOptions;

export const toRequestOptions = (o: RequestOptionsJSON): PublicKeyCredentialRequestOptions =>
  ({
    ...o,
    challenge: fromB64url(o.challenge),
    allowCredentials: (o.allowCredentials ?? []).map(descriptor),
  }) as PublicKeyCredentialRequestOptions;

// --- the credential the device returned → JSON for the daemon ------------------------------------

/** The parts of a `PublicKeyCredential` read here (so tests can pass a plain object). */
export interface CredentialLike {
  id: string;
  rawId: ArrayBuffer;
  type: string;
  authenticatorAttachment?: string | null;
  getClientExtensionResults(): Record<string, unknown>;
  response: {
    clientDataJSON: ArrayBuffer;
    attestationObject?: ArrayBuffer;
    authenticatorData?: ArrayBuffer;
    signature?: ArrayBuffer;
    userHandle?: ArrayBuffer | null;
    getTransports?: () => string[];
  };
}

const attachment = (
  c: CredentialLike,
): { authenticatorAttachment?: "platform" | "cross-platform" } =>
  c.authenticatorAttachment === "platform" || c.authenticatorAttachment === "cross-platform"
    ? { authenticatorAttachment: c.authenticatorAttachment }
    : {};

/** A registration (`create`) as `POST /api/passkeys` takes it. */
export const registrationToJSON = (c: CredentialLike) => {
  const r = c.response;
  if (r.attestationObject === undefined) throw new Error("The device sent no attestation");
  return {
    id: c.id,
    rawId: toB64url(c.rawId),
    type: "public-key" as const,
    clientExtensionResults: c.getClientExtensionResults(),
    ...attachment(c),
    response: {
      clientDataJSON: toB64url(r.clientDataJSON),
      attestationObject: toB64url(r.attestationObject),
      ...(typeof r.getTransports === "function" ? { transports: r.getTransports() } : {}),
    },
  };
};

/** An assertion (`get`) as an `ApprovalProof` response. */
export const assertionToJSON = (c: CredentialLike): ApprovalProof["response"] => {
  const r = c.response;
  if (r.authenticatorData === undefined || r.signature === undefined) {
    throw new Error("The device sent no signature");
  }
  return {
    id: c.id,
    rawId: toB64url(c.rawId),
    type: "public-key",
    clientExtensionResults: c.getClientExtensionResults(),
    ...attachment(c),
    response: {
      clientDataJSON: toB64url(r.clientDataJSON),
      authenticatorData: toB64url(r.authenticatorData),
      signature: toB64url(r.signature),
      ...(r.userHandle === undefined || r.userHandle === null
        ? {}
        : { userHandle: toB64url(r.userHandle) }),
    },
  };
};

// --- the two ceremonies ---------------------------------------------------------------------------

/** The browser's credential calls (injected in tests). */
export interface Credentials {
  create(options: CredentialCreationOptions): Promise<Credential | null>;
  get(options: CredentialRequestOptions): Promise<Credential | null>;
}

const browserCredentials = (): Credentials => navigator.credentials;

/**
 * Asks HQ for a challenge bound to `request`, lets the user confirm it on their device and returns the
 * proof to send with the decision itself. Throws the daemon's `ApiError`, or the browser's
 * `NotAllowedError` when the user cancels (see `isCancelled`).
 */
export const confirmWithPasskey = async (
  api: Api,
  request: ApprovalRequest,
  credentials: Credentials = browserCredentials(),
  /** Called once a challenge came back, before the device is asked (may throw to stop). */
  onChallenge: () => void = () => undefined,
): Promise<ApprovalProof | undefined> => {
  const answer = await api.send<
    { challengeId: string; options: RequestOptionsJSON } | { skip: true }
  >("POST", "/api/approvals/options", request);
  // The user's passkey window (or "never") covers this decision: no prompt, no proof (ADR 0082).
  if ("skip" in answer) return undefined;
  const { challengeId, options } = answer;
  onChallenge();
  const credential = await credentials.get({ publicKey: toRequestOptions(options) });
  if (credential === null) throw new Error("The device returned no passkey");
  return {
    challengeId,
    response: assertionToJSON(credential as unknown as CredentialLike),
  };
};

/**
 * Adds a passkey (ADR 0011): the first needs no approval (and only while no agent runs); every later one
 * is first confirmed with an existing passkey. Returns the new passkey as HQ lists it.
 */
export const registerPasskey = async (
  api: Api,
  name: string,
  hasPasskey: boolean,
  credentials: Credentials = browserCredentials(),
): Promise<PasskeySummary> => {
  const approval = hasPasskey
    ? await confirmWithPasskey(api, { purpose: "add-passkey" }, credentials)
    : undefined;
  const { registrationId, options } = await api.send<{
    registrationId: string;
    options: CreationOptionsJSON;
  }>("POST", "/api/passkeys/options", approval === undefined ? {} : { approval });
  const credential = await credentials.create({ publicKey: toCreationOptions(options) });
  if (credential === null) throw new Error("The device made no passkey");
  return api.send<PasskeySummary>("POST", "/api/passkeys", {
    registrationId,
    name,
    response: registrationToJSON(credential as unknown as CredentialLike),
  });
};
