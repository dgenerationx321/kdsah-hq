import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Windows only: the live processes whose command line mentions `dir`, plus every node/git/shell process, to explain a folder that cannot
 * be deleted (a process still has it open). Test diagnostics; never used by the product.
 */
const processesUsing = (dir: string): string => {
  if (process.platform !== "win32") return "";
  const leaf = dir.split(/[\\/]/).at(-1) ?? dir;
  const result = spawnSync(
    "powershell",
    [
      "-NoProfile",
      "-Command",
      `Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*${leaf}*' -or @('node.exe','git.exe','sh.exe','bash.exe') -contains $_.Name } | ` +
        'ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId) $($_.Name) $($_.CommandLine)" }',
    ],
    { encoding: "utf8", windowsHide: true, timeout: 20_000 },
  );
  return `\nProcesses still using it (pid ppid name command):\n${result.stdout || "(none found)"}`;
};

/** A temp directory removed by `cleanup()`. Close every database in it first (Windows locks files). */
export const makeTempDir = (): { dir: string; cleanup: () => void } => {
  const dir = mkdtempSync(join(tmpdir(), "kdsah-hq-test-"));
  return {
    dir,
    cleanup: () => {
      try {
        // Windows keeps a folder busy for a while after a process using it was killed.
        rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code !== "EBUSY" && code !== "EPERM") throw error;
        throw new Error(`${(error as Error).message}${processesUsing(dir)}`, { cause: error });
      }
    },
  };
};
