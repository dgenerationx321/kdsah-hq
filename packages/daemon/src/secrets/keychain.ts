import { HqError, type SecretRef, type SecretStore } from "@kdsah-hq/shared";
import type { SecretRegistry } from "../log/secret-registry.js";

/** The keychain service name every HQ secret is filed under. */
export const KEYCHAIN_SERVICE = "kdsah-hq";

type AsyncEntryCtor = new (
  service: string,
  username: string,
) => {
  setPassword(password: string): Promise<void>;
  getPassword(): Promise<string | null>;
  deletePassword(): Promise<boolean>;
};

const FIX: Readonly<Record<string, string>> = {
  linux:
    "Install and unlock a Secret Service keyring (GNOME Keyring or KWallet), or use sbx mode, where Docker keeps the secrets.",
  darwin: "Unlock your login keychain (Keychain Access) and try again.",
  win32: "Check that Windows Credential Manager is available for your account and try again.",
};

const unavailable = (cause: unknown): HqError =>
  new HqError(
    "SECRETS_UNAVAILABLE",
    "The OS keychain is not available, so HQ cannot keep secrets",
    {
      fix: FIX[process.platform] ?? "Make an OS keychain available, or use sbx mode.",
      cause,
    },
  );

/**
 * The `SecretStore` over the OS keychain (§1.6, §2.2): macOS Keychain, Windows Credential Manager,
 * Secret Service on Linux. There is no plaintext fallback — without a keychain HQ refuses to store a
 * secret and says how to fix it (ADR 0010). The native module is loaded on first use, so a missing
 * keychain never stops the daemon from starting. Every value read or written is registered for log
 * redaction.
 */
export const createKeychainSecretStore = (options: {
  registry: SecretRegistry;
  service?: string;
}): SecretStore => {
  const service = options.service ?? KEYCHAIN_SERVICE;
  let ctor: Promise<AsyncEntryCtor> | undefined;
  const entry = async (ref: SecretRef) => {
    ctor ??= import("@napi-rs/keyring").then((m) => m.AsyncEntry as unknown as AsyncEntryCtor);
    try {
      return new (await ctor)(service, ref);
    } catch (error) {
      ctor = undefined;
      throw unavailable(error);
    }
  };
  const run = async <T>(work: () => Promise<T>): Promise<T> => {
    try {
      return await work();
    } catch (error) {
      if (error instanceof HqError) throw error;
      throw unavailable(error);
    }
  };
  return {
    put: (ref, value) =>
      run(async () => {
        options.registry.add(value);
        await (await entry(ref)).setPassword(value);
      }),
    has: (ref) => run(async () => (await (await entry(ref)).getPassword()) !== null),
    get: (ref) =>
      run(async () => {
        const value = await (await entry(ref)).getPassword();
        if (value === null) return undefined;
        options.registry.add(value);
        return value;
      }),
    delete: (ref) =>
      run(async () => {
        await (await entry(ref)).deletePassword();
      }),
  };
};

/** A `SecretStore` in memory: tests and machines without a keychain in tests only. */
export const createMemorySecretStore = (registry?: SecretRegistry): SecretStore => {
  const values = new Map<string, string>();
  return {
    put: (ref, value) => {
      registry?.add(value);
      values.set(ref, value);
      return Promise.resolve();
    },
    has: (ref) => Promise.resolve(values.has(ref)),
    get: (ref) => Promise.resolve(values.get(ref)),
    delete: (ref) => {
      values.delete(ref);
      return Promise.resolve();
    },
  };
};
