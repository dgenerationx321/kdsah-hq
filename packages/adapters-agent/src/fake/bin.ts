#!/usr/bin/env node
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { runFakeAgent } from "./runner.js";
import { EXITED_FILE, FAKE_DIR } from "./script.js";

/** Fake agent process: runs the script in its workspace (the current folder). Tests only. */
process.exitCode = await runFakeAgent({
  workspace: process.cwd(),
  env: process.env,
  log: (line) =>
    process.stdout.write(`${JSON.stringify({ at: new Date().toISOString(), ...line })}\n`),
});
// Tells the session host this pid has finished, so a later reuse of the pid is never taken for us.
writeFileSync(join(process.cwd(), FAKE_DIR, EXITED_FILE), String(process.pid));
