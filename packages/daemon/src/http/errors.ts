import type { FastifyError, FastifyInstance } from "fastify";
import { isHqError, type ErrorBody, type HqErrorCode } from "@kdsah-hq/shared";

const STATUS: Partial<Record<HqErrorCode, number>> = {
  VALIDATION_FAILED: 400,
  CONFIG_INVALID: 400,
  EVENT_INVALID: 400,
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  ILLEGAL_TRANSITION: 409,
  DAEMON_ALREADY_RUNNING: 409,
  DAEMON_STARTING: 409,
  DAEMON_OUTDATED: 409,
  PR_NOT_OPEN: 409,
};

export const statusFor = (code: HqErrorCode): number => STATUS[code] ?? 500;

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
      const body: ErrorBody = { code: "VALIDATION_FAILED", message: error.message };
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
