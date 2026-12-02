import { execFile, spawn } from "node:child_process";

/**
 * OS variables a build tool needs (ADR 0029 §3). Nothing of HQ's own or the daemon's, and no proxy
 * variables (they can carry credentials): no secret is ever in a check's environment. Files under the
 * user's home stay readable — that is Lite mode's trust (ADR 0011).
 */
const PASSED_VARIABLES = [
  "PATH",
  "Path",
  "PATHEXT",
  "HOME",
  "USERPROFILE",
  "HOMEDRIVE",
  "HOMEPATH",
  "APPDATA",
  "LOCALAPPDATA",
  "PROGRAMDATA",
  "ProgramFiles",
  "ProgramFiles(x86)",
  "ProgramW6432",
  "CommonProgramFiles",
  "CommonProgramFiles(x86)",
  "SystemRoot",
  "SystemDrive",
  "windir",
  "ComSpec",
  "TEMP",
  "TMP",
  "TMPDIR",
  "LANG",
  "LC_ALL",
  "TZ",
  "SHELL",
  "USER",
  "USERNAME",
  "NUMBER_OF_PROCESSORS",
  "PROCESSOR_ARCHITECTURE",
  "OS",
];

/** The environment a check runs with: the OS basics above plus `CI=1`. */
export const checksEnv = (source: NodeJS.ProcessEnv = process.env): Record<string, string> => {
  const env: Record<string, string> = { CI: "1", FORCE_COLOR: "0" };
  for (const name of PASSED_VARIABLES) {
    const value = source[name];
    if (value !== undefined) env[name] = value;
  }
  return env;
};

export interface CommandResult {
  exitCode: number | null;
  timedOut: boolean;
  /** Stopped by its signal (a newer push, or HQ stopping). */
  aborted: boolean;
  /** The end of stdout and stderr, interleaved as they came. */
  output: string;
  ms: number;
}

/** Ends a command and everything it started (a test runner's workers, a dev server). */
const killTree = (pid: number): void => {
  if (process.platform === "win32") {
    execFile("taskkill", ["/pid", String(pid), "/t", "/f"], { windowsHide: true }, () => undefined);
    return;
  }
  try {
    process.kill(-pid, "SIGKILL"); // the command's own process group
  } catch {
    // already gone
  }
};

/**
 * After the command exits, how long its output may still arrive: a process it left running in the
 * background keeps the pipes open, and must never hold the run (or the project's checks) forever.
 */
const AFTER_EXIT_MS = 2_000;

/**
 * Runs one check command through the system shell in `cwd` (ADR 0029 §3): the minimal environment, a
 * time limit after which the whole process tree is killed, a hard deadline that ends the wait whatever
 * the processes do, and only the tail of the output kept.
 */
export const runCommand = (
  command: string,
  options: {
    cwd: string;
    timeoutMs: number;
    maxOutput: number;
    env?: Record<string, string>;
    signal?: AbortSignal;
  },
): Promise<CommandResult> =>
  new Promise((resolve) => {
    const started = Date.now();
    let output = Buffer.alloc(0);
    let timedOut = false;
    let aborted = false;
    let exitCode: number | null = null;
    let done = false;
    const keep = (chunk: Buffer): void => {
      output = Buffer.concat([output, chunk]);
      if (output.length > options.maxOutput) {
        output = output.subarray(output.length - options.maxOutput);
      }
    };
    const child = spawn(command, {
      cwd: options.cwd,
      env: options.env ?? checksEnv(),
      shell: true,
      windowsHide: true,
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"],
    });
    const timers: NodeJS.Timeout[] = [];
    const kill = (): void => {
      if (child.pid !== undefined) killTree(child.pid);
    };
    const finish = (): void => {
      if (done) return;
      done = true;
      for (const timer of timers) clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
      child.stdout.destroy();
      child.stderr.destroy();
      // A cut at a byte boundary may split a character: drop a broken first one.
      const text = output.toString("utf8").replace(/^\uFFFD+/u, "");
      resolve({ exitCode, timedOut, aborted, output: text, ms: Date.now() - started });
    };
    const onAbort = (): void => {
      aborted = true;
      kill();
      timers.push(setTimeout(finish, AFTER_EXIT_MS));
    };
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    timers.push(
      setTimeout(() => {
        timedOut = true;
        kill();
        timers.push(setTimeout(finish, AFTER_EXIT_MS));
      }, options.timeoutMs),
    );
    if (options.signal?.aborted === true) onAbort();
    else options.signal?.addEventListener("abort", onAbort, { once: true });
    child.on("error", (error) => {
      keep(Buffer.from(`\n${error.message}\n`));
      finish();
    });
    child.on("exit", (code) => {
      exitCode = code;
      // Whatever it left behind in its process group goes too (POSIX); then stop waiting for output.
      if (process.platform !== "win32") kill();
      timers.push(setTimeout(finish, AFTER_EXIT_MS));
    });
    child.on("close", () => {
      finish();
    });
  });
