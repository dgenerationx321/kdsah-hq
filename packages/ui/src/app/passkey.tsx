import { useCallback, useRef, useState } from "react";
import type { ApprovalProof } from "@kdsah-hq/shared";
import { Button, type ButtonVariant } from "../components/Button.js";
import { ApiError, type Api } from "../data/api.js";
import {
  confirmWithPasskey,
  isCancelled,
  passkeySupport,
  type ApprovalRequest,
  type PasskeySupport,
} from "../data/passkey.js";
import { useHq } from "../data/react.js";
import { errorText, type ErrorText } from "./errors.js";
import { useT } from "./prefs.js";

/** Where one confirmation is: waiting on the device, sending the decision, finished, or why it stopped. */
export type PasskeyPhase = "idle" | "device" | "sending" | "done" | "cancelled" | "error";

export interface PasskeyAction {
  phase: PasskeyPhase;
  error?: ErrorText;
  busy: boolean;
  /**
   * Confirms `request` with the passkey, then sends the decision with the proof. Resolves to the
   * decision's answer, or undefined when it was cancelled or failed (the hook holds the reason).
   */
  run<R>(
    request: ApprovalRequest,
    send: (api: Api, proof: ApprovalProof | undefined) => Promise<R>,
  ): Promise<R | undefined>;
  reset(): void;
}

/** HQ refused because this decision needs a passkey confirmation (not any other refusal). */
const needsConfirmation = (e: unknown): boolean =>
  e instanceof ApiError &&
  e.code === "APPROVAL_REQUIRED" &&
  e.message.endsWith("needs a passkey confirmation");

/** This browser cannot answer a challenge HQ asked for. */
class Unsupported extends Error {
  constructor(readonly support: Exclude<PasskeySupport, "ok">) {
    super(support);
  }
}

/**
 * The one passkey ceremony every approval button uses (phase-3.md §3 "Approvals", ADR 0011): ask HQ for
 * a challenge bound to exactly this decision, confirm it on the device, send the decision with the
 * proof. A cancelled prompt is "try again", never an error; one run at a time.
 */
export const usePasskeyAction = (): PasskeyAction => {
  const hq = useHq();
  const t = useT();
  const [phase, setPhase] = useState<PasskeyPhase>("idle");
  const [error, setError] = useState<ErrorText>();
  const running = useRef(false);

  const run = useCallback(
    async <R,>(
      request: ApprovalRequest,
      send: (api: Api, proof: ApprovalProof | undefined) => Promise<R>,
    ): Promise<R | undefined> => {
      if (running.current) return undefined;
      const api = hq.api();
      if (api === undefined) {
        setPhase("error");
        setError({ lead: t("app.noToken") });
        return undefined;
      }
      running.current = true;
      setError(undefined);
      setPhase("sending");
      // The device is checked and asked only when HQ wants a confirmation: inside the user's passkey
      // window no prompt shows (ADR 0082).
      const confirm = () =>
        confirmWithPasskey(api, request, undefined, () => {
          const support = passkeySupport();
          if (support !== "ok") throw new Unsupported(support);
          setPhase("device");
        });
      try {
        const proof = await confirm();
        setPhase("sending");
        let answer: R;
        try {
          answer = await send(api, proof);
        } catch (e) {
          // The window ended between the two calls: ask once more, now with a confirmation.
          if (proof !== undefined || !needsConfirmation(e)) {
            throw e;
          }
          const again = await confirm();
          setPhase("sending");
          answer = await send(api, again);
        }
        setPhase("done");
        return answer;
      } catch (e) {
        if (e instanceof Unsupported) {
          setPhase("error");
          setError({
            lead: t(e.support === "notLocalhost" ? "passkey.notLocalhost" : "passkey.unsupported"),
          });
        } else if (isCancelled(e)) {
          setPhase("cancelled");
        } else {
          setPhase("error");
          setError(errorText(t, e));
        }
        return undefined;
      } finally {
        running.current = false;
      }
    },
    [hq, t],
  );

  const reset = useCallback(() => {
    setPhase("idle");
    setError(undefined);
  }, []);

  return {
    phase,
    busy: phase === "device" || phase === "sending",
    run,
    reset,
    ...(error === undefined ? {} : { error }),
  };
};

/** The status line under passkey buttons: what to do now, or what went wrong (announced politely). */
export const PasskeyStatus = ({ action }: { action: PasskeyAction }) => {
  const t = useT();
  const text =
    action.phase === "device"
      ? t("passkey.device")
      : action.phase === "sending"
        ? t("passkey.sending")
        : action.phase === "cancelled"
          ? t("passkey.cancelled")
          : undefined;
  return (
    <div className="flex flex-col gap-1 text-sm">
      <div className="min-h-5" role="status" aria-live="polite">
        {text === undefined ? null : <p className="text-text-muted">{text}</p>}
      </div>
      {action.phase === "error" && action.error !== undefined ? (
        <ErrorNote error={action.error} alert />
      ) : null}
    </div>
  );
};

/** An error as a lead sentence and HQ's own detail; `alert` announces it at once (a failed action). */
export const ErrorNote = ({ error, alert = false }: { error: ErrorText; alert?: boolean }) => (
  <p className="text-sm text-danger" data-testid="error-note" role={alert ? "alert" : undefined}>
    <span className="font-medium">{error.lead}</span>
    {error.detail === undefined ? null : (
      <span className="block text-xs text-text-muted" lang="en">
        {error.detail}
      </span>
    )}
  </p>
);

/** A decision button that confirms with the passkey; the label names the decision exactly. */
export const PasskeyButton = ({
  action,
  label,
  variant = "secondary",
  disabled = false,
  onConfirm,
  testId,
}: {
  action: PasskeyAction;
  label: string;
  variant?: ButtonVariant;
  disabled?: boolean;
  onConfirm: () => void;
  testId?: string;
}) => (
  <Button
    variant={variant}
    disabled={disabled || action.busy}
    aria-busy={action.busy}
    onClick={onConfirm}
    {...(testId === undefined ? {} : { "data-testid": testId })}
  >
    {label}
  </Button>
);
