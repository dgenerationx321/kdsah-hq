import type { Page } from "@playwright/test";

/**
 * Gives the page's browser the user's passkey (the one global-setup registered) through Chrome's
 * virtual authenticator (CDP `WebAuthn`): a platform authenticator with user verification that answers
 * every prompt by itself, so approvals run the real WebAuthn ceremony end to end. Returns how many
 * times it has signed, for asserting that a confirmation really happened.
 */
export const usePasskey = async (
  page: Page,
): Promise<{ addEmptyDevice: () => Promise<void>; signCount: () => Promise<number> }> => {
  const raw = process.env.HQ_E2E_PASSKEY;
  if (raw === undefined) throw new Error("global-setup did not set HQ_E2E_PASSKEY");
  const key = JSON.parse(raw) as { credentialId: string; privateKey: string; signCount: number };
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
  await cdp.send("WebAuthn.addCredential", {
    authenticatorId,
    credential: {
      credentialId: key.credentialId,
      isResidentCredential: false,
      rpId: "localhost",
      privateKey: key.privateKey,
      // Tenths of a second since 2026: above every count an earlier test left, so HQ's counter check
      // (a cloned key signs with a lower count) passes in any order. Fits the 32-bit counter for years.
      signCount: key.signCount + Math.floor((Date.now() - Date.UTC(2026, 0, 1)) / 100),
    },
  });
  return {
    /** A second device with no passkey yet (a phone, a security key): where a new passkey is made. */
    addEmptyDevice: async () => {
      await cdp.send("WebAuthn.addVirtualAuthenticator", {
        options: {
          protocol: "ctap2",
          transport: "usb",
          hasResidentKey: true,
          hasUserVerification: true,
          isUserVerified: true,
          automaticPresenceSimulation: true,
        },
      });
    },
    signCount: async () => {
      const { credentials } = await cdp.send("WebAuthn.getCredentials", { authenticatorId });
      return credentials.find((c) => c.credentialId === key.credentialId)?.signCount ?? 0;
    },
  };
};
