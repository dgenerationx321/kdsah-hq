import type { Writable } from "node:stream";
import { pino, type Logger as Pino } from "pino";
import type { Clock, Logger } from "@kdsah-hq/shared";

/** Field paths whose values are always replaced, wherever they appear in a log object (§2.8). */
export const REDACT_PATHS = [
  "token",
  "*.token",
  "localToken",
  "*.localToken",
  "browserToken",
  "*.browserToken",
  "tokenHash",
  "*.tokenHash",
  "authorization",
  "*.authorization",
  "headers.authorization",
  "req.headers.authorization",
  "req.headers.cookie",
  "*.headers.authorization",
  "cookie",
  "*.cookie",
  "password",
  "*.password",
  "secret",
  "*.secret",
  "apiKey",
  "*.apiKey",
];

export interface CreateLoggerOptions {
  stream: Writable;
  clock: Clock;
  level?: string;
  bindings?: Record<string, unknown>;
}

/** The pino instance (Fastify takes it directly) plus the `Logger` port core uses. */
export interface DaemonLogger {
  pino: Pino;
  port: Logger;
}

const toPort = (instance: Pino): Logger => {
  const call =
    (level: "debug" | "info" | "warn" | "error") =>
    (obj: Record<string, unknown> | string, msg?: string): void => {
      if (typeof obj === "string") instance[level](obj);
      else instance[level](obj, msg);
    };
  return {
    debug: call("debug"),
    info: call("info"),
    warn: call("warn"),
    error: call("error"),
    child: (bindings) => toPort(instance.child(bindings)),
  };
};

export const createLogger = (options: CreateLoggerOptions): DaemonLogger => {
  const instance = pino(
    {
      level: options.level ?? "info",
      base: { pid: process.pid, ...options.bindings },
      redact: { paths: REDACT_PATHS, censor: "[REDACTED]" },
      timestamp: () => `,"time":"${options.clock.now().toISOString()}"`,
    },
    options.stream,
  );
  return { pino: instance, port: toPort(instance) };
};
