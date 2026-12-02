#!/usr/bin/env node
import { url as inspectorUrl } from "node:inspector";
import { createRequire } from "node:module";
import { parseArgs } from "node:util";
import { isHqError } from "@kdsah-hq/shared";
import { createRealWiring } from "./agents/real-wiring.js";
import { resolveHome } from "./home.js";
import { startDaemon } from "./lifecycle/daemon.js";
import { parsePort } from "./lifecycle/port.js";

/** Daemon process entry. The CLI (P0-07) starts this detached; it exits after a clean stop. */
const main = async (): Promise<void> => {
  const { values } = parseArgs({
    options: { port: { type: "string" }, "log-level": { type: "string" } },
    strict: true,
  });
  const port = parsePort(values.port);
  if (inspectorUrl() !== undefined) {
    // Anyone who can reach a debugger in the daemon can approve as the user (ADR 0011).
    process.stderr.write(
      "Warning: the Node inspector is open in the KDSah-HQ daemon; passkey approvals are not protected while it is.\n",
    );
  }
  const { version } = createRequire(import.meta.url)("../package.json") as { version: string };

  const daemon = await startDaemon({
    home: resolveHome(),
    version,
    port,
    // Real CLIs, sandboxes and git providers (P1-15); the fake wiring lives in testing/main-fake.ts.
    agents: (ctx) => createRealWiring(ctx),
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
