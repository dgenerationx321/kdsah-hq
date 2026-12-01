import { spawn } from "node:child_process";
import {
  appendFileSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { uptime } from "node:os";
import { join } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { HqError, type SessionHost } from "@kdsah-hq/shared";
import { killTree } from "../process/kill-tree.js";
import { EXITED_FILE, FAKE_DIR } from "./script.js";

/**
 * The only parts of the daemon's environment an agent process gets: what a program needs to run
 * (PATH, home and temp folders, Windows system paths, locale). Secrets never reach an agent's
 * environment (CLAUDE.md); anything else must be passed explicitly by the caller.
 */
const ALLOWED_ENV = [
  "PATH",
  "Path",
  "PATHEXT",
  "HOME",
  "USERPROFILE",
  "HOMEDRIVE",
  "HOMEPATH",
  "TMP",
  "TEMP",
  "TMPDIR",
  "SystemRoot",
  "SYSTEMROOT",
  "SystemDrive",
  "WINDIR",
  "ComSpec",
  "APPDATA",
  "LOCALAPPDATA",
  "LANG",
  "LC_ALL",
];

export const agentEnvironment = (extra: Record<string, string>): Record<string, string> => {
  const env: Record<string, string> = {};
  for (const key of ALLOWED_ENV) {
    const value = process.env[key];
    if (value !== undefined) env[key] = value;
  }
  return { ...env, ...extra };
};

/**
 * Whether a Linux `/proc/<pid>/stat` line describes a process that has already exited: a zombie (Z) or
 * a dead one (X). The state follows the last ")" because the command name may contain spaces or ")".
 */
export const procStatIsExited = (stat: string): boolean => {
  const state = stat
    .slice(stat.lastIndexOf(")") + 1)
    .trim()
    .charAt(0);
  return state === "Z" || state === "X";
};

/**
 * An orphaned agent (its daemon was killed) is reparented to PID 1; in a container whose PID 1 does
 * not reap children it stays a zombie after it exits, and signal 0 still succeeds for it.
 */
const isExitedOnLinux = (pid: number): boolean => {
  if (process.platform !== "linux") return false;
  try {
    return procStatIsExited(readFileSync(`/proc/${String(pid)}/stat`, "utf8"));
  } catch {
    return false; // no /proc: rely on the signal check
  }
};

const isPidAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
  return !isExitedOnLinux(pid);
};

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
      appendFileSync(join(options.workspaceOf(agentId), FAKE_DIR, "nudges"), `${text}\n`);
    },

    onOutput: (agentId, fn) => {
      let offset = existsSync(logFile(agentId)) ? statSync(logFile(agentId)).size : 0;
      // Decodes across polls, so a multibyte character split between two reads stays intact.
      let decoder = new StringDecoder("utf8");
      const timer = setInterval(() => {
        if (!existsSync(logFile(agentId))) return;
        const size = statSync(logFile(agentId)).size;
        if (size < offset) {
          offset = 0; // log recreated or truncated
          decoder = new StringDecoder("utf8");
        }
        if (size === offset) return;
        const fd = openSync(logFile(agentId), "r");
        try {
          const buffer = Buffer.alloc(size - offset);
          readSync(fd, buffer, 0, buffer.length, offset);
          offset = size;
          const text = decoder.write(buffer);
          if (text !== "") fn(text);
        } finally {
          closeSync(fd);
        }
      }, 100);
      timer.unref();
      return () => {
        clearInterval(timer);
      };
    },

    isAlive: (agentId) => Promise.resolve(alive(agentId) !== undefined),

    /**
     * Ends the agent and every process it started; resolves only once the agent has really exited,
     * so a restart can start right after.
     */
    kill: async (agentId) => {
      const pid = alive(agentId);
      if (pid === undefined) return;
      if (!killTree(pid)) return; // already gone (or the pid is no longer the agent)
      const started = Date.now();
      const deadline = started + 10_000;
      let forced = false;
      while (isPidAlive(pid)) {
        // A process that ignores SIGTERM gets SIGKILL after a grace period (Windows is already forced).
        if (!forced && Date.now() - started > 3_000) {
          forced = true;
          killTree(pid, "SIGKILL");
        }
        if (Date.now() > deadline) {
          throw new HqError(
            "INTERNAL",
            `Agent ${agentId}'s session did not stop within 10 seconds`,
            {
              fix: `End process ${String(pid)} by hand.`,
            },
          );
        }
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    },
  };
};
