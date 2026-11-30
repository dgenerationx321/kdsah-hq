import { HQ_ERROR_CODES, HqError, type DaemonJson, type HqErrorCode } from "@kdsah-hq/shared";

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
  return { status: response.status, body: text === "" ? undefined : (JSON.parse(text) as unknown) };
};

const isCode = (value: unknown): value is HqErrorCode =>
  typeof value === "string" && (HQ_ERROR_CODES as readonly string[]).includes(value);

/** Turns an error response into the daemon's own `HqError` (message + fix). */
export const errorFrom = (response: DaemonResponse): HqError => {
  const body = response.body as { code?: unknown; message?: unknown; fix?: unknown } | undefined;
  const message =
    typeof body?.message === "string"
      ? body.message
      : `The daemon answered ${String(response.status)}`;
  return new HqError(isCode(body?.code) ? body.code : "INTERNAL", message, {
    ...(typeof body?.fix === "string" ? { fix: body.fix } : {}),
  });
};

/** Calls the daemon and returns the body of a 2xx answer, or throws its error. */
export const callOk = async <T>(
  info: DaemonJson,
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<T> => {
  const response = await callDaemon(info, path, init);
  if (response.status >= 300) throw errorFrom(response);
  return response.body as T;
};
