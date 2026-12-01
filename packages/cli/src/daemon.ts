import { spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { checkDaemonVersion, discoverDaemon, type HqHome } from "@kdsah-hq/daemon";
import { HqError, isHqError, type DaemonJson } from "@kdsah-hq/shared";
import { callDaemon, errorFrom } from "./client.js";
import type { CliIo } from "./io.js";

/**
 * No inspector on SIGUSR1 (ADR 0011): otherwise a process running as the same user could open a
 * debugger in the daemon and approve on the user's behalf. Only on Node versions that know the flag.
 */
const NODE_FLAGS = process.allowedNodeEnvironmentFlags.has("--disable-sigusr1")
  ? ["--disable-sigusr1"]
  : [];

export interface DaemonDeps {
  home: HqHome;
  io: CliIo;
  cliVersion: string;
  /** Path of the daemon entry script; defaults to `@kdsah-hq/daemon/main`. */
  entry?: string;
  startTimeoutMs?: number;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export const daemonEntry = (): string =>
  createRequire(import.meta.url).resolve("@kdsah-hq/daemon/main");

/** Where a detached daemon's stderr goes; start errors are read back from here. */
export const daemonStderrPath = (home: HqHome): string => join(home.logsDir, "daemon-stderr.log");

/** The daemon's own error text ("message\nFix: ...") back as an HqError. */
const fromDaemonStderr = (text: string): HqError => {
  const lines = text
    .trim()
    .split(/\r?\n/)
    .filter((line) => line !== "");
  const fix = lines.find((line) => line.startsWith("Fix: "))?.slice("Fix: ".length);
  const message =
    lines.filter((line) => !line.startsWith("Fix: ")).join(" ") || "The daemon failed to start";
  return new HqError("INTERNAL", message, fix === undefined ? {} : { fix });
};

const unresponsive = (pid: number): HqError =>
  new HqError(
    "DAEMON_UNRESPONSIVE",
    `A KDSah-HQ daemon (pid ${String(pid)}) is running but not answering`,
    {
      fix: `Wait a moment and retry. If it stays stuck, end process ${String(pid)}.`,
    },
  );

/**
 * Starts the daemon as a detached process (§1.4 "the first npx kdsah-hq starts the daemon"): it
 * keeps running after this CLI exits, on every OS. Its stderr goes to a log file, not a pipe, so it
 * can never write into a closed pipe once the CLI is gone; a start failure (e.g. port in use) is read
 * back from that file and shown with the daemon's own fix.
 */
export const startDaemonProcess = (deps: DaemonDeps, port: number): Promise<DaemonJson> =>
  new Promise((resolve, reject) => {
    mkdirSync(deps.home.logsDir, { recursive: true, mode: 0o700 });
    const stderrPath = daemonStderrPath(deps.home);
    const offset = existsSync(stderrPath) ? statSync(stderrPath).size : 0;
    const stderrFd = openSync(stderrPath, "a", 0o600);
    let child;
    try {
      child = spawn(
        process.execPath,
        [...NODE_FLAGS, deps.entry ?? daemonEntry(), "--port", String(port)],
        {
          detached: true,
          stdio: ["ignore", "ignore", stderrFd],
          windowsHide: true,
          env: { ...process.env, KDSAH_HQ_HOME: deps.home.root },
        },
      );
    } finally {
      closeSync(stderrFd);
    }
    const started = child;
    let settled = false;
    const settle = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      fn();
    };
    const startError = (): HqError => {
      try {
        return fromDaemonStderr(readFileSync(stderrPath).subarray(offset).toString("utf8"));
      } catch {
        return new HqError("INTERNAL", "The daemon failed to start", {
          fix: "Run npx kdsah-hq doctor, then try again.",
        });
      }
    };

    started.on("error", (error) => {
      settle(() => {
        reject(error);
      });
    });
    // Set when our child lost a simultaneous start to another run: then that run's daemon is the
    // one to wait for, and polling continues instead of failing.
    let lostRace = false;
    started.on("exit", () => {
      // After a timeout we ended the child ourselves; nothing is waiting for its exit any more.
      if (settled) return;
      const error = startError();
      if (/starting right now|took over|already running/i.test(error.message)) {
        lostRace = true;
        return;
      }
      settle(() => {
        reject(error);
      });
    });

    const deadline = Date.now() + (deps.startTimeoutMs ?? 15_000);
    const poll = async (): Promise<void> => {
      while (!settled) {
        const found = await discoverDaemon(deps.home);
        if (found.status === "running" && (found.info.pid === started.pid || lostRace)) {
          settle(() => {
            started.unref();
            resolve(found.info);
          });
          return;
        }
        if (Date.now() > deadline) {
          settle(() => {
            // Do not leave an untracked daemon behind, and let this CLI exit.
            started.kill();
            started.unref();
            reject(
              new HqError(
                "DAEMON_UNRESPONSIVE",
                "The daemon did not become ready within 15 seconds",
                {
                  fix: `See ${stderrPath} and run npx kdsah-hq doctor, then try again.`,
                },
              ),
            );
          });
          return;
        }
        await sleep(100);
      }
    };
    void poll();
  });

/** Stops the running daemon through its shutdown route and waits until it is gone. */
export const stopDaemon = async (deps: DaemonDeps, info: DaemonJson): Promise<void> => {
  let response;
  try {
    response = await callDaemon(info, "/api/daemon/shutdown", { method: "POST" });
  } catch (error) {
    throw new HqError("DAEMON_UNRESPONSIVE", "The daemon did not accept the stop request", {
      cause: error,
      fix: `End process ${String(info.pid)} and run the command again.`,
    });
  }
  if (response.status !== 202) throw errorFrom(response);
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if ((await discoverDaemon(deps.home)).status === "none") return;
    await sleep(100);
  }
  throw new HqError("DAEMON_UNRESPONSIVE", "The daemon did not stop within 10 seconds", {
    fix: `End process ${String(info.pid)} and run the command again.`,
  });
};

/** The running daemon, undefined if none, or an error if one is alive but not answering. */
export const findRunningDaemon = async (home: HqHome): Promise<DaemonJson | undefined> => {
  const found = await discoverDaemon(home);
  if (found.status === "unresponsive") throw unresponsive(found.info.pid);
  return found.status === "running" ? found.info : undefined;
};

/**
 * Finds the running daemon or starts one (§1.4). A daemon older than this CLI is restarted after
 * asking (step 3), on its own port unless `--port` was given; without a terminal to ask, the
 * outdated error says how.
 */
export const ensureDaemon = async (
  deps: DaemonDeps,
  port: number,
  portGiven: boolean,
): Promise<{ info: DaemonJson; started: boolean }> => {
  const found = await discoverDaemon(deps.home);
  if (found.status === "unresponsive") throw unresponsive(found.info.pid);
  if (found.status === "none") return { info: await startDaemonProcess(deps, port), started: true };
  try {
    checkDaemonVersion(found.info.cliVersion, deps.cliVersion);
    return { info: found.info, started: false };
  } catch (error) {
    if (!isHqError(error) || !deps.io.interactive) throw error;
    deps.io.out(error.message);
    const answer = await deps.io.ask(
      "Restart the daemon now? Agents stop at a checkpoint first. [Y/n] ",
    );
    if (/^n/i.test(answer)) throw error;
    await stopDaemon(deps, found.info);
    const restartPort = portGiven ? port : found.info.port;
    return { info: await startDaemonProcess(deps, restartPort), started: true };
  }
};
