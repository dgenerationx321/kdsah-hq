import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { HqError, TERMINAL_SIZE, type SessionHost } from "@kdsah-hq/shared";
import { endProcessTree } from "../process/pid.js";
import { agentEnvironment } from "./env.js";
import { readTail, tailFile } from "./log-file.js";
import { assertWakeNudge } from "./nudge.js";

export interface TmuxResult {
  code: number;
  stdout: string;
  stderr: string;
}

/** Runs one tmux client invocation. Injected in unit tests; the real one is `runTmux`. */
export type TmuxRunner = (args: string[]) => Promise<TmuxResult>;

/**
 * The real runner: every tmux client gets only the clean agent environment, so the tmux server it may
 * start — and every pane — never inherits the daemon's environment (CLAUDE.md: no secrets in agent
 * environments).
 */
export const runTmux =
  (binary = "tmux"): TmuxRunner =>
  (args) =>
    new Promise((resolve, reject) => {
      execFile(
        binary,
        args,
        { env: agentEnvironment({}), timeout: 10_000, windowsHide: true, encoding: "utf8" },
        (error, stdout, stderr) => {
          if (error !== null && typeof error.code !== "number") {
            reject(
              error.code === "ENOENT"
                ? new HqError("PREREQUISITE_MISSING", "tmux is not installed", {
                    fix:
                      process.platform === "darwin"
                        ? "brew install tmux"
                        : "sudo apt install -y tmux (or your distribution's package)",
                  })
                : new HqError("INTERNAL", `tmux failed: ${error.message}`, { cause: error }),
            );
            return;
          }
          resolve({ code: error === null ? 0 : Number(error.code), stdout, stderr });
        },
      );
    });

/** POSIX shell single-quoting: the text is passed through exactly. */
export const shellQuote = (text: string): string => `'${text.replaceAll("'", `'\\''`)}'`;

/** Unix socket paths are limited (104 bytes on macOS, 108 on Linux, including the terminator). */
const MAX_SOCKET_PATH = 100;

/**
 * How tmux finds HQ's own server: a socket file under HQ's home (`-S`), or — when that path is too long
 * for a Unix socket — a named socket unique to this home (`-L kdsah-<hash>`). Never the user's default
 * server.
 */
export const tmuxSocketArgs = (socketPath: string): string[] => [
  // The user's ~/.tmux.conf (plugins, hooks, remain-on-exit, default-shell) never loads in HQ's server.
  "-f",
  "/dev/null",
  ...(Buffer.byteLength(socketPath) <= MAX_SOCKET_PATH
    ? ["-S", socketPath]
    : ["-L", `kdsah-${createHash("sha256").update(socketPath).digest("hex").slice(0, 16)}`]),
];

/** tmux expands `#` formats in a session folder and a pipe command; `##` is a literal `#`. */
const noFormats = (text: string): string => text.replaceAll("#", "##");

/** The oldest tmux with every flag used here (`new-session -e`). */
export const MIN_TMUX = [3, 2] as const;

/** Whether `tmux -V` output ("tmux 3.4", "tmux 3.2a", "tmux next-3.6") is at least MIN_TMUX. */
export const tmuxVersionOk = (output: string): boolean => {
  const match = /(\d+)\.(\d+)/u.exec(output);
  if (match === null) return false;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  return major > MIN_TMUX[0] || (major === MIN_TMUX[0] && minor >= MIN_TMUX[1]);
};

/** tmux session names may not contain "." or ":"; agent and project ids never do, but be strict. */
const sessionName = (prefix: string, agentId: string): string =>
  `${prefix}-${agentId}`.replaceAll(/[^\w-]/gu, "_");

/** The tmux arguments that start an agent's session with its output piped to `log` (one invocation). */
export const startArgs = (input: {
  name: string;
  cmd: string[];
  cwd: string;
  env: Record<string, string>;
  log: string;
}): string[] => {
  const envArgs = Object.entries(input.env).flatMap(([key, value]) => ["-e", `${key}=${value}`]);
  // tmux ends a command at an argument that ends in ";": such a value would change the command list.
  for (const arg of [input.cwd, ...envArgs]) {
    if (arg.endsWith(";")) {
      throw new HqError("VALIDATION_FAILED", "A session folder or variable may not end with ;");
    }
  }
  const command = `exec ${input.cmd.map(shellQuote).join(" ")}`;
  const set = (option: string, value: string): string[] => ["set-option", "-g", option, value, ";"];
  return [
    "start-server",
    ";",
    // Fixed server settings, whatever else is around: a POSIX shell runs the quoted command, a pane
    // closes when its agent exits (so the session ends and isAlive turns false), and no variables
    // are copied from clients into sessions.
    ...set("default-shell", "/bin/sh"),
    ...set("remain-on-exit", "off"),
    ...set("update-environment", ""),
    "new-session",
    "-d",
    "-s",
    input.name,
    "-x",
    String(TERMINAL_SIZE.cols),
    "-y",
    String(TERMINAL_SIZE.rows),
    "-c",
    noFormats(input.cwd),
    ...envArgs,
    command,
    // Same invocation: the server attaches the pipe before it reads any of the pane's output.
    ";",
    "pipe-pane",
    "-o",
    "-t",
    `=${input.name}:`,
    noFormats(`cat >> ${shellQuote(input.log)}`),
  ];
};

/**
 * Agents in tmux sessions (macOS/Linux, §1.6): one server per HQ home on its own socket, one session
 * per agent. Sessions survive a daemon restart; a new host on the same socket sees them again.
 */
export const createTmuxSessionHost = (options: {
  /** HQ's socket path, e.g. `~/.kdsah-hq/tmux.sock`. */
  socketPath: string;
  /** Session name prefix: the project id (agent ids are unique only within a project). */
  prefix: string;
  /** Where an agent's session log lives. */
  logFileOf: (agentId: string) => string;
  run?: TmuxRunner;
  onError?: (error: unknown, agentId: string) => void;
}): SessionHost => {
  const run = options.run ?? runTmux();
  const socket = tmuxSocketArgs(options.socketPath);
  const tmux = (args: string[]): Promise<TmuxResult> => run([...socket, ...args]);
  const nameOf = (agentId: string): string => sessionName(options.prefix, agentId);
  let versionChecked: Promise<void> | undefined;
  const checkVersion = (): Promise<void> =>
    (versionChecked ??= run(["-V"]).then((result) => {
      if (result.code !== 0 || !tmuxVersionOk(result.stdout)) {
        versionChecked = undefined;
        throw new HqError(
          "PREREQUISITE_MISSING",
          `tmux ${MIN_TMUX.join(".")} or newer is needed (found: ${result.stdout.trim() || "unknown"})`,
          {
            fix:
              process.platform === "darwin"
                ? "brew upgrade tmux"
                : "Install a newer tmux from your distribution's backports or from source.",
          },
        );
      }
    }));

  const isAlive = async (agentId: string): Promise<boolean> =>
    (await tmux(["has-session", "-t", `=${nameOf(agentId)}`])).code === 0;

  const panePid = async (agentId: string): Promise<number | undefined> => {
    const result = await tmux(["list-panes", "-t", `=${nameOf(agentId)}:`, "-F", "#{pane_pid}"]);
    const pid = Number(result.stdout.trim().split("\n")[0]);
    return result.code === 0 && Number.isInteger(pid) && pid > 0 ? pid : undefined;
  };

  return {
    kind: "tmux",
    survivesRestart: true,

    async start(agent, cmd, cwd, env) {
      if (cmd.length === 0) {
        throw new HqError("VALIDATION_FAILED", "The agent's launch command is empty");
      }
      await checkVersion();
      if (await isAlive(agent.id)) {
        throw new HqError("CONFLICT", `Agent ${agent.id} is already running`, {
          fix: "Stop its session first; two sessions must never share one workspace.",
        });
      }
      if (socket[0] === "-S") mkdirSync(dirname(options.socketPath), { recursive: true });
      const log = options.logFileOf(agent.id);
      mkdirSync(dirname(log), { recursive: true });
      // A new file (not a truncated one) per session, so a follower sees the switch (tailFile).
      rmSync(log, { force: true });
      writeFileSync(log, "", { mode: 0o600 });
      const result = await tmux(
        startArgs({ name: nameOf(agent.id), cmd, cwd, env: agentEnvironment(env), log }),
      );
      if (result.code !== 0) {
        throw new HqError(
          "INTERNAL",
          `Could not start agent ${agent.id}: ${result.stderr.trim() || "tmux failed"}`,
        );
      }
    },

    write(agentId, text) {
      assertWakeNudge(agentId, text);
      const target = `=${nameOf(agentId)}:`;
      void tmux(["send-keys", "-t", target, "-l", text, ";", "send-keys", "-t", target, "Enter"])
        .then((result) => {
          if (result.code !== 0) throw new HqError("INTERNAL", result.stderr.trim());
        })
        .catch((error: unknown) => options.onError?.(error, agentId));
    },

    onOutput: (agentId, fn) =>
      tailFile(options.logFileOf(agentId), fn, {
        onError: (error) => options.onError?.(error, agentId),
      }),

    recentOutput: (agentId, maxBytes) =>
      Promise.resolve(readTail(options.logFileOf(agentId), maxBytes)),

    isAlive,

    /** Ends the agent's whole process tree, then its session; resolves once both are gone. */
    async kill(agentId) {
      const pid = await panePid(agentId);
      if (pid !== undefined) await endProcessTree(pid, `Agent ${agentId}'s session`);
      await tmux(["kill-session", "-t", `=${nameOf(agentId)}`]);
      const deadline = Date.now() + 5_000;
      while (await isAlive(agentId)) {
        if (Date.now() > deadline) {
          throw new HqError("INTERNAL", `Agent ${agentId}'s tmux session did not close`);
        }
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    },
  };
};

/** The default socket for an HQ home. */
export const tmuxSocketFor = (hqRoot: string): string => join(hqRoot, "tmux.sock");
