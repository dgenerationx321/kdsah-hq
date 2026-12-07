import { runSetupChecks, type CheckEnv, type HqHome } from "@kdsah-hq/daemon";
import { z } from "zod";
import { HqError, isHqError, ProjectSummarySchema, type DaemonJson } from "@kdsah-hq/shared";
import { parseCli, USAGE, UsageError } from "./args.js";
import { callOk } from "./client.js";
import { openInBrowser } from "./commands/browser.js";
import { formatSetupReport } from "./commands/doctor.js";
import { openProject } from "./commands/open.js";
import { writeSandboxMode } from "./commands/settings.js";
import { formatProjects, listProjects, resolveProject } from "./commands/projects.js";
import { ensureDaemon, findRunningDaemon, stopDaemon, type DaemonDeps } from "./daemon.js";
import type { CliIo } from "./io.js";

/** `POST /api/emergency-stop` and `/api/projects/:id/emergency-stop` (ADR 0031). */
const EmergencyStopSchema = z.object({ stopped: z.array(z.string()), failed: z.array(z.string()) });
const BrowserLinkSchema = z.object({ url: z.string().startsWith("http://localhost:") });
const AppLinkSchema = z.object({ appUrl: z.string().startsWith("http://localhost:") });
const SetupFirstRunSchema = z.object({ firstRun: z.boolean() });

/**
 * Where `kdsah-hq` opens the browser (§1.4 step 2, ADR 0068): the setup wizard for this project on a
 * first run, otherwise the project itself. The browser token stays in the fragment.
 */
export const projectLink = (appUrl: string, projectId: string, firstRun: boolean): string => {
  const link = new URL(appUrl);
  const id = encodeURIComponent(projectId);
  link.pathname = firstRun ? "/setup" : `/p/${id}`;
  link.search = firstRun ? `?project=${id}` : "";
  return link.toString();
};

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
  /** Opens a URL in the browser (tests inject one); default: the OS opener, no shell. */
  openUrl?: (url: string) => Promise<boolean>;
  /** `KDSAH_HQ_BROWSER=none`: `open` never starts a browser (scripts, CI, a machine with no screen). */
  noBrowser?: boolean;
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

/**
 * Opens the project (or the setup wizard on a first run) in the browser (ADR 0068). The project is
 * already registered, so nothing here fails the command: a setup state that cannot be read opens the
 * project, and any other failure says how to get in instead.
 */
const openProjectInBrowser = async (
  io: CliIo,
  info: DaemonJson,
  projectId: string,
  openUrl: (url: string) => Promise<boolean>,
): Promise<void> => {
  try {
    const { appUrl } = await callOk(AppLinkSchema, info, "/api/browser-link");
    const firstRun = await callOk(SetupFirstRunSchema, info, "/api/setup/state").then(
      (state) => state.firstRun,
      () => false,
    );
    const link = projectLink(appUrl, projectId, firstRun);
    if (await openUrl(link)) {
      io.out(firstRun ? "Opened the setup wizard in your browser." : "Opened HQ in your browser.");
      return;
    }
    // The link holds this session's browser token: shown only on the user's own terminal.
    io.out(
      "Could not open a browser. Open this link yourself (keep it private, it works until HQ restarts):",
    );
    io.out(link);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    io.out(`Could not open the browser (${message}). Run npx kdsah-hq again to retry.`);
  }
};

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
        if (deps.noBrowser === true) {
          io.out("Browser not opened (KDSAH_HQ_BROWSER=none).");
          return 0;
        }
        await openProjectInBrowser(io, info, project.id, deps.openUrl ?? openInBrowser);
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
      case "emergency-stop": {
        const info = await runningDaemon();
        if (info === undefined) {
          io.out(`${NO_DAEMON}, so no agent is running.`);
          return 0;
        }
        const path =
          args.project === undefined
            ? "/api/emergency-stop"
            : `/api/projects/${resolveProject(await listProjects(info), args.project).id}/emergency-stop`;
        const result = await callOk(EmergencyStopSchema, info, path, { method: "POST" });
        io.out(
          result.failed.length === 0
            ? `Every agent stopped; paused: ${result.stopped.join(", ") || "no projects"}`
            : `Paused everything, but some agents in ${result.failed.join(", ")} could not be stopped; see the daemon log`,
        );
        return result.failed.length === 0 ? 0 : 1;
      }
      case "passkeys-add": {
        const port = parsePort(args.port);
        const { info } = await ensureDaemon(daemonDeps, port, args.port !== undefined);
        const { url } = await callOk(BrowserLinkSchema, info, "/api/browser-link");
        if (await (deps.openUrl ?? openInBrowser)(url)) {
          io.out(
            "Opened HQ's passkey page in your browser. Add a passkey there (Windows Hello, Touch ID or a security key).",
          );
          return 0;
        }
        // The link holds this session's browser token: shown only on the user's own terminal.
        io.out(
          "Could not open a browser. Open this link yourself (keep it private, it works until HQ restarts):",
        );
        io.out(url);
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
        io.out("Add a new passkey before starting agents again: npx kdsah-hq passkeys add");
        return 0;
      }
      case "sandbox": {
        const mode = args.sandboxMode;
        if (mode === undefined)
          throw new UsageError("Use: npx kdsah-hq sandbox sbx, or npx kdsah-hq sandbox lite");
        writeSandboxMode(deps.home, mode);
        io.out(
          mode === "sbx"
            ? "Hired agents will run in Docker Sandboxes (sbx), one isolated sandbox each."
            : "Hired agents will run as local processes (Lite mode): use it only for your own trusted repos.",
        );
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
