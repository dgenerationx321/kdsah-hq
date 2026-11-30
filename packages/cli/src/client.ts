import type { z } from "zod";
import { ErrorBodySchema, HqError, type DaemonJson } from "@kdsah-hq/shared";

export interface DaemonResponse {
  status: number;
  body: unknown;
}

/** Calls the daemon API with this start's local token (from daemon.json). */
export const callDaemon = async (
  info: DaemonJson,
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<DaemonResponse> => {
  const response = await fetch(`http://127.0.0.1:${String(info.port)}${path}`, {
    method: init.method ?? (init.body === undefined ? "GET" : "POST"),
    headers: {
      authorization: `Bearer ${info.localToken}`,
      ...(init.body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    signal: AbortSignal.timeout(30_000),
  });
  const text = await response.text();
  if (text === "") return { status: response.status, body: undefined };
  try {
    return { status: response.status, body: JSON.parse(text) as unknown };
  } catch (cause) {
    throw new HqError(
      "INTERNAL",
      `The daemon sent a reply that is not JSON (${String(response.status)})`,
      {
        cause,
      },
    );
  }
};

/** Turns an error response into the daemon's own `HqError` (message + fix). */
export const errorFrom = (response: DaemonResponse): HqError => {
  const parsed = ErrorBodySchema.safeParse(response.body);
  if (!parsed.success) {
    return new HqError("INTERNAL", `The daemon answered ${String(response.status)}`);
  }
  const { code, message, fix } = parsed.data;
  return new HqError(code, message, fix === undefined ? {} : { fix });
};

/** Validates a daemon reply at the boundary (CLAUDE.md: every HTTP body is checked with zod). */
export const parseReply = <S extends z.ZodType>(
  schema: S,
  response: DaemonResponse,
): z.infer<S> => {
  const parsed = schema.safeParse(response.body);
  if (!parsed.success) {
    throw new HqError("INTERNAL", "The daemon's reply did not have the expected shape", {
      cause: parsed.error,
      fix: "Make sure the CLI and the daemon are the same version: npx kdsah-hq stop, then npx kdsah-hq",
    });
  }
  return parsed.data;
};

/** Calls the daemon and returns the validated body of a 2xx answer, or throws its error. */
export const callOk = async <S extends z.ZodType>(
  schema: S,
  info: DaemonJson,
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<z.infer<S>> => {
  const response = await callDaemon(info, path, init);
  if (response.status >= 300) throw errorFrom(response);
  return parseReply(schema, response);
};
