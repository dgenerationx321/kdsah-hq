import { z } from "zod";
import { TimestampSchema } from "../ids.js";
import { parseConfig } from "./parse.js";

export const DAEMON_JSON_VERSION = 1;

/** `~/.kdsah-hq/daemon.json`: how a CLI run finds the running daemon (§1.4). Machine-local, mode 600. */
export const DaemonJsonSchema = z.strictObject({
  version: z.literal(DAEMON_JSON_VERSION),
  pid: z.number().int().positive(),
  port: z.number().int().min(1).max(65_535),
  startedAt: TimestampSchema,
  cliVersion: z.string().min(1),
  /** Rotates on every daemon start; lets the local CLI call the API. */
  localToken: z.string().regex(/^[A-Za-z0-9_-]{32,128}$/, {
    error: "must be 32–128 URL-safe characters",
  }),
});
export type DaemonJson = z.infer<typeof DaemonJsonSchema>;

export const parseDaemonJson = (text: string): DaemonJson =>
  parseConfig(DaemonJsonSchema, text, "json", "daemon.json", DAEMON_JSON_VERSION);
