import type { FastifyError, FastifyInstance } from "fastify";
import { isHqError, type ErrorBody, type HqErrorCode } from "@kdsah-hq/shared";

const STATUS: Partial<Record<HqErrorCode, number>> = {
  VALIDATION_FAILED: 400,
  CONFIG_INVALID: 400,
  EVENT_INVALID: 400,
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  APPROVAL_REQUIRED: 403,
  SECRETS_UNAVAILABLE: 503,
  PREREQUISITE_MISSING: 503,
  PROVIDER_RATE_LIMITED: 503,
  NOT_FOUND: 404,
  METHOD_NOT_ALLOWED: 405,
  CONFLICT: 409,
  ILLEGAL_TRANSITION: 409,
  DAEMON_ALREADY_RUNNING: 409,
  DAEMON_STARTING: 409,
  DAEMON_OUTDATED: 409,
  PR_NOT_OPEN: 409,
  // Telegram (or another notifier) failed or refused the bot token: never a 401, which signs the browser out.
  NOTIFY_FAILED: 502,
  DAEMON_UNRESPONSIVE: 409,
  REQUEST_TOO_LARGE: 413,
  UNSUPPORTED_MEDIA_TYPE: 415,
};

export const statusFor = (code: HqErrorCode): number => STATUS[code] ?? 500;

/** Framework 4xx errors (bad JSON, body too large, wrong content type) get a matching code. */
const clientErrorCode = (status: number): HqErrorCode => {
  if (status === 404 || status === 405) return "NOT_FOUND";
  if (status === 413) return "REQUEST_TOO_LARGE";
  if (status === 415) return "UNSUPPORTED_MEDIA_TYPE";
  return "VALIDATION_FAILED";
};

/**
 * Every error leaves the API as `{ code, message, fix? }` (§2.8). `HqError` messages are written for
 * people, so they are shown; anything else becomes a generic 500 and its details stay in the log.
 */
export const registerErrorHandling = (app: FastifyInstance): void => {
  app.setErrorHandler((error: FastifyError | Error, request, reply) => {
    if (isHqError(error)) {
      const status = statusFor(error.code);
      if (status >= 500) request.log.error({ err: error }, "request failed");
      const body: ErrorBody = {
        code: error.code,
        message: error.message,
        ...(error.fix === undefined ? {} : { fix: error.fix }),
      };
      return reply.code(status).send(body);
    }
    const status =
      "statusCode" in error && typeof error.statusCode === "number" ? error.statusCode : 500;
    if (status < 500) {
      const body: ErrorBody = { code: clientErrorCode(status), message: error.message };
      return reply.code(status).send(body);
    }
    request.log.error({ err: error }, "unexpected error");
    const body: ErrorBody = {
      code: "INTERNAL",
      message: "Something went wrong inside KDSah-HQ. The daemon log has the details.",
    };
    return reply.code(500).send(body);
  });

  app.setNotFoundHandler((request, reply) => {
    const body: ErrorBody = {
      code: "NOT_FOUND",
      message: `No such route: ${request.method} ${request.url}`,
    };
    return reply.code(404).send(body);
  });
};
