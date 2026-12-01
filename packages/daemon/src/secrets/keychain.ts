import { HqError, type SecretRef, type SecretStore } from "@kdsah-hq/shared";
import type { SecretRegistry } from "../log/secret-registry.js";

/** The keychain service name every HQ secret is filed under. */
export const KEYCHAIN_SERVICE = "kdsah-hq";

/** How long one keychain call may take (a locked keychain or a pending OS prompt never answers). */
const CALL_TIMEOUT_MS = 10_000;

/** The parts of `@napi-rs/keyring`'s `AsyncEntry` HQ uses (injectable for tests). */
export interface KeychainEntry {
  setPassword(password: string, signal?: AbortSignal): Promise<void>;
  getPassword(signal?: AbortSignal): Promise<string | null>;
  deletePassword(signal?: AbortSignal): Promise<boolean>;
}
export type KeychainEntryCtor = new (
  service: string,
  username: string,
  options?: { linux?: { store?: "secret-service" | "keyutils" } },
) => KeychainEntry;

/**
 * Linux: Secret Service only. The library would otherwise fall back to the kernel keyring, which
 * keeps secrets in memory and loses them on reboot — a silent loss, never acceptable (ADR 0010).
 * The option is ignored on macOS and Windows.
 */
export const ENTRY_OPTIONS = { linux: { store: "secret-service" } } as const;

const FIX: Readonly<Record<string, string>> = {
  linux:
    "Install and unlock a Secret Service keyring (GNOME Keyring or KWallet), or use sbx mode, where Docker keeps the secrets.",
  darwin: "Unlock your login keychain (Keychain Access) and try again.",
  win32: "Check that Windows Credential Manager is available for your account and try again.",
};

const unavailable = (cause: unknown, timedOut = false): HqError =>
  new HqError(
    "SECRETS_UNAVAILABLE",
    timedOut
      ? "The OS keychain did not answer (it may be locked or waiting for a prompt)"
      : "The OS keychain is not available, so HQ cannot keep secrets",
    { fix: FIX[process.platform] ?? "Make an OS keychain available, or use sbx mode.", cause },
  );

const loadAsyncEntry = async (): Promise<KeychainEntryCtor> =>
  (await import("@napi-rs/keyring")).AsyncEntry;

/**
 * The `SecretStore` over the OS keychain (§1.6, §2.2): macOS Keychain, Windows Credential Manager,
 * Secret Service on Linux. There is no fallback — without a keychain HQ refuses to store a secret and
 * says how to fix it (ADR 0010). The native module is loaded on first use, so a missing keychain never
 * stops the daemon from starting; every call has a timeout. Every value read or written is registered
 * for log redaction.
 */
export const createKeychainSecretStore = (options: {
  registry: SecretRegistry;
  service?: string;
  /** Tests inject a fake entry class; production loads `@napi-rs/keyring`. */
  load?: () => Promise<KeychainEntryCtor>;
  timeoutMs?: number;
}): SecretStore => {
  const service = options.service ?? KEYCHAIN_SERVICE;
  const load = options.load ?? loadAsyncEntry;
  const timeoutMs = options.timeoutMs ?? CALL_TIMEOUT_MS;
  let ctor: Promise<KeychainEntryCtor> | undefined;

  const run = async <T>(
    ref: SecretRef,
    work: (entry: KeychainEntry, signal: AbortSignal) => Promise<T>,
  ): Promise<T> => {
    const signal = AbortSignal.timeout(timeoutMs);
    let entry: KeychainEntry;
    try {
      ctor ??= load();
      entry = new (await ctor)(service, ref, ENTRY_OPTIONS);
    } catch (error) {
      ctor = undefined; // try loading again next time
      throw unavailable(error);
    }
    try {
      return await work(entry, signal);
    } catch (error) {
      if (error instanceof HqError) throw error;
      throw unavailable(error, signal.aborted);
    }
  };

  return {
    put: (ref, value) =>
      run(ref, async (entry, signal) => {
        options.registry.add(value);
        await entry.setPassword(value, signal);
      }),
    has: (ref) => run(ref, async (entry, signal) => (await entry.getPassword(signal)) !== null),
    get: (ref) =>
      run(ref, async (entry, signal) => {
        const value = await entry.getPassword(signal);
        if (value === null) return undefined;
        options.registry.add(value);
        return value;
      }),
    delete: (ref) =>
      run(ref, async (entry, signal) => {
        await entry.deletePassword(signal);
      }),
  };
};

/** A `SecretStore` in memory, for tests only. */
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
