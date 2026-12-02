import { execFile, spawn } from "node:child_process";

/** OS variables a build tool needs; nothing of HQ's own, the daemon's or any secret (ADR 0029 §3). */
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
  "CommonProgramFiles",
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
  /** The last `maxOutput` bytes of stdout and stderr, interleaved as they came. */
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
 * Runs one check command through the system shell in `cwd` (ADR 0029 §3): the minimal environment,
 * a time limit after which the whole process tree is killed, and only the tail of the output kept.
 */
export const runCommand = (
  command: string,
  options: { cwd: string; timeoutMs: number; maxOutput: number; env?: Record<string, string> },
): Promise<CommandResult> =>
  new Promise((resolve) => {
    const started = Date.now();
    let output = Buffer.alloc(0);
    let timedOut = false;
    const keep = (chunk: Buffer): void => {
      output = Buffer.concat([output, chunk]);
      if (output.length > options.maxOutput)
        output = output.subarray(output.length - options.maxOutput);
    };
    const child = spawn(command, {
      cwd: options.cwd,
      env: options.env ?? checksEnv(),
      shell: true,
      windowsHide: true,
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    const timer = setTimeout(() => {
      timedOut = true;
      if (child.pid !== undefined) killTree(child.pid);
    }, options.timeoutMs);
    const finish = (exitCode: number | null): void => {
      clearTimeout(timer);
      resolve({ exitCode, timedOut, output: output.toString("utf8"), ms: Date.now() - started });
    };
    child.on("error", (error) => {
      keep(Buffer.from(`\n${error.message}\n`));
      finish(null);
    });
    child.on("close", (code) => {
      finish(code);
    });
  });
