import { createRequire } from "node:module";

/** This CLI's version, from its package.json (compared with the running daemon's, §1.4). */
export const CLI_VERSION: string = (
  createRequire(import.meta.url)("../package.json") as { version: string }
).version;
