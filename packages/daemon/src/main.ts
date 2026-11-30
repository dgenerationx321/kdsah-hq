#!/usr/bin/env node
import { createRequire } from "node:module";
import { parseArgs } from "node:util";
import { isHqError } from "@kdsah-hq/shared";
import { resolveHome } from "./home.js";
import { DEFAULT_PORT, startDaemon } from "./lifecycle/daemon.js";

/** Daemon process entry. The CLI (P0-07) starts this detached; it exits after a clean stop. */
const main = async (): Promise<void> => {
  const { values } = parseArgs({
    options: { port: { type: "string" }, "log-level": { type: "string" } },
    strict: true,
  });
  const port = values.port === undefined ? DEFAULT_PORT : Number.parseInt(values.port, 10);
  const { version } = createRequire(import.meta.url)("../package.json") as { version: string };

  const daemon = await startDaemon({
    home: resolveHome(),
    version,
    port,
    ...(values["log-level"] === undefined ? {} : { logLevel: values["log-level"] }),
  });

  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => {
      void daemon.stop(signal);
    });
  }
  await daemon.stopped;
};

main().catch((error: unknown) => {
  if (isHqError(error)) {
    process.stderr.write(
      `${error.message}\n${error.fix === undefined ? "" : `Fix: ${error.fix}\n`}`,
    );
  } else {
    process.stderr.write(`KDSah-HQ daemon failed to start: ${String(error)}\n`);
  }
  process.exitCode = 1;
});
