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
  const options = (await (
    await h.api(daemon, "/api/passkeys/options", { body: {} })
  ).json()) as PublicKeyCredentialCreationOptionsJSON;
  const res = await h.api(daemon, "/api/passkeys", {
    body: { name: "Test passkey", response: auth.register(options) },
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
  const { challengeId, options } = (await (
    await h.api(daemon, "/api/approvals/options", {
      body: { projectId, actionId, decision: body.decision },
    })
  ).json()) as { challengeId: string; options: PublicKeyCredentialRequestOptionsJSON };
  return h.api(daemon, `/api/projects/${projectId}/actions/${actionId}`, {
    body: { ...body, approval: { challengeId, response: auth.assert(options) } },
  });
};
