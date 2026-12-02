import { closeSync, mkdirSync, openSync, writeSync } from "node:fs";
import { dirname } from "node:path";
import { HqError, type SessionHost } from "@kdsah-hq/shared";
import { endProcessTree } from "../process/pid.js";
import { agentEnvironment } from "./env.js";
import { readTail } from "./log-file.js";
import { assertWakeNudge } from "./nudge.js";
import { resolveWindowsExecutable } from "./win-exe.js";

/** The part of `@lydell/node-pty` this host uses (so tests and types do not depend on its internals). */
interface Pty {
  readonly pid: number;
  onData(fn: (data: string) => void): unknown;
  onExit(fn: (exit: { exitCode: number; signal?: number }) => void): unknown;
  write(data: string): void;
  kill(signal?: string): void;
}
interface PtyModule {
  spawn(
    file: string,
    args: string[],
    options: {
      name: string;
      cols: number;
      rows: number;
      cwd: string;
      env: Record<string, string>;
    },
  ): Pty;
}

/** Loaded on first use only: macOS and Linux run tmux and never need the native module. */
let loaded: Promise<PtyModule> | undefined;
const loadPty = (): Promise<PtyModule> =>
  (loaded ??= import("@lydell/node-pty").then((m) => m as unknown as PtyModule));

interface Session {
  pty: Pty;
  exited: boolean;
  /** The session log, written synchronously so recentOutput always matches what listeners saw. */
  logFd: number | undefined;
}

/**
 * Agents in pseudo-terminals via node-pty (Windows, §1.6; it also runs on macOS/Linux). Sessions live
 * in the daemon's process, so they stop with the daemon (`survivesRestart: false`): the supervisor ends
 * them on shutdown and the project snapshot tells the UI.
 */
export const createPtySessionHost = (options: {
  /** Where an agent's session log lives. */
  logFileOf: (agentId: string) => string;
  onError?: (error: unknown, agentId: string) => void;
  /** The OS (tests); Windows programs are found through PATH with .exe/.com. */
  platform?: NodeJS.Platform;
}): SessionHost => {
  const sessions = new Map<string, Session>();
  /** Per agent, not per session: a listener keeps receiving output after the agent restarts. */
  const listeners = new Map<string, Set<(chunk: string) => void>>();
  const running = (agentId: string): Session | undefined => {
    const session = sessions.get(agentId);
    return session !== undefined && !session.exited ? session : undefined;
  };

  return {
    kind: "pty",
    survivesRestart: false,

    async start(agent, cmd, cwd, env) {
      const [file, ...args] = cmd;
      if (file === undefined) {
        throw new HqError("VALIDATION_FAILED", "The agent's launch command is empty");
      }
      if (running(agent.id) !== undefined) {
        throw new HqError("CONFLICT", `Agent ${agent.id} is already running`, {
          fix: "Stop its session first; two sessions must never share one workspace.",
        });
      }
      const pty = await loadPty();
      const logPath = options.logFileOf(agent.id);
      mkdirSync(dirname(logPath), { recursive: true });
      // Opened (and emptied) now: recentOutput must never read the last run.
      const logFd = openSync(logPath, "w", 0o600);
      const childEnv = agentEnvironment(env);
      let child: Pty;
      try {
        // ConPTY looks a bare name up without .exe; find the program the way a shell would.
        const program =
          (options.platform ?? process.platform) === "win32"
            ? resolveWindowsExecutable(file, childEnv)
            : file;
        child = pty.spawn(program, args, {
          name: "xterm-256color",
          cols: 200,
          rows: 50,
          cwd,
          env: childEnv,
        });
      } catch (error) {
        closeSync(logFd);
        if (error instanceof HqError) throw error; // already plain (e.g. the CLI is not installed)
        throw new HqError("INTERNAL", `Could not start agent ${agent.id}`, { cause: error });
      }
      const session: Session = { pty: child, exited: false, logFd };
      const closeLog = (): void => {
        if (session.logFd === undefined) return;
        closeSync(session.logFd);
        session.logFd = undefined;
      };
      sessions.set(agent.id, session);
      child.onData((data) => {
        if (session.logFd !== undefined) {
          try {
            writeSync(session.logFd, data);
          } catch (error) {
            options.onError?.(error, agent.id);
            closeLog(); // a full or failing disk must not stop the session
          }
        }
        for (const fn of listeners.get(agent.id) ?? []) fn(data);
      });
      child.onExit(() => {
        session.exited = true;
        closeLog();
      });
    },

    write(agentId, text) {
      assertWakeNudge(agentId, text);
      const session = running(agentId);
      if (session === undefined) return;
      try {
        session.pty.write(`${text}\r`);
      } catch (error) {
        options.onError?.(error, agentId);
      }
    },

    onOutput(agentId, fn) {
      const set = listeners.get(agentId) ?? new Set();
      listeners.set(agentId, set);
      set.add(fn);
      return () => {
        set.delete(fn);
        if (set.size === 0 && listeners.get(agentId) === set) listeners.delete(agentId);
      };
    },

    recentOutput: (agentId, maxBytes) =>
      Promise.resolve(readTail(options.logFileOf(agentId), maxBytes)),

    isAlive: (agentId) => Promise.resolve(running(agentId) !== undefined),

    async kill(agentId) {
      const session = running(agentId);
      if (session === undefined) return;
      await endProcessTree(session.pty.pid, `Agent ${agentId}'s session`, () => !session.exited);
      if (!session.exited) session.pty.kill();
    },
  };
};
