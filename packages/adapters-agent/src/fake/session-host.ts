import { spawn } from "node:child_process";
import {
  appendFileSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { SessionHost } from "@kdsah-hq/shared";
import { FAKE_DIR } from "./script.js";

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
};

/**
 * A `SessionHost` for fake agents (tests only): each agent runs as a detached process that survives a
 * daemon restart, like a tmux session (§1.6). The pid lives in the agent's workspace, so a new daemon
 * (a new host instance) can still tell whether the agent is alive.
 */
export const createChildProcessSessionHost = (options: {
  /** Where each agent's workspace is (the pid and output log are kept there). */
  workspaceOf: (agentId: string) => string;
}): SessionHost => {
  const pidFile = (agentId: string): string => join(options.workspaceOf(agentId), FAKE_DIR, "pid");
  const logFile = (agentId: string): string =>
    join(options.workspaceOf(agentId), FAKE_DIR, "output.log");
  const readPid = (agentId: string): number | undefined => {
    try {
      const pid = Number.parseInt(readFileSync(pidFile(agentId), "utf8"), 10);
      return Number.isInteger(pid) && pid > 0 ? pid : undefined;
    } catch {
      return undefined;
    }
  };

  return {
    start: (agent, cmd, cwd, env) => {
      const [command, ...args] = cmd;
      if (command === undefined) return Promise.reject(new Error("Empty launch command"));
      mkdirSync(join(cwd, FAKE_DIR), { recursive: true });
      const log = openSync(logFile(agent.id), "a");
      try {
        const child = spawn(command, args, {
          cwd,
          env: { ...process.env, ...env },
          detached: true,
          stdio: ["ignore", log, log],
          windowsHide: true,
        });
        if (child.pid === undefined) return Promise.reject(new Error(`Could not start ${command}`));
        writeFileSync(pidFile(agent.id), String(child.pid));
        child.unref();
      } finally {
        closeSync(log);
      }
      return Promise.resolve();
    },

    write: (agentId, text) => {
      appendFileSync(join(options.workspaceOf(agentId), FAKE_DIR, "nudges"), `${text}\n`);
    },

    onOutput: (agentId, fn) => {
      let offset = existsSync(logFile(agentId)) ? statSync(logFile(agentId)).size : 0;
      const timer = setInterval(() => {
        if (!existsSync(logFile(agentId))) return;
        const size = statSync(logFile(agentId)).size;
        if (size <= offset) return;
        const fd = openSync(logFile(agentId), "r");
        try {
          const buffer = Buffer.alloc(size - offset);
          readSync(fd, buffer, 0, buffer.length, offset);
          offset = size;
          fn(buffer.toString("utf8"));
        } finally {
          closeSync(fd);
        }
      }, 100);
      timer.unref();
      return () => {
        clearInterval(timer);
      };
    },

    isAlive: (agentId) => {
      const pid = readPid(agentId);
      return Promise.resolve(pid !== undefined && isAlive(pid));
    },

    kill: (agentId) => {
      const pid = readPid(agentId);
      if (pid !== undefined && isAlive(pid)) {
        try {
          process.kill(pid);
        } catch {
          // already gone
        }
      }
      return Promise.resolve();
    },
  };
};
