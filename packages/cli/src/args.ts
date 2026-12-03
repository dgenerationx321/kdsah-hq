import { parseArgs } from "node:util";
import { HqError } from "@kdsah-hq/shared";

export type CliCommand =
  | "open"
  | "list"
  | "pause"
  | "resume"
  | "stop"
  | "emergency-stop"
  | "doctor"
  | "passkeys-add"
  | "passkeys-reset"
  | "sandbox"
  | "help"
  | "version";

export interface CliArgs {
  command: CliCommand;
  /** Project id or name for pause / resume (and emergency-stop, where it is optional). */
  project?: string;
  port?: string;
  /** Answer to the "same remote / second clone" question without a prompt. */
  onRemoteExists?: "open-existing" | "create-new";
  /** `sandbox`: where hired agents run on this machine (ADR 0037). */
  sandboxMode?: "sbx" | "lite";
}

/** Wrong command-line usage: shown with the usage text, exit code 2. */
export class UsageError extends HqError {
  constructor(message: string) {
    super("VALIDATION_FAILED", message, { fix: "See: npx kdsah-hq --help" });
    this.name = "UsageError";
  }
}

export const USAGE = `Usage: npx kdsah-hq [command] [options]

Commands:
  (none)             Open (or register) the project in this folder
  list               All projects and their status
  pause <project>    Stop a project's agents and free RAM
  resume <project>   Start a paused project again
  stop               Stop the daemon
  emergency-stop [project]
                     Stop every agent now (one project, or all) and pause
  doctor             Check this machine's setup
  passkeys add       Open HQ's passkey page in your browser (agents start only after one exists)
  passkeys reset     Forget every passkey (stops every agent first); then add a new one
  sandbox <sbx|lite> Where hired agents run on this machine: sbx (an isolated sandbox each)
                     or lite (local processes, for your own trusted repos)

Options:
  --port <n>         Port for a daemon this run starts (default 7420)
  --existing         If this folder is another copy of a known project, open that project
  --new              ... or register it as a new project
  -h, --help         Show this help
  -v, --version      Show the version
`;

const COMMANDS = new Set([
  "list",
  "pause",
  "resume",
  "stop",
  "emergency-stop",
  "doctor",
  "passkeys",
  "sandbox",
]);

/** Parses the command line (§1.17 CLI). Wrong usage throws `UsageError` (exit code 2). */
export const parseCli = (argv: readonly string[]): CliArgs => {
  let parsed;
  try {
    parsed = parseArgs({
      args: [...argv],
      allowPositionals: true,
      strict: true,
      options: {
        port: { type: "string" },
        existing: { type: "boolean" },
        new: { type: "boolean" },
        help: { type: "boolean", short: "h" },
        version: { type: "boolean", short: "v" },
      },
    });
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : String(error));
  }
  const { values, positionals } = parsed;
  if (values.help === true) return { command: "help" };
  if (values.version === true) return { command: "version" };
  if (values.existing === true && values.new === true) {
    throw new UsageError("Use either --existing or --new, not both");
  }
  const [first, second, ...rest] = positionals;
  if (first !== undefined && !COMMANDS.has(first))
    throw new UsageError(`Unknown command: ${first}`);
  if (first === "passkeys") {
    if ((second !== "reset" && second !== "add") || rest.length > 0) {
      throw new UsageError("Use: npx kdsah-hq passkeys add, or npx kdsah-hq passkeys reset");
    }
    return { command: second === "add" ? "passkeys-add" : "passkeys-reset" };
  }
  if (first === "sandbox") {
    if ((second !== "sbx" && second !== "lite") || rest.length > 0) {
      throw new UsageError("Use: npx kdsah-hq sandbox sbx, or npx kdsah-hq sandbox lite");
    }
    return { command: "sandbox", sandboxMode: second };
  }
  const command = (first ?? "open") as CliCommand;
  if (
    command !== "open" &&
    (values.port !== undefined || values.existing === true || values.new === true)
  ) {
    throw new UsageError(
      "--port, --existing and --new only apply when opening a project (no command)",
    );
  }
  if ((command === "pause" || command === "resume") && second === undefined) {
    throw new UsageError(
      `${command} needs a project id or name, e.g. npx kdsah-hq ${command} shopkart`,
    );
  }
  if (
    (command === "pause" || command === "resume" || command === "emergency-stop"
      ? rest.length
      : second === undefined
        ? 0
        : 1) > 0
  ) {
    throw new UsageError("Too many arguments");
  }
  return {
    command,
    ...(second === undefined ? {} : { project: second }),
    ...(values.port === undefined ? {} : { port: values.port }),
    ...(values.existing === true ? { onRemoteExists: "open-existing" as const } : {}),
    ...(values.new === true ? { onRemoteExists: "create-new" as const } : {}),
  };
};
