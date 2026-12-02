import { execFile } from "node:child_process";
import { HqError } from "@kdsah-hq/shared";

export interface GitResult {
  stdout: string;
  stderr: string;
}

export interface RunGitOptions {
  cwd: string;
  /** Extra environment (e.g. author identity); merged over the scrubbed base. */
  env?: Record<string, string>;
  timeoutMs?: number;
}

/** Hides `user:password@` in URLs that git prints, so credentials never reach errors or logs. */
export const redactUrlCredentials = (text: string): string =>
  text.replace(/([a-z][a-z0-9+.-]*:\/\/)[^/@\s]+@/gi, "$1***@");

/**
 * The environment every git call gets: no prompts (a waiting prompt would hang the daemon), stable
 * English output, and none of the caller's `GIT_*` overrides (which could point git at another repo).
 */
const baseEnv = (): NodeJS.ProcessEnv => {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (!key.toUpperCase().startsWith("GIT_")) env[key] = value;
  }
  return { ...env, GIT_TERMINAL_PROMPT: "0", GIT_ASKPASS: "", LC_ALL: "C" };
};

/** The git subcommand ("merge"), skipping leading "-c key=value" options. */
const subcommand = (args: readonly string[]): string => {
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === "-c") i += 1;
    else if (!(args[i] ?? "").startsWith("-")) return args[i] ?? "";
  }
  return "";
};

export class GitCommandError extends HqError {
  readonly exitCode: number | undefined;
  readonly stderr: string;
  /** Some failures are reported on stdout (e.g. merge conflicts: "CONFLICT (content): ..."). */
  readonly stdout: string;

  constructor(
    args: readonly string[],
    exitCode: number | undefined,
    stderr: string,
    cause: unknown,
    stdout = "",
  ) {
    const first = redactUrlCredentials(stderr.trim().split("\n")[0] ?? "");
    super("GIT_FAILED", `git ${subcommand(args)} failed${first === "" ? "" : `: ${first}`}`, {
      cause,
    });
    this.exitCode = exitCode;
    this.stderr = redactUrlCredentials(stderr);
    this.stdout = redactUrlCredentials(stdout);
  }
}

/** Runs git with arguments as a list (never through a shell, so nothing can be injected). */
export const runGit = (args: readonly string[], options: RunGitOptions): Promise<GitResult> =>
  new Promise((resolve, reject) => {
    execFile(
      "git",
      [...args],
      {
        cwd: options.cwd,
        env: { ...baseEnv(), ...options.env },
        timeout: options.timeoutMs ?? 60_000,
        maxBuffer: 16 * 1024 * 1024,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        if (error === null) {
          resolve({ stdout, stderr });
          return;
        }
        if (error.code === "ENOENT") {
          reject(
            new HqError("GIT_FAILED", "git is not installed or not on PATH", {
              cause: error,
              fix: "Install git (https://git-scm.com/downloads), then run npx kdsah-hq doctor",
            }),
          );
          return;
        }
        const exitCode = typeof error.code === "number" ? error.code : undefined;
        reject(new GitCommandError(args, exitCode, stderr, error, stdout));
      },
    );
  });

/**
 * Reads one blob's bytes exactly as committed (`git cat-file blob`): no checkout, so no line-ending
 * conversion, smudge filter or symlink handling from the user's git config can change them.
 */
export const readGitBlob = (cwd: string, sha: string, maxBytes: number): Promise<Buffer> =>
  new Promise((resolve, reject) => {
    if (!/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/u.test(sha)) {
      reject(new HqError("VALIDATION_FAILED", `"${sha}" is not a git object id`));
      return;
    }
    execFile(
      "git",
      ["cat-file", "blob", sha],
      {
        cwd,
        env: baseEnv(),
        encoding: "buffer",
        timeout: 60_000,
        maxBuffer: maxBytes,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        if (error === null) {
          resolve(stdout);
          return;
        }
        const exitCode = typeof error.code === "number" ? error.code : undefined;
        reject(
          new GitCommandError(["cat-file", "blob", sha], exitCode, stderr.toString("utf8"), error),
        );
      },
    );
  });
