import { PASSKEY_WINDOW_MS, type Clock, type PasskeyWindow } from "@kdsah-hq/shared";
import type { ApprovalBinding, ApprovalService } from "./approval-service.js";

/**
 * How long one passkey approval lasts (OQ-36, ADR 0082, the user's choice). After a passkey confirms a
 * decision, the next decisions inside the window need none; with `never`, none ever does. Adding a
 * passkey and changing this setting always need it, and nothing is skipped while the passkey list looks
 * tampered with.
 *
 * The setting is read once at start and pinned here, like the passkey list (ADR 0011 §5): a running
 * daemon changes it only through `setWindow`, which the passkey-confirmed route calls, so an agent that
 * edits `settings.json` changes nothing until the next restart (Lite's stated limit, ADR 0082). The open
 * window lives in memory only.
 */

/** The decisions the window covers: approval points, settings that widen, allowed stack domains. */
const covered = (binding: ApprovalBinding): boolean =>
  binding.kind === "action" || binding.kind === "settings" || binding.kind === "stack-domains";

export interface PasskeyWindowState {
  window: PasskeyWindow;
  /** Until when no passkey is asked (ISO), while a window is open; absent otherwise. */
  openUntil?: string;
}

export type WindowedApprovals = Omit<ApprovalService, "approvalOptions"> & {
  /** A challenge, or `skip` when the window (or `never`) covers this decision now. */
  approvalOptions(
    binding: ApprovalBinding,
  ): ReturnType<ApprovalService["approvalOptions"]> | Promise<{ skip: true }>;
  /** True when this decision needs no passkey now (the window or `never` covers it). */
  skips(binding: ApprovalBinding): boolean;
  /** The setting and whether a window is open now. */
  windowState(): PasskeyWindowState;
  /**
   * Changes the setting (the caller has verified the passkey for exactly this value) and closes any
   * open window, then saves it. The change holds in this run even when the file cannot be written
   * (false), so a broken settings file never keeps the user from asking for the passkey again.
   */
  setWindow(window: PasskeyWindow): boolean;
};

export const withPasskeyWindow = (
  inner: ApprovalService,
  deps: {
    /** The saved setting, read once now. */
    initial: PasskeyWindow;
    /** Saves a changed setting (settings.json). */
    persist: (window: PasskeyWindow) => void;
    clock: Clock;
  },
): WindowedApprovals => {
  let setting = deps.initial;
  let openUntil = 0;
  let lastPasskeyId: string | undefined;
  const now = (): number => deps.clock.now().getTime();
  /** No passkey is needed for this decision now. */
  const skips = (binding: ApprovalBinding): boolean => {
    if (!covered(binding) || inner.tampered() || !inner.hasPasskey()) return false;
    return setting === "never" || now() < openUntil;
  };
  const forget = (window: PasskeyWindow): void => {
    setting = window;
    openUntil = 0;
    lastPasskeyId = undefined;
  };
  return {
    hasPasskey: () => inner.hasPasskey(),
    tampered: () => inner.tampered(),
    list: () => inner.list(),
    registrationOptions: (input) => inner.registrationOptions(input),
    register: (input) => inner.register(input),
    reset: () => {
      inner.reset();
      // Forgetting every passkey also forgets the trade made with them: back to every time, even when
      // the settings file cannot be written.
      forget("always");
      try {
        deps.persist("always");
      } catch {
        // Still every time in this run; the next start reads the file again.
      }
    },
    approvalOptions(binding) {
      if (skips(binding)) return Promise.resolve({ skip: true as const });
      return inner.approvalOptions(binding);
    },
    async verify(proof, binding) {
      if (proof === undefined && skips(binding)) {
        // The audit names how it was let through: the user's "never", or the window of a passkey.
        const how = setting === "never" ? "policy:never" : `window:${lastPasskeyId ?? "?"}`;
        return { passkeyId: how };
      }
      const confirmed = await inner.verify(proof, binding);
      if (covered(binding)) {
        lastPasskeyId = confirmed.passkeyId;
        const length = PASSKEY_WINDOW_MS[setting];
        openUntil = Number.isFinite(length) ? now() + length : 0;
      }
      return confirmed;
    },
    skips,
    windowState() {
      const open = setting !== "never" && setting !== "always" && now() < openUntil;
      return { window: setting, ...(open ? { openUntil: new Date(openUntil).toISOString() } : {}) };
    },
    setWindow(window) {
      forget(window);
      try {
        deps.persist(window);
        return true;
      } catch {
        return false;
      }
    },
  };
};
