import { execFile } from "node:child_process";
import { HqError } from "@kdsah-hq/shared";

export interface SbxResult {
  code: number;
  stdout: string;
  stderr: string;
}

/** Runs one `sbx` command; `input` is written to its stdin (secret values never go in argv). */
export type SbxRunner = (args: string[], options?: { input?: string }) => Promise<SbxResult>;

/**
 * The real runner (ADR 0019). `--no-input` keeps sbx from prompting (HQ is not a terminal). sbx gets the
 * daemon's environment: it is HQ's own tool, and its login lives in the user's home.
 */
export const runSbx =
  (binary = "sbx"): SbxRunner =>
  (args, options = {}) =>
    new Promise((resolve, reject) => {
      const child = execFile(
        binary,
        ["--no-input", ...args],
        { timeout: 120_000, windowsHide: true, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
        (error, stdout, stderr) => {
          if (error !== null && typeof error.code !== "number") {
            reject(
              error.code === "ENOENT"
                ? new HqError("PREREQUISITE_MISSING", "Docker Sandboxes (sbx) is not installed", {
                    fix: "Install sbx (https://docs.docker.com/ai/sandboxes/install/), run sbx login, or use Lite mode.",
                  })
                : new HqError("INTERNAL", `sbx failed: ${error.message}`, { cause: error }),
            );
            return;
          }
          resolve({ code: error === null ? 0 : Number(error.code), stdout, stderr });
        },
      );
      child.stdin?.end(options.input ?? "");
    });
