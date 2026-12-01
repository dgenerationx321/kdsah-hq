import { spawn } from "node:child_process";
import {
  appendFileSync,
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { uptime } from "node:os";
import { join } from "node:path";
import { HqError, type SessionHost } from "@kdsah-hq/shared";
import { endProcessTree, isPidAlive } from "../process/pid.js";
import { agentEnvironment } from "../session/env.js";
import { readTail, tailFile } from "../session/log-file.js";
import { assertWakeNudge } from "../session/nudge.js";
import { EXITED_FILE, FAKE_DIR } from "./script.js";

export { agentEnvironment } from "../session/env.js";
export { procStatIsExited } from "../process/pid.js";

interface PidRecord {
  pid: number;
  startedAt: number;
}

/**
 * A `SessionHost` for fake agents (tests only): each agent runs as a detached process that survives a
 * daemon restart, like a tmux session (§1.6). The pid and start time live in the agent's workspace, so
 * a new daemon (a new host instance) can still tell whether the agent is alive — and a pid recorded
 * before the machine last booted is never mistaken for a live agent.
 */
export const createChildProcessSessionHost = (options: {
  /** Where each agent's workspace is (the pid and output log are kept there). */
  workspaceOf: (agentId: string) => string;
}): SessionHost => {
  const pidFile = (agentId: string): string => join(options.workspaceOf(agentId), FAKE_DIR, "pid");
  const logFile = (agentId: string): string =>
    join(options.workspaceOf(agentId), FAKE_DIR, "output.log");

  const exitedFile = (agentId: string): string =>
    join(options.workspaceOf(agentId), FAKE_DIR, EXITED_FILE);

  /** The pid the agent reported when it finished, if it did. */
  const exitedPid = (agentId: string): number | undefined => {
    try {
      const pid = Number(readFileSync(exitedFile(agentId), "utf8").trim());
      return Number.isInteger(pid) ? pid : undefined;
    } catch {
      return undefined;
    }
  };

  const readPid = (agentId: string): PidRecord | undefined => {
    try {
      const value: unknown = JSON.parse(readFileSync(pidFile(agentId), "utf8"));
      if (
        typeof value === "object" &&
        value !== null &&
        "pid" in value &&
        "startedAt" in value &&
        typeof value.pid === "number" &&
        typeof value.startedAt === "number"
      ) {
        return { pid: value.pid, startedAt: value.startedAt };
      }
    } catch {
      // missing or damaged: not running
    }
    return undefined;
  };

  const alive = (agentId: string): number | undefined => {
    const record = readPid(agentId);
    if (record === undefined) return undefined;
    const bootedAt = Date.now() - uptime() * 1000;
    if (record.startedAt < bootedAt) return undefined; // from before the last boot: pid was reused
    if (exitedPid(agentId) === record.pid) return undefined; // finished: a live pid now is someone else
    return isPidAlive(record.pid) ? record.pid : undefined;
  };

  return {
    kind: "process",
    survivesRestart: true,
    start: (agent, cmd, cwd, env) =>
      new Promise<void>((resolve, reject) => {
        const [command, ...args] = cmd;
        if (command === undefined) {
          reject(new HqError("VALIDATION_FAILED", "The agent's launch command is empty"));
          return;
        }
        if (alive(agent.id) !== undefined) {
          reject(
            new HqError("CONFLICT", `Agent ${agent.id} is already running`, {
              fix: "Stop its session first; two sessions must never share one workspace.",
            }),
          );
          return;
        }
        mkdirSync(join(cwd, FAKE_DIR), { recursive: true });
        rmSync(exitedFile(agent.id), { force: true });
        const log = openSync(logFile(agent.id), "a");
        const child = spawn(command, args, {
          cwd,
          env: agentEnvironment(env),
          detached: true,
          stdio: ["ignore", log, log],
          windowsHide: true,
        });
        closeSync(log);
        // A spawn failure arrives as an 'error' event; without a listener it would crash the daemon.
        child.once("error", (error) => {
          reject(
            new HqError("INTERNAL", `Could not start agent ${agent.id}: ${error.message}`, {
              cause: error,
            }),
          );
        });
        child.once("spawn", () => {
          if (child.pid !== undefined) {
            const record: PidRecord = { pid: child.pid, startedAt: Date.now() };
            writeFileSync(pidFile(agent.id), JSON.stringify(record));
          }
          child.unref();
          resolve();
        });
      }),

    write: (agentId, text) => {
      assertWakeNudge(agentId, text);
      appendFileSync(join(options.workspaceOf(agentId), FAKE_DIR, "nudges"), `${text}\n`);
    },

    onOutput: (agentId, fn) => tailFile(logFile(agentId), fn),

    recentOutput: (agentId, maxBytes) => Promise.resolve(readTail(logFile(agentId), maxBytes)),

    isAlive: (agentId) => Promise.resolve(alive(agentId) !== undefined),

    /**
     * Ends the agent and every process it started; resolves only once the agent has really exited,
     * so a restart can start right after.
     */
    kill: async (agentId) => {
      const pid = alive(agentId);
      if (pid === undefined) return;
      await endProcessTree(pid, `Agent ${agentId}'s session`);
    },
  };
};
