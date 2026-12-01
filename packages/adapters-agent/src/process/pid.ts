import { readFileSync } from "node:fs";
import { HqError } from "@kdsah-hq/shared";
import { killTree } from "./kill-tree.js";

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

/** Whether `pid` is a live process (a zombie counts as gone). */
export const isPidAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
  return !isExitedOnLinux(pid);
};

/**
 * Ends `pid` and everything it started, and resolves only once it has really exited, so a restart can
 * follow at once: SIGTERM to the tree, SIGKILL after 3 s (Windows is forced from the start), an error
 * after 10 s. `stillRunning` overrides the liveness check (e.g. a pty's own exit flag).
 */
export const endProcessTree = async (
  pid: number,
  what: string,
  stillRunning: () => boolean = () => isPidAlive(pid),
): Promise<void> => {
  if (!stillRunning()) return;
  // Already gone, or the pid no longer leads the agent's process group (reused): nothing to wait for.
  if (!killTree(pid)) return;
  const started = Date.now();
  let forced = false;
  while (stillRunning()) {
    if (!forced && Date.now() - started > 3_000) {
      forced = true;
      killTree(pid, "SIGKILL");
    }
    if (Date.now() - started > 10_000) {
      throw new HqError("INTERNAL", `${what} did not stop within 10 seconds`, {
        fix: `End process ${String(pid)} by hand.`,
      });
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
};
