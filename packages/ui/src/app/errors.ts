import { ApiError } from "../data/api.js";
import type { Messages } from "../i18n/en.js";

/** Daemon error codes the screens explain in the user's language (§2.8 HqError codes). */
const KNOWN = {
  APPROVAL_REQUIRED: "err.APPROVAL_REQUIRED",
  CONFLICT: "err.CONFLICT",
  NOT_FOUND: "err.NOT_FOUND",
  VALIDATION_FAILED: "err.VALIDATION_FAILED",
  FORBIDDEN: "err.FORBIDDEN",
  UNAUTHORIZED: "err.UNAUTHORIZED",
  PROVIDER_RATE_LIMITED: "err.PROVIDER_RATE_LIMITED",
  PR_NOT_OPEN: "err.PR_NOT_OPEN",
  GIT_FAILED: "err.GIT_FAILED",
} as const satisfies Record<string, keyof Messages>;

/** What the screen says about a failure: a lead sentence in the user's language, then HQ's own words. */
export interface ErrorText {
  lead: string;
  /** The daemon's message and fix (English: they name exact things), when it gave one. */
  detail?: string;
}

type T = (key: keyof Messages, vars?: Record<string, string | number>) => string;

/**
 * Explains an error (closes the P3-04 follow-up for daemon messages): a known daemon code gets its
 * translated lead with the daemon's message and fix as detail; a network failure says HQ is not
 * answering; anything else shows its message.
 */
export const errorText = (t: T, error: unknown): ErrorText => {
  if (error instanceof ApiError) {
    const key = (KNOWN as Record<string, keyof Messages | undefined>)[error.code];
    const detail = [error.message, error.fix].filter((x) => x !== undefined && x !== "").join(" ");
    return { lead: t(key ?? "err.other"), ...(detail === "" ? {} : { detail }) };
  }
  if (error instanceof TypeError) return { lead: t("err.network") };
  return {
    lead: t("err.other"),
    detail: error instanceof Error ? error.message : String(error),
  };
};
