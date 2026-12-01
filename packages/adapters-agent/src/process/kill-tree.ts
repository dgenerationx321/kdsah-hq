import { spawnSync } from "node:child_process";

/**
 * Ends a process **and everything it started**. An agent CLI spawns shells, git, test runners and dev
 * servers; killing only the top process would leave them running, holding files, ports and the
 * agent's workspace (Windows refuses to delete a folder a live process is using).
 *
 * - Windows: `taskkill /T /F` ends the whole tree.
 * - POSIX: the agent was started detached, so it leads its own process group; the group is signalled.
 *
 * Returns false if the process was already gone.
 */
export const killTree = (pid: number): boolean => {
  if (process.platform === "win32") {
    const result = spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], {
      windowsHide: true,
      stdio: "ignore",
    });
    // 128: no such process.
    if (result.status === 0) return true;
    try {
      process.kill(pid);
      return true;
    } catch {
      return false;
    }
  }
  try {
    process.kill(-pid, "SIGTERM");
    return true;
  } catch {
    // Not a group leader (or the group is gone): fall back to the process itself.
    try {
      process.kill(pid, "SIGTERM");
      return true;
    } catch {
      return false;
    }
  }
};
