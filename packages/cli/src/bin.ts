#!/usr/bin/env node
import { resolveHome } from "@kdsah-hq/daemon";
import { processIo } from "./io.js";
import { runCli } from "./main.js";
import { CLI_VERSION } from "./version.js";

process.exitCode = await runCli(process.argv.slice(2), {
  io: processIo(),
  home: resolveHome(),
  cwd: process.cwd(),
  cliVersion: CLI_VERSION,
  noBrowser: process.env.KDSAH_HQ_BROWSER === "none",
});
