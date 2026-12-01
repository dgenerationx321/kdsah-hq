import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

/**
 * The process group of `pid` on POSIX, or undefined if it cannot be read (process gone, no `ps`).
 * Linux reads `/proc/<pid>/stat` (field 5, after the command name in parentheses); macOS asks `ps`.
 */
const processGroupOf = (pid: number): number | undefined => {
  if (process.platform === "linux") {
    try {
      const stat = readFileSync(`/proc/${String(pid)}/stat`, "utf8");
      const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
      const group = Number(fields[2]); // state, ppid, pgrp, …
      return Number.isInteger(group) ? group : undefined;
    } catch {
      return undefined;
    }
  }
  const result = spawnSync("ps", ["-o", "pgid=", "-p", String(pid)], {
    encoding: "utf8",
    timeout: 5_000,
  });
  const group = Number(result.stdout.trim());
  return result.status === 0 && Number.isInteger(group) && group > 0 ? group : undefined;
};

/**
 * Ends a process **and everything it started**. An agent CLI spawns shells, git, test runners and dev
 * servers; killing only the top process would leave them running, holding files, ports and the
 * agent's workspace.
 *
 * - Windows: `taskkill /T /F` ends the whole tree (forced, so no escalation is needed).
 * - POSIX: the agent was started detached, so it leads its own process group, and the group is
 *   signalled — but only after checking that `pid` still leads a group of its own and that the group
 *   is not this daemon's, so a reused pid can never take the daemon down with it.
 *
 * Returns false if the process was already gone (or is no longer the agent's group leader).
 */
export const killTree = (pid: number, signal: "SIGTERM" | "SIGKILL" = "SIGTERM"): boolean => {
  if (process.platform === "win32") {
    const result = spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], {
      windowsHide: true,
      stdio: "ignore",
      timeout: 10_000,
    });
    if (result.status === 0) return true;
    // Not found, access denied, timed out or no taskkill: try the process itself.
    try {
      process.kill(pid);
      return true;
    } catch {
      return false;
    }
  }
  const group = processGroupOf(pid);
  if (group === undefined) return false; // gone
  const ownGroup = processGroupOf(process.pid);
  if (group !== pid || group === ownGroup) {
    // Not the detached group leader we started (the pid was reused): signal nothing.
    return false;
  }
  try {
    process.kill(-pid, signal);
    return true;
  } catch {
    return false;
  }
};
