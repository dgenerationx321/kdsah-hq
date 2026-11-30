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

export class GitCommandError extends HqError {
  readonly exitCode: number | undefined;
  readonly stderr: string;

  constructor(
    args: readonly string[],
    exitCode: number | undefined,
    stderr: string,
    cause: unknown,
  ) {
    const first = redactUrlCredentials(stderr.trim().split("\n")[0] ?? "");
    super("GIT_FAILED", `git ${args[0] ?? ""} failed${first === "" ? "" : `: ${first}`}`, {
      cause,
    });
    this.exitCode = exitCode;
    this.stderr = redactUrlCredentials(stderr);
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
        reject(new GitCommandError(args, exitCode, stderr, error));
      },
    );
  });
