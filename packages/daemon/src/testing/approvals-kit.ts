import type {
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
} from "@simplewebauthn/server";
import type { RunningDaemon } from "../lifecycle/daemon.js";
import type { createHarness } from "./harness.js";
import { createTestAuthenticator, type TestAuthenticator } from "./test-authenticator.js";

type Harness = ReturnType<typeof createHarness>;

/**
 * Registers a software passkey with the daemon (no agent may be running yet, ADR 0011). Test-only:
 * the product only ever accepts passkeys from the user's own authenticator.
 */
export const addPasskey = async (h: Harness, daemon: RunningDaemon): Promise<TestAuthenticator> => {
  const auth = createTestAuthenticator({ origin: `http://localhost:${String(daemon.port)}` });
  const { registrationId, options } = (await (
    await h.api(daemon, "/api/passkeys/options", { body: {} })
  ).json()) as { registrationId: string; options: PublicKeyCredentialCreationOptionsJSON };
  const res = await h.api(daemon, "/api/passkeys", {
    body: { registrationId, name: "Test passkey", response: auth.register(options) },
  });
  if (res.status !== 201) throw new Error(`passkey registration failed: ${await res.text()}`);
  return auth;
};

/** Resolves an Inbox item with a passkey confirmation for exactly that decision. */
export const resolveAction = async (
  h: Harness,
  daemon: RunningDaemon,
  auth: TestAuthenticator,
  projectId: string,
  actionId: string,
  body: { decision: "approve" | "edit" | "deny" | "answer"; payload?: unknown },
): Promise<Response> => {
  const asked = await h.api(daemon, "/api/approvals/options", {
    body: { projectId, actionId, ...body },
  });
  // No challenge for a missing or resolved item: that answer is the result.
  if (!asked.ok) return asked;
  const answer = (await asked.json()) as
    { challengeId: string; options: PublicKeyCredentialRequestOptionsJSON } | { skip: true };
  // The user's passkey window covers it (ADR 0082): sent without a confirmation.
  if ("skip" in answer) {
    return h.api(daemon, `/api/projects/${projectId}/actions/${actionId}`, { body });
  }
  const { challengeId, options } = answer;
  return h.api(daemon, `/api/projects/${projectId}/actions/${actionId}`, {
    body: { ...body, approval: { challengeId, response: auth.assert(options) } },
  });
};

/**
 * Changes a project's settings (ADR 0043); with `auth`, a widening change is confirmed with the passkey
 * bound to exactly that change. Returns the PUT's response.
 */
export const putSettings = async (
  h: Harness,
  daemon: RunningDaemon,
  projectId: string,
  settings: unknown,
  auth?: TestAuthenticator,
  acceptFileHash?: string,
): Promise<Response> => {
  const extra = acceptFileHash === undefined ? {} : { acceptFileHash };
  const plain = await h.api(daemon, `/api/projects/${projectId}/settings`, {
    method: "PUT",
    body: { settings, ...extra },
  });
  if (plain.status !== 403 || auth === undefined) return plain;
  const asked = await h.api(daemon, "/api/approvals/options", {
    body: { projectId, purpose: "settings", settings },
  });
  if (!asked.ok) return asked;
  const { challengeId, options } = (await asked.json()) as {
    challengeId: string;
    options: PublicKeyCredentialRequestOptionsJSON;
  };
  return h.api(daemon, `/api/projects/${projectId}/settings`, {
    method: "PUT",
    body: { settings, ...extra, approval: { challengeId, response: auth.assert(options) } },
  });
};

/** Sets how long a passkey approval lasts (ADR 0082), confirmed with `auth` when given. */
export const putPasskeyWindow = async (
  h: Harness,
  daemon: RunningDaemon,
  window: string,
  auth?: TestAuthenticator,
): Promise<Response> => {
  if (auth === undefined) {
    return h.api(daemon, "/api/approvals/policy", { method: "PUT", body: { window } });
  }
  const asked = await h.api(daemon, "/api/approvals/options", {
    body: { purpose: "approval-policy", window },
  });
  if (!asked.ok) return asked;
  const { challengeId, options } = (await asked.json()) as {
    challengeId: string;
    options: PublicKeyCredentialRequestOptionsJSON;
  };
  return h.api(daemon, "/api/approvals/policy", {
    method: "PUT",
    body: { window, approval: { challengeId, response: auth.assert(options) } },
  });
};
