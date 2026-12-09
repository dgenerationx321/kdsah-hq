import { PASSKEY_WINDOW_MS, type Clock, type PasskeyWindow } from "@kdsah-hq/shared";
import type { ApprovalBinding, ApprovalService } from "./approval-service.js";

/**
 * How long one passkey approval lasts (OQ-36, ADR 0082, the user's choice). After a passkey confirms a
 * decision, the next decisions inside the window need none; with `never`, none ever does. Adding a
 * passkey and changing this setting always need it, and nothing is skipped while the passkey list looks
 * tampered with. The window lives in the daemon's memory only (a restart asks again) and is never
 * written to disk.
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
  /** The setting and whether a window is open now. */
  windowState(): PasskeyWindowState;
  /** Forgets an open window (the setting changed). */
  closeWindow(): void;
};

export const withPasskeyWindow = (
  inner: ApprovalService,
  deps: { window: () => PasskeyWindow; clock: Clock },
): WindowedApprovals => {
  let openUntil = 0;
  let lastPasskeyId: string | undefined;
  const now = (): number => deps.clock.now().getTime();
  /** No passkey is needed for this decision now. */
  const skips = (binding: ApprovalBinding): boolean => {
    if (!covered(binding) || inner.tampered() || !inner.hasPasskey()) return false;
    return deps.window() === "never" || now() < openUntil;
  };
  return {
    hasPasskey: () => inner.hasPasskey(),
    tampered: () => inner.tampered(),
    list: () => inner.list(),
    registrationOptions: (input) => inner.registrationOptions(input),
    register: (input) => inner.register(input),
    reset: () => {
      openUntil = 0;
      inner.reset();
    },
    approvalOptions(binding) {
      if (skips(binding)) return Promise.resolve({ skip: true as const });
      return inner.approvalOptions(binding);
    },
    async verify(proof, binding) {
      if (proof === undefined && skips(binding)) {
        // The audit names how it was let through: the user's "never", or the window of a passkey.
        const how = deps.window() === "never" ? "policy:never" : `window:${lastPasskeyId ?? "?"}`;
        return { passkeyId: how };
      }
      const confirmed = await inner.verify(proof, binding);
      if (covered(binding)) {
        lastPasskeyId = confirmed.passkeyId;
        const length = PASSKEY_WINDOW_MS[deps.window()];
        openUntil = Number.isFinite(length) ? now() + length : 0;
      }
      return confirmed;
    },
    windowState() {
      const window = deps.window();
      const open = window !== "never" && window !== "always" && now() < openUntil;
      return { window, ...(open ? { openUntil: new Date(openUntil).toISOString() } : {}) };
    },
    closeWindow() {
      openUntil = 0;
    },
  };
};
