#!/usr/bin/env node
import { runFakeAgent } from "./runner.js";

/** Fake agent process: runs the script in its workspace (the current folder). Tests only. */
process.exitCode = await runFakeAgent({
  workspace: process.cwd(),
  env: process.env,
  log: (line) =>
    process.stdout.write(`${JSON.stringify({ at: new Date().toISOString(), ...line })}\n`),
});
