import { HqError } from "@kdsah-hq/shared";

export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** A step that cannot succeed as written (or was refused by HQ); never retried. */
export class ScriptError extends HqError {
  constructor(message: string) {
    super("VALIDATION_FAILED", message);
    this.name = "ScriptError";
  }
}

/**
 * Only "HQ is unreachable" is worth retrying (the daemon may be restarting). HTTP 4xx answers, MCP
 * protocol errors and refused tools fail at once, so a bad token shows up immediately.
 */
export const isUnreachable = (error: unknown): boolean => {
  if (error instanceof HqError) return false;
  const status = (error as { code?: unknown }).code;
  if (typeof status === "number" && status >= 400 && status < 500) return false;
  if (typeof status === "number" && status >= 500) return true;
  const cause = error instanceof Error && error.cause instanceof Error ? error.cause.message : "";
  const text = `${error instanceof Error ? error.message : String(error)} ${cause}`;
  return /fetch failed|ECONNREFUSED|ECONNRESET|EPIPE|socket hang up|ETIMEDOUT|terminated|other side closed/i.test(
    text,
  );
};
