export const PACKAGE_NAME = "@kdsah-hq/cli";

export { parseCli, USAGE, UsageError, type CliArgs, type CliCommand } from "./args.js";
export { runCli, type CliDeps } from "./main.js";
export type { CliIo } from "./io.js";
