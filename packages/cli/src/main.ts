import { runSetupChecks, type CheckEnv, type HqHome } from "@kdsah-hq/daemon";
import { z } from "zod";
import { HqError, isHqError, ProjectSummarySchema } from "@kdsah-hq/shared";
import { parseCli, USAGE, UsageError } from "./args.js";
import { callOk } from "./client.js";
import { formatSetupReport } from "./commands/doctor.js";
import { openProject } from "./commands/open.js";
import { formatProjects, listProjects, resolveProject } from "./commands/projects.js";
import { ensureDaemon, findRunningDaemon, stopDaemon, type DaemonDeps } from "./daemon.js";
import type { CliIo } from "./io.js";

const PasskeyResetSchema = z.object({
  reset: z.literal(true),
  agentsStopped: z.boolean(),
  stopFailed: z.boolean(),
});

export interface CliDeps {
  io: CliIo;
  home: HqHome;
  cwd: string;
  cliVersion: string;
  /** Daemon entry script (tests); defaults to @kdsah-hq/daemon/main. */
  daemonEntry?: string;
  checkEnv?: CheckEnv;
}

const DEFAULT_PORT = 7420;

const parsePort = (raw: string | undefined): number => {
  if (raw === undefined) return DEFAULT_PORT;
  const port = /^\d+$/.test(raw) ? Number(raw) : Number.NaN;
  if (!Number.isInteger(port) || port < 0 || port > 65_535) {
    throw new UsageError(`--port must be a number from 0 to 65535, not "${raw}"`);
  }
  return port;
};

const NO_DAEMON = "No KDSah-HQ daemon is running";

/** Runs one CLI invocation (§1.17) and returns its exit code: 0 ok, 1 failure, 2 usage. */
export const runCli = async (argv: readonly string[], deps: CliDeps): Promise<number> => {
  const { io } = deps;
  const runningDaemon = () => findRunningDaemon(deps.home);
  try {
    const args = parseCli(argv);
    const daemonDeps: DaemonDeps = {
      home: deps.home,
      io,
      cliVersion: deps.cliVersion,
      ...(deps.daemonEntry === undefined ? {} : { entry: deps.daemonEntry }),
    };
    switch (args.command) {
      case "help":
        io.out(USAGE);
        return 0;
      case "version":
        io.out(deps.cliVersion);
        return 0;
      case "doctor": {
        const report = await runSetupChecks(deps.checkEnv);
        io.out(formatSetupReport(report));
        return report.ok ? 0 : 1;
      }
      case "open": {
        const port = parsePort(args.port);
        const { info, started } = await ensureDaemon(daemonDeps, port, args.port !== undefined);
        if (!started && args.port !== undefined && info.port !== port) {
          io.out(`A daemon is already running on port ${String(info.port)}; using it.`);
        }
        const { project, created } = await openProject(io, info, deps.cwd, args.onRemoteExists);
        io.out(`${created ? "Registered" : "Opened"} project ${project.id} (${project.name})`);
        io.out(`${started ? "Started daemon" : "Daemon"}: http://127.0.0.1:${String(info.port)}`);
        return 0;
      }
      case "list": {
        const info = await runningDaemon();
        io.out(
          info === undefined
            ? `${NO_DAEMON}. Start it with: npx kdsah-hq`
            : formatProjects(await listProjects(info)),
        );
        return 0;
      }
      case "pause":
      case "resume": {
        const info = await runningDaemon();
        if (info === undefined)
          throw new HqError("NOT_FOUND", NO_DAEMON, { fix: "Start it with: npx kdsah-hq" });
        const project = resolveProject(await listProjects(info), args.project ?? "");
        const updated = await callOk(
          ProjectSummarySchema,
          info,
          `/api/projects/${project.id}/${args.command}`,
          { method: "POST" },
        );
        io.out(`Project ${updated.id} is now ${updated.status}`);
        return 0;
      }
      case "passkeys-reset": {
        const info = await runningDaemon();
        if (info === undefined)
          throw new HqError("NOT_FOUND", NO_DAEMON, { fix: "Start it with: npx kdsah-hq" });
        // The daemon stops every agent first, so none can register a passkey of its own (ADR 0011).
        const result = await callOk(PasskeyResetSchema, info, "/api/passkeys/reset", {
          method: "POST",
        });
        if (result.stopFailed) {
          io.err("Every passkey was removed, but some agents could not be confirmed stopped.");
          io.err("Run npx kdsah-hq stop, check for leftover agent processes, then add a passkey.");
          return 1;
        }
        io.out(
          result.agentsStopped
            ? "Every passkey was removed and every agent stopped."
            : "Every passkey was removed (no agents were connected).",
        );
        io.out("Open HQ in your browser and add a new passkey before starting agents again.");
        return 0;
      }
      case "stop": {
        const info = await runningDaemon();
        if (info === undefined) {
          io.out(`${NO_DAEMON}.`);
          return 0;
        }
        await stopDaemon(daemonDeps, info);
        io.out("Daemon stopped.");
        return 0;
      }
    }
  } catch (error) {
    if (error instanceof UsageError) {
      io.err(`${error.message}\n\n${USAGE}`);
      return 2;
    }
    if (isHqError(error)) {
      io.err(error.message);
      if (error.fix !== undefined) io.err(`Fix: ${error.fix}`);
      return 1;
    }
    io.err(`Unexpected error: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
};
