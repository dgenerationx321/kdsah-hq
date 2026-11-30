import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { checkDaemonVersion, discoverDaemon, type HqHome } from "@kdsah-hq/daemon";
import { HqError, isHqError, type DaemonJson } from "@kdsah-hq/shared";
import { callDaemon } from "./client.js";
import type { CliIo } from "./io.js";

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

/** The daemon's own error text ("message\nFix: ...") back as an HqError. */
const fromDaemonStderr = (text: string): HqError => {
  const lines = text.trim().split(/\r?\n/);
  const fix = lines.find((line) => line.startsWith("Fix: "))?.slice("Fix: ".length);
  const message =
    lines.filter((line) => !line.startsWith("Fix: ")).join(" ") || "The daemon failed to start";
  return new HqError("INTERNAL", message, fix === undefined ? {} : { fix });
};

/**
 * Starts the daemon as a detached process (§1.4 "the first npx kdsah-hq starts the daemon"): it
 * keeps running after this CLI exits, on every OS. Its stderr is read only until it is ready, so a
 * start failure (e.g. port in use) is shown with the daemon's own fix.
 */
export const startDaemonProcess = (deps: DaemonDeps, port: number): Promise<DaemonJson> =>
  new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [deps.entry ?? daemonEntry(), "--port", String(port)], {
      detached: true,
      stdio: ["ignore", "ignore", "pipe"],
      windowsHide: true,
      env: { ...process.env, KDSAH_HQ_HOME: deps.home.root },
    });
    let stderr = "";
    let settled = false;
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    const settle = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      fn();
    };
    child.on("error", (error) => {
      settle(() => {
        reject(error);
      });
    });
    child.on("exit", () => {
      settle(() => {
        reject(fromDaemonStderr(stderr));
      });
    });

    const deadline = Date.now() + (deps.startTimeoutMs ?? 15_000);
    const poll = async (): Promise<void> => {
      while (!settled) {
        const found = await discoverDaemon(deps.home);
        if (found.status === "running" && found.info.pid === child.pid) {
          settle(() => {
            child.stderr.destroy();
            child.unref();
            resolve(found.info);
          });
          return;
        }
        if (Date.now() > deadline) {
          settle(() => {
            reject(
              new HqError("DAEMON_UNRESPONSIVE", "The daemon did not become ready in time", {
                fix: "Run npx kdsah-hq doctor, then try again.",
              }),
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
  await callDaemon(info, "/api/daemon/shutdown", { method: "POST" });
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if ((await discoverDaemon(deps.home)).status === "none") return;
    await sleep(100);
  }
  throw new HqError("DAEMON_UNRESPONSIVE", "The daemon did not stop within 10 seconds", {
    fix: `End process ${String(info.pid)} and run the command again.`,
  });
};

/**
 * Finds the running daemon or starts one (§1.4). A daemon older than this CLI is restarted after
 * asking (step 3); without a terminal to ask, the outdated error says how.
 */
export const ensureDaemon = async (
  deps: DaemonDeps,
  port: number,
): Promise<{ info: DaemonJson; started: boolean }> => {
  const found = await discoverDaemon(deps.home);
  if (found.status === "unresponsive") {
    throw new HqError(
      "DAEMON_UNRESPONSIVE",
      `A KDSah-HQ daemon (pid ${String(found.info.pid)}) is running but not answering`,
      { fix: `Wait a moment and retry. If it stays stuck, end process ${String(found.info.pid)}.` },
    );
  }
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
    return { info: await startDaemonProcess(deps, port), started: true };
  }
};
